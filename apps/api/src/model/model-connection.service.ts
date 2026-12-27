// 模型配置中心 P1b · cURL 模型连接服务。
// 只负责：解析 cURL 文本（纯函数 CurlParser）→ 加密模板（ModelSecretService）→
// 读写 ai_model_connections（与 ai_models 一对一）；导入只生成模型目录条目 + 连接，不创建任何层级绑定。
// 接口、错误、审计与日志只能接触脱敏摘要 summary，绝不返回/记录完整模板、鉴权头值、API Key 或请求体内容。
import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type {
  CurlModelImportInput,
  CurlModelImportResponse,
  CurlModelPreviewResponse,
  CurlModelReplaceRequest,
  CurlModelReplaceResponse,
  ModelConnectionSummary
} from '@storyforge/contracts';
import { ModelEntity } from '../database/model.entity';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { AuditService } from '../revision/audit.service';
import { buildConnectionSummary, parseCurlText, CurlEndpointBlockedError, CurlParseError, CurlProtocolError } from './curl-parser';
import { ModelDecryptionError, ModelEncryptionError, ModelSecretService } from './model-secret.service';

/** cURL 解析/加密错误 → 结构化 HTTP 异常（服务层转换） */
export class CurlImportError extends Error {
  constructor(public readonly code: 'CURL_PARSE_FAILED' | 'CURL_PROTOCOL_UNSUPPORTED' | 'CURL_ENDPOINT_BLOCKED' | 'MODEL_ENCRYPTION_NOT_CONFIGURED', message: string) {
    super(message);
    this.name = 'CurlImportError';
  }
}

