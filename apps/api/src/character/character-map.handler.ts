import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT } from '@storyforge/contracts';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { seedCharacterRelationTypes } from '../database/character-relation-type.seed';
import { AuditService } from '../revision/audit.service';
import { computePairKey } from './character-candidate.normalize';
import { CharacterGraphEventBus } from './character-graph.events';
import {
  CHARACTER_MAP_CHARACTER_LIMIT,
  CHARACTER_MAP_EXISTING_RELATION_LIMIT,
  CHARACTER_MAP_MODEL_PROVIDER,
  type CharacterMapCharacterInput,
  type CharacterMapExistingRelation,
  type CharacterMapModelProvider,
  type CharacterMapRelationOutput
} from './character-map.model';
import { RealCharacterMapModelProvider } from './character-map.real.provider';
import { ModelConnectionService } from '../model/model-connection.service';
import { CurlOpenAiChatClient } from '../model/model-curl-client.runtime';
import type { CurlTemplate } from '@storyforge/contracts';

export interface CharacterMapTaskContext {
  taskId: string;
  authorId: string;
  workId: string;
  tool: string;
  inputSummary: Record<string, unknown>;
  /** 模型配置中心 P3：执行层解析出的模型名；未配置中心/解析失败时缺省，回落 env 默认 */
  model?: string;
}

export interface CharacterMapHandleResult {
  relations_considered: number;
  relations_created: number;
  relations_skipped_missing_char: number;
  relations_skipped_self: number;
  relations_skipped_dup: number;
  relations_skipped_unknown_type: number;
  /** 批次 5 T5.1：未知类型回退的边数与原始类型样本；无回退时不出现该键 */
  type_fallbacks?: { count: number; samples: string[] };
  /** 批次 5 T5.1：建图输入（角色清单）是否按单次提示词上限被截断 */
  input_truncated: boolean;
  [key: string]: unknown; // 供 processor 展开为事件/审计 payload
}

/** 单个原始类型样本的最大长度（与契约 characterMapTypeFallbackSchema 对齐） */
const TYPE_FALLBACK_RAW_MAX = 120;

/**
 * 模型配置中心 P3b：判断任务解析快照是否为 cURL 条目（input_summary.model_resolution）。
 * 快照在任务启动时由 processor 写入（不含模板/凭据），此处只读 connection_type 标记。
 */
function isCurlResolution(inputSummary: Record<string, unknown> | null | undefined): boolean {
  return (
    (inputSummary?.model_resolution as { connection_type?: string } | undefined)?.connection_type ===
    'curl_openai_chat'
  );
}

/**
 * M4-T8 AI 建图任务处理器。
 * 输入 = 已入库角色（character 表 active 行），LLM 只生成关系边写入 character_relation（origin='ai'）。
 * 边界：缺失对端角色跳过该边；自环跳过；无向边去重（computePairKey + UNIQUE 兜底）；
 *       关系类型按 code 精确匹配 → label 模糊匹配 → fallback 第一个可用类型；匹配不到时跳过。
 *       批次 3（T3.4）：停用类型不进入类型清单，命中停用 code 时按 D-4=A 回退到第一个可用类型。
 */