@Injectable()
export class ModelConnectionService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(ModelSecretService) private readonly secretService: ModelSecretService,
    @Optional() private readonly auditService?: AuditService
  ) {}

  // ═══════════════════════════════════════════════════════════════════
  // 预览（不落库、不发请求）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 解析 cURL 文本，返回脱敏摘要与拟创建字段。不写库、不访问 URL、不执行 shell。
   * @throws CurlImportError
   */
  preview(curl: string): CurlModelPreviewResponse {
    const tpl = this.parseOrThrow(curl);
    return {
      summary: buildConnectionSummary(tpl),
      suggested: {
        model_id: typeof tpl.body.model === 'string' ? tpl.body.model : '',
        provider: this.inferProvider(tpl.body.model)
      }
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 导入（建模型目录条目 + 连接，不创建绑定）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 解析并创建 cURL 模型目录条目与连接；同作者 model_id 冲突返回 409；不创建任何层级绑定。
   * @throws CurlImportError / ConflictException / NotFoundException
   */
  async import(authorId: string, input: CurlModelImportInput): Promise<CurlModelImportResponse> {
    const tpl = this.parseOrThrow(input.curl);
    const summary = buildConnectionSummary(tpl);

    return this.dataSource.transaction(async (manager) => {
      const modelRepo = manager.getRepository(ModelEntity);
      const connRepo = manager.getRepository(ModelConnectionEntity);

      // 同作者 model_id 唯一（预检查）
      const dup = await modelRepo.findOneBy({ author_id: authorId, model_id: input.model_id });
      if (dup) throw new ConflictException({ code: 'MODEL_DUPLICATE_ID', message: '同模型标识已存在' });

      const model = modelRepo.create();
      model.id = randomUUID();
      model.author_id = authorId;
      model.name = input.name;
      model.provider = input.provider ?? 'other';
      model.model_id = input.model_id;
      model.context_window = input.context_window ?? 0;
      model.supports_tools = input.supports_tools ?? false;
      model.supports_vision = input.supports_vision ?? false;
      model.input_price = String(input.input_price ?? 0);
      model.output_price = String(input.output_price ?? 0);
      model.currency = input.currency ?? 'USD';
      model.status = 'active';
      model.sort_order = input.sort_order ?? 0;
      await modelRepo.save(model);

      const { ciphertext, keyVersion } = this.encryptOrThrow(tpl, authorId, model.id);

      const conn = connRepo.create();
      conn.id = randomUUID();
      conn.model_catalog_id = model.id;
      conn.connection_type = 'curl_openai_chat';
      conn.template_ciphertext = ciphertext;
      conn.key_version = keyVersion;
      conn.summary = summary;
      await connRepo.save(conn);

      await this.auditService?.record(
        authorId,
        'model_connection_create',
        'ai_model_connection',
        conn.id,
        { model_catalog_id: model.id, connection_type: conn.connection_type, summary },
        undefined,
        manager
      );

      return { model_id: model.id, connection_type: 'curl_openai_chat', summary };
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 替换（已有 cURL 条目更新模板与凭据，保留元数据）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 显式替换已有 cURL 条目的模板与凭据；保留条目元数据；不回显旧内容。
   * @throws CurlImportError / NotFoundException
   */
  async replace(authorId: string, modelId: string, input: CurlModelReplaceRequest): Promise<CurlModelReplaceResponse> {
    const tpl = this.parseOrThrow(input.curl);
    const summary = buildConnectionSummary(tpl);

    return this.dataSource.transaction(async (manager) => {
      const modelRepo = manager.getRepository(ModelEntity);
      const connRepo = manager.getRepository(ModelConnectionEntity);

      const model = await modelRepo.findOneBy({ id: modelId, author_id: authorId });
      if (!model) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在或不属于当前作者' });

      const conn = await connRepo.findOneBy({ model_catalog_id: modelId });
      if (!conn) throw new NotFoundException({ code: 'MODEL_CONNECTION_NOT_FOUND', message: '模型没有 cURL 连接' });

      const { ciphertext, keyVersion } = this.encryptOrThrow(tpl, authorId, modelId);
      conn.template_ciphertext = ciphertext;
      conn.key_version = keyVersion;
      conn.summary = summary;
      await connRepo.save(conn);

      await this.auditService?.record(
        authorId,
        'model_connection_update',
        'ai_model_connection',
        conn.id,
        { model_catalog_id: modelId, connection_type: conn.connection_type, summary },
        undefined,
        manager
      );

      return { model_id: modelId, summary };
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 读取（供解析/执行层按 model_catalog_id 取模板，运行时解密）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 按模型目录条目读取 cURL 连接（含解密后的模板）。仅供运行时调用方使用；
   * 绝不通过接口/审计/日志暴露。author 隔离校验。
   * @throws NotFoundException / ModelEncryptionError / ModelDecryptionError
   */
  async getConnectionTemplate(authorId: string, modelCatalogId: string): Promise<{ summary: ModelConnectionSummary; template: string }> {
    const model = await this.dataSource.getRepository(ModelEntity).findOneBy({ id: modelCatalogId, author_id: authorId });
    if (!model) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在或不属于当前作者' });

    const conn = await this.dataSource.getRepository(ModelConnectionEntity).findOneBy({ model_catalog_id: modelCatalogId });
    if (!conn) throw new NotFoundException({ code: 'MODEL_CONNECTION_NOT_FOUND', message: '模型没有 cURL 连接' });

    const plaintext = this.secretService.decrypt(conn.template_ciphertext, conn.key_version, {
      authorId,
      modelCatalogId
    });
    return { summary: conn.summary, template: plaintext };
  }

  /** 按 model_catalog_id 返回连接（无解密；作者隔离），供绑定校验使用 */
  async getConnectionMeta(authorId: string, modelCatalogId: string): Promise<{ connection_type: string; summary: ModelConnectionSummary }> {
    const model = await this.dataSource.getRepository(ModelEntity).findOneBy({ id: modelCatalogId, author_id: authorId });
    if (!model) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在或不属于当前作者' });
    const conn = await this.dataSource.getRepository(ModelConnectionEntity).findOneBy({ model_catalog_id: modelCatalogId });
    if (!conn) throw new NotFoundException({ code: 'MODEL_CONNECTION_NOT_FOUND', message: '模型没有 cURL 连接' });
    return { connection_type: conn.connection_type, summary: conn.summary };
  }

  // ───────────────────────────── 私有工具 ─────────────────────────────

  /** 解析 + 错误映射（把纯函数错误统一为 CurlImportError） */
  private parseOrThrow(curl: string): ReturnType<typeof parseCurlText> {
    try {
      return parseCurlText(curl);
    } catch (error) {
      if (error instanceof CurlEndpointBlockedError) {
        throw new CurlImportError('CURL_ENDPOINT_BLOCKED', error.message);
      }
      if (error instanceof CurlProtocolError) {
        throw new CurlImportError('CURL_PROTOCOL_UNSUPPORTED', error.message);
      }
      if (error instanceof CurlParseError) {
        throw new CurlImportError('CURL_PARSE_FAILED', error.message);
      }
      throw new CurlImportError('CURL_PARSE_FAILED', (error as Error).message);
    }
  }

  /** 加密 + fail-closed 错误映射 */
  private encryptOrThrow(tpl: ReturnType<typeof parseCurlText>, authorId: string, modelCatalogId: string): { ciphertext: string; keyVersion: number } {
    try {
      return this.secretService.encrypt(JSON.stringify(tpl), { authorId, modelCatalogId });
    } catch (error) {
      if (error instanceof ModelEncryptionError) {
        throw new CurlImportError('MODEL_ENCRYPTION_NOT_CONFIGURED', error.message);
      }
      throw error;
    }
  }

  /** 从模板 model 值推断 provider（仅用于建议；实际 provider 由目录条目决定） */
  private inferProvider(modelId: unknown): 'openai' | 'anthropic' | 'deepseek' | 'mock' | 'coze' | 'flowise' | 'other' {
    if (typeof modelId !== 'string') return 'other';
    const lower = modelId.toLowerCase();
    if (/claude|anthropic/.test(lower)) return 'anthropic';
    if (/deepseek/.test(lower)) return 'deepseek';
    if (/^(gpt|o[1-9]|chatgpt)/.test(lower)) return 'openai';
    return 'other';
  }
}