@Injectable()
export class CharacterMapTaskHandler {
  private readonly logger = new Logger(CharacterMapTaskHandler.name);

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CHARACTER_MAP_MODEL_PROVIDER) private readonly model: CharacterMapModelProvider,
    /** P1-10：AI 建图落库后发布 edge_rebuild（批量新增边，一次整图重算）；缺省注入不发布 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null,
    /**
     * 模型配置中心 P3b：cURL 连接解密。
     * 可选注入：单测直接 new 或模块未装配时缺省；未注入时 cURL 条目回退既有 env Provider（fail-open）。
     */
    @Optional()
    @Inject(ModelConnectionService)
    private readonly modelConnectionService: ModelConnectionService | null = null
  ) {}

  async handle(context: CharacterMapTaskContext): Promise<CharacterMapHandleResult> {
    const { authorId, workId } = context;
    const chars = await this.dataSource
      .getRepository(CharacterEntity)
      .find({ where: { work_id: workId, status: 'active' }, order: { created_at: 'ASC' } });
    if (chars.length < 2) {
      // 角色不足 2 个无法建边，视为成功（空结果），不调用 LLM
      return {
        relations_considered: 0,
        relations_created: 0,
        relations_skipped_missing_char: 0,
        relations_skipped_self: 0,
        relations_skipped_dup: 0,
        relations_skipped_unknown_type: 0,
        input_truncated: false
      };
    }

    // 幂等补种归一类型（存量作品首次建图时补齐）
    await seedCharacterRelationTypes(this.dataSource.manager, workId);

    // 已入库角色 → LLM 输入（id + name + 少量上下文）
    const input: CharacterMapCharacterInput[] = chars.map((c) => ({
      id: c.id,
      name: c.name,
      identity: c.identity,
      age_band: c.age_band,
      faction: c.faction
    }));

    // 角色引用查找表：name（含 name_key）与 id 均可作为 from/to
    const byId = new Map<string, CharacterEntity>();
    const byName = new Map<string, CharacterEntity>();
    for (const c of chars) {
      byId.set(c.id, c);
      byName.set(c.name.toLowerCase(), c);
      if (c.name_key) byName.set(c.name_key.toLowerCase(), c);
    }

    // 关系类型与已有边摘要一并交给模型：类型 code 归一口径 + 避免重复输出既有关系
    // 批次 3 T3.4：停用类型不进 AI 建图清单，也不作为回退目标（既有关系保持原样）
    const types = (
      await this.dataSource
        .getRepository(CharacterRelationTypeEntity)
        .find({ where: { work_id: workId }, order: { sort_order: 'ASC' } })
    ).filter((type) => !type.is_disabled);
    const existingRelations = await this.loadExistingRelations(workId, byId);

    // 批次 5 T5.1：角色清单超过单次提示词上限即视为输入截断（提示词按同一上限裁剪）
    const inputTruncated = chars.length > CHARACTER_MAP_CHARACTER_LIMIT;

    // 模型配置中心 P3b：建图链路 cURL 运行时适配。
    // 解析快照标记为 cURL 条目时，逐请求构造 CurlOpenAiChatClient 作为 chat 端口，
    // 包成 RealCharacterMapModelProvider 执行；失败 fail-open 回落既有 this.model（env Provider）。
    const modelProvider = await this.resolveModelProvider(context);

    const output = await modelProvider.generateCharacterMap({
      workId,
      characters: input,
      relationTypes: types.map((t) => ({ code: t.code, label: t.label, directed: t.directed })),
      existingRelations,
      ...(context.model ? { model: context.model } : {})
    });

    const result = await this.dataSource.transaction(async (manager) => {
      const relRepo = manager.getRepository(CharacterRelationEntity);
      const fallbackType = types[0] ?? null;

      let created = 0;
      let missingChar = 0;
      let self = 0;
      let dup = 0;
      let unknownType = 0;
      // 批次 5 T5.1（D-4=A）：未知类型回退仍落首个可用类型，但计数并留原始类型样本
      let fallbackCount = 0;
      const fallbackSamples: string[] = [];
      const recordFallback = (raw: string): void => {
        fallbackCount++;
        const sample = raw.trim().slice(0, TYPE_FALLBACK_RAW_MAX);
        if (
          sample &&
          fallbackSamples.length < CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT &&
          !fallbackSamples.includes(sample)
        ) {
          fallbackSamples.push(sample);
        }
      };

      for (const rel of output.relations) {
        const source = this.resolveChar(rel.from, byId, byName);
        const target = this.resolveChar(rel.to, byId, byName);
        if (!source || !target) {
          missingChar++;
          continue; // 缺失对端角色：跳过该边，不报错
        }
        if (source.id === target.id) {
          self++;
          continue; // 自环跳过
        }

        const match = this.resolveType(rel.relation_type, types, fallbackType);
        if (!match.type) {
          unknownType++;
          continue;
        }
        const type = match.type;

        const pairKey = computePairKey(source.id, target.id);
        const existing = await relRepo.findOneBy({ work_id: workId, pair_key: pairKey, type_id: type.id });
        if (existing) {
          dup++;
          continue; // 无向边去重：同对角色同类型已存在
        }
        // 只在真正建边时计一次回退（去重跳过的边不落库，不计入样本口径）
        if (match.fallback) recordFallback(rel.relation_type);

        const saved = relRepo.create({
          id: randomUUID(),
          work_id: workId,
          source_id: source.id,
          target_id: target.id,
          type_id: type.id,
          directed: type.directed,
          pair_key: pairKey,
          label: type.label,
          reverse_label: type.reverse_label,
          color: this.nextColor(created),
          line_style: 'solid',
          tag: rel.note?.trim() || type.label,
          origin: 'ai'
        });
        await relRepo.save(saved);
        created++;
      }

      await this.audit.record(
        authorId,
        'character_map_generate',
        'character_map',
        workId,
        {
          relations_considered: output.relations.length,
          relations_created: created,
          // 审计与 SSE / 查询统计同口径：有回退才带样本，无截断不写标记
          ...(fallbackCount > 0
            ? { type_fallbacks: { count: fallbackCount, samples: fallbackSamples } }
            : {}),
          ...(inputTruncated ? { input_truncated: true } : {})
        },
        workId,
        manager
      );

      return {
        relations_considered: output.relations.length,
        relations_created: created,
        relations_skipped_missing_char: missingChar,
        relations_skipped_self: self,
        relations_skipped_dup: dup,
        relations_skipped_unknown_type: unknownType,
        ...(fallbackCount > 0
          ? { type_fallbacks: { count: fallbackCount, samples: fallbackSamples } }
          : {}),
        input_truncated: inputTruncated
      };
    });
    // P1-10：批量新增边后发一次 edge_rebuild（卷 S3 §3.2「批量导入结束 rebuild 一次」），
    // 避免逐条 edge_upsert 造成版图连闪；无新增边不推。
    if (result.relations_created > 0) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_rebuild',
        source: 'character_map',
        reason: 'character_map_applied'
      });
    }
    return result;
  }

  /** 任务失败时无草稿可标（建图直接落库），best-effort 空实现 */
  async failDraft(_context: CharacterMapTaskContext, _error: Record<string, unknown>): Promise<void> {
    // 建图为单步落库，无草稿状态机可回滚
  }

  /**
   * 模型配置中心 P3b：解析本次建图使用的模型 Provider。
   * - 解析快照非 cURL 条目 → 返回既有 this.model（零行为变化）。
   * - cURL 条目 → 解密模板构造 CurlOpenAiChatClient 作为 chat 端口，包成 RealCharacterMapModelProvider；
   *   未注入 ModelConnectionService / 无 model_catalog_id / 解密或校验失败 → fail-open 回落 this.model。
   * 绝不把模板/凭据写入日志或审计 payload。
   */
  private async resolveModelProvider(context: CharacterMapTaskContext): Promise<CharacterMapModelProvider> {
    if (!isCurlResolution(context.inputSummary)) return this.model;
    if (!this.modelConnectionService) return this.model;

    const catalogId = (context.inputSummary?.model_resolution as { model_catalog_id?: string | null } | undefined)
      ?.model_catalog_id;
    if (!catalogId) return this.model;

    let template: CurlTemplate;
    try {
      const conn = await this.modelConnectionService.getConnectionTemplate(context.authorId, catalogId);
      const parsed = JSON.parse(conn.template) as CurlTemplate;
      if (
        parsed?.type !== 'curl_openai_chat' ||
        parsed.method !== 'POST' ||
        !parsed.url ||
        !parsed.body
      ) {
        this.logger.warn('[model-execution] cURL 模板结构非法（fail-open）：scope=character_map');
        return this.model;
      }
      template = parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 模板解密失败（fail-open，回落既有 env 模型）：scope=character_map ${message}`
      );
      return this.model;
    }

    try {
      return new RealCharacterMapModelProvider(new CurlOpenAiChatClient(template));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 客户端构造失败（fail-open，回落既有 env 模型）：scope=character_map ${message}`
      );
      return this.model;
    }
  }

  /**
   * 已有版图摘要：按创建顺序取前 N 条边（上限见 CHARACTER_MAP_EXISTING_RELATION_LIMIT）；
   * 对端角色已归档 / 合并（不在 active 列表）的边跳过，避免把不存在于输入的角色带进提示词。
   */
  private async loadExistingRelations(
    workId: string,
    byId: Map<string, CharacterEntity>
  ): Promise<CharacterMapExistingRelation[]> {
    const rows = await this.dataSource.getRepository(CharacterRelationEntity).find({
      where: { work_id: workId },
      order: { created_at: 'ASC' },
      take: CHARACTER_MAP_EXISTING_RELATION_LIMIT
    });
    const summary: CharacterMapExistingRelation[] = [];
    for (const row of rows) {
      const source = byId.get(row.source_id);
      const target = byId.get(row.target_id);
      if (!source || !target) continue;
      summary.push({ source_name: source.name, target_name: target.name, relation_type: row.label });
    }
    return summary;
  }

  private resolveChar(
    ref: string,
    byId: Map<string, CharacterEntity>,
    byName: Map<string, CharacterEntity>
  ): CharacterEntity | null {
    if (!ref || typeof ref !== 'string') return null;
    return byId.get(ref) ?? byName.get(ref.toLowerCase()) ?? null;
  }

  /**
   * 类型归一：code 精确 → label 精确 → label 模糊 → fallback 第一个可用类型。
   * `fallback=true` 表示未匹配到任何归一类型、落到了首个可用类型（批次 5 T5.1 计数用）。
   */
  private resolveType(
    raw: string,
    types: CharacterRelationTypeEntity[],
    fallback: CharacterRelationTypeEntity | null
  ): { type: CharacterRelationTypeEntity | null; fallback: boolean } {
    if (!raw || typeof raw !== 'string') return { type: null, fallback: false };
    const needle = raw.trim().toLowerCase();
    if (!needle) return { type: null, fallback: false };
    const byCode = types.find((t) => t.code.toLowerCase() === needle);
    if (byCode) return { type: byCode, fallback: false };
    const byLabel = types.find((t) => t.label.toLowerCase() === needle);
    if (byLabel) return { type: byLabel, fallback: false };
    const byLabelFuzzy = types.find((t) => t.label.toLowerCase().includes(needle));
    if (byLabelFuzzy) return { type: byLabelFuzzy, fallback: false };
    return { type: fallback, fallback: true };
  }

  /** 调色板轮转：同 work 下新建边按创建顺序模 8（与 CharacterRelationService 的 RELATION_COLOR_PALETTE 一致） */
  private nextColor(index: number): string {
    const palette = ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F'];
    return palette[index % palette.length]!;
  }
}
