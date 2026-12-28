import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { HttpException, HttpStatus } from '@nestjs/common';
import type {
  EffectiveModelResponse,
  ModelConnectionType,
  ModelFallbackReason,
  ModelFunctionKey,
  ModelProvider,
  ModelResolutionSourceScope
} from '@storyforge/contracts';
import { modelBuiltInFunctionKeys, modelInstanceFunctionKeys, modelProviderSchema } from '@storyforge/contracts';
import { ModelBindingEntity } from '../database/model-binding.entity';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { ModelEntity } from '../database/model.entity';
import { AgentEntity } from '../database/agent.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { SiteConfigEntity } from '../database/site-config.entity';

/**
 * 解析上下文：内置功能 / Agent / 工作流 / 知识库库务。
 * authorId 由服务方法从入口参数注入，不在上下文里重复携带。
 */
export interface ModelResolutionContext {
  /** 显式调用上下文作品 ID；未传时由 Agent/工作流的归属字段推导 */
  workId?: string;
  /** Agent 实例 ID（Agent 调用入口） */
  agentId?: string;
  /** 工作流实例 ID（工作流调用入口） */
  workflowId?: string;
  /** 内置功能键（内置功能调用入口，作品内） */
  functionKey?: ModelFunctionKey;
  /** 知识库库务入口 */
  knowledgeAgent?: boolean;
}

/**
 * 模型解析服务（§4）。
 *
 * 解析优先级（普通调用，§2.2）：
 *   1. 功能级新绑定（Agent/工作流实例；内置功能按 work+function_key）
 *   2. 功能级旧配置（Agent.model_id / 工作流.llm_config.model / 内置功能环境覆盖）
 *   3. 作品级绑定（work_id）
 *   4. 全局级绑定（author）
 *   5. 旧全局配置兜底（site_config.llm_config.model）
 *   6. 仍无 → MODEL_NOT_CONFIGURED（携带已尝试层级与原因）
 *
 * 知识库库务（§4.3）：knowledge_agent → 全局 → 旧知识库/环境配置；不读作品级与功能级。
 *
 * 绑定引用的模型停用/删除 → 跳过该层并记录 fallback_reasons，继续下一层。
 */
@Injectable()
export class ModelResolutionService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  // ═══════════════════════════════════════════════════════════════════
  // 公开入口
  // ═══════════════════════════════════════════════════════════════════

  /** 内置功能解析（作品内功能键） */
  async resolveBuiltIn(authorId: string, workId: string, functionKey: string): Promise<EffectiveModelResponse> {
    if (!(modelBuiltInFunctionKeys as readonly string[]).includes(functionKey)) {
      throw new HttpException(
        { code: 'MODEL_NOT_CONFIGURED', message: `不支持的内置功能键：${functionKey}` },
        HttpStatus.BAD_REQUEST
      );
    }
    return this.resolve(authorId, { workId, functionKey: functionKey as ModelFunctionKey });
  }

  /** Agent 调用解析：实例绑定 → 作品级（agent.project_id）→ 全局 → 旧配置 */
  async resolveAgent(authorId: string, agentId: string, contextWorkId?: string): Promise<EffectiveModelResponse> {
    const agent = await this.dataSource.getRepository(AgentEntity).findOneBy({ id: agentId, author_id: authorId });
    if (!agent) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: 'Agent 不存在或不属于当前作者' });
    const workId = contextWorkId ?? agent.project_id ?? undefined;
    return this.resolve(authorId, { agentId, ...(workId ? { workId } : {}) });
  }

  /** 工作流调用解析：实例绑定 → 作品级（workflow.work_id）→ 全局 → 旧配置 */
  async resolveWorkflow(authorId: string, workflowId: string, contextWorkId?: string): Promise<EffectiveModelResponse> {
    const wf = await this.dataSource.getRepository(WorkflowEntity).findOneBy({ id: workflowId, author_id: authorId });
    if (!wf) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '工作流不存在或不属于当前作者' });
    const workId = contextWorkId ?? wf.work_id ?? undefined;
    return this.resolve(authorId, { workflowId, ...(workId ? { workId } : {}) });
  }

  /** 知识库库务解析：knowledge_agent → 全局 → 旧知识库/环境配置；不读作品级与功能级 */
  async resolveKnowledgeAgent(authorId: string): Promise<EffectiveModelResponse> {
    return this.resolve(authorId, { knowledgeAgent: true });
  }

  /** 作者全局默认解析：全局级 → 旧全局配置；供界面预览与无上下文调用使用 */
  async resolveGlobal(authorId: string): Promise<EffectiveModelResponse> {
    return this.resolve(authorId, {});
  }

  /** 作品级默认解析：作品级 → 全局级 → 旧全局配置；不经过功能级（供作品设置界面预览） */
  async resolveWork(authorId: string, workId: string): Promise<EffectiveModelResponse> {
    return this.resolve(authorId, { workId });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 核心解析
  // ═══════════════════════════════════════════════════════════════════

  private async resolve(authorId: string, ctx: ModelResolutionContext): Promise<EffectiveModelResponse> {
    const fallbackReasons: ModelFallbackReason[] = [];

    // 知识库库务：knowledge_agent → 全局 → 旧知识库/环境配置；不读作品级与功能级（§4.3）
    if (ctx.knowledgeAgent) {
      const ka = await this.dataSource.getRepository(ModelBindingEntity).findOneBy({
        author_id: authorId,
        scope: 'knowledge_agent'
      });
      if (ka) {
        const hit = await this.resolveBinding(ka);
        if (hit) return await this.effective(hit, 'knowledge_agent', null, fallbackReasons);
        fallbackReasons.push({ scope: 'knowledge_agent', reason: hitReason(ka) });
      }
      const global = await this.dataSource.getRepository(ModelBindingEntity).findOneBy({
        author_id: authorId,
        scope: 'global'
      });
      if (global) {
        const hit = await this.resolveBinding(global);
        if (hit) return await this.effective(hit, 'global', null, fallbackReasons);
        fallbackReasons.push({ scope: 'global', reason: hitReason(global) });
      }
      const legacyGlobal = await this.resolveLegacyGlobal(authorId);
      if (legacyGlobal) return this.legacyEffective(legacyGlobal, 'legacy', fallbackReasons);
      throw new HttpException(
        { code: 'MODEL_NOT_CONFIGURED', message: '未配置可用模型，已尝试层级：knowledge_agent、global（含旧配置兜底）', fallback_reasons: fallbackReasons },
        HttpStatus.SERVICE_UNAVAILABLE
      );
    }

    const bindings = await this.loadBindings(authorId, ctx);

    // 1) 功能级新绑定（实例或内置）
    const fn = bindings.function;
    if (fn) {
      const hit = await this.resolveBinding(fn);
      if (hit) return await this.effective(hit, 'function', ctx.agentId ?? ctx.workflowId ?? ctx.functionKey ?? null, fallbackReasons);
      fallbackReasons.push({ scope: 'function', reason: hitReason(fn) });
    }

    // 2) 功能级旧配置（Agent.model_id / 工作流.llm_config.model / 内置功能环境覆盖）
    const legacyFn = await this.resolveLegacyFunction(authorId, ctx);
    if (legacyFn) {
      return this.legacyEffective(legacyFn, 'function', fallbackReasons);
    }

    // 3) 作品级（知识库入口跳过作品级）
    if (ctx.workId) {
      const work = bindings.work;
      if (work) {
        const hit = await this.resolveBinding(work);
        if (hit) return await this.effective(hit, 'work', ctx.workId, fallbackReasons);
        fallbackReasons.push({ scope: 'work', reason: hitReason(work) });
      }
    }

    // 4) 全局级
    const global = bindings.global;
    if (global) {
      const hit = await this.resolveBinding(global);
      if (hit) return await this.effective(hit, 'global', null, fallbackReasons);
      fallbackReasons.push({ scope: 'global', reason: hitReason(global) });
    }

    // 5) 旧全局配置兜底（site_config.llm_config.model）
    const legacyGlobal = await this.resolveLegacyGlobal(authorId);
    if (legacyGlobal) {
      return this.legacyEffective(legacyGlobal, 'legacy', fallbackReasons);
    }

    // 6) 无可用模型
    throw new HttpException(
      {
        code: 'MODEL_NOT_CONFIGURED',
        message: '未配置可用模型，已尝试层级：' + fallbackReasons.map((r) => r.scope).join('、') + '（含旧配置兜底）',
        fallback_reasons: fallbackReasons
      },
      HttpStatus.SERVICE_UNAVAILABLE
    );
  }

  /** 加载当前作者在上下文内涉及的绑定（function/work/global） */
  private async loadBindings(authorId: string, ctx: ModelResolutionContext): Promise<{
    function: ModelBindingEntity | null;
    work: ModelBindingEntity | null;
    global: ModelBindingEntity | null;
  }> {
    const repo = this.dataSource.getRepository(ModelBindingEntity);

    // 功能级：实例绑定优先（agent/workflow 键），否则内置功能键（work + key）
    let fn: ModelBindingEntity | null = null;
    if (!ctx.knowledgeAgent) {
      if (ctx.agentId || ctx.workflowId) {
        const key = ctx.agentId ? 'agent' : 'workflow';
        const targetId = ctx.agentId ?? ctx.workflowId!;
        fn = await repo.findOneBy({ author_id: authorId, scope: 'function', function_key: key, target_id: targetId });
      } else if (ctx.workId && ctx.functionKey) {
        fn = await repo.findOneBy({ author_id: authorId, scope: 'function', function_key: ctx.functionKey, work_id: ctx.workId, target_id: IsNull() });
      }
    }

    // 作品级（知识库入口不读取）
    let work: ModelBindingEntity | null = null;
    if (!ctx.knowledgeAgent && ctx.workId) {
      work = await repo.findOneBy({ author_id: authorId, scope: 'work', work_id: ctx.workId });
    }

    // 全局级
    const global = await repo.findOneBy({ author_id: authorId, scope: 'global' });

    return { function: fn, work, global };
  }

  /** 校验绑定引用的模型是否可用；不可用返回 null（调用方记录回退原因） */
  private async resolveBinding(binding: ModelBindingEntity): Promise<ModelEntity | null> {
    if (!binding.model_catalog_id) return null;
    const model = await this.dataSource.getRepository(ModelEntity).findOneBy({
      id: binding.model_catalog_id,
      author_id: binding.author_id
    });
    if (!model) return null; // model_deleted（外键置空由数据库处理，此处兜底）
    if (model.status !== 'active') return null; // model_disabled
    return model;
  }

  /** 功能级旧配置（§4.2：新功能绑定缺失时参与） */
  private async resolveLegacyFunction(authorId: string, ctx: ModelResolutionContext): Promise<{ provider: ModelProvider; model_id: string } | null> {
    // Agent 旧 model_id
    if (ctx.agentId) {
      const agent = await this.dataSource.getRepository(AgentEntity).findOneBy({ id: ctx.agentId, author_id: authorId });
      if (agent?.model_id) return { provider: this.providerOf(agent.model_id), model_id: agent.model_id };
    }
    // 工作流旧 llm_config.model
    if (ctx.workflowId) {
      const wf = await this.dataSource.getRepository(WorkflowEntity).findOneBy({ id: ctx.workflowId, author_id: authorId });
      const m = wf?.llm_config?.model;
      if (typeof m === 'string' && m) return { provider: this.providerOf(m), model_id: m };
    }
    return null;
  }

  /** 旧全局配置兜底：site_config.llm_config.model */
  private async resolveLegacyGlobal(authorId: string): Promise<{ provider: ModelProvider; model_id: string } | null> {
    const site = await this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId });
    const m = site?.llm_config?.model;
    if (typeof m === 'string' && m) return { provider: this.providerOf(m), model_id: m };
    return null;
  }

  /** 旧模型字符串的 provider 推断（仅用于界面展示与来源；实际 provider 由目录条目给出） */
  private providerOf(modelId: string): ModelProvider {
    if (/claude/i.test(modelId)) return 'anthropic';
    if (/deepseek/i.test(modelId)) return 'deepseek';
    if (/gpt|^o[1-9]/i.test(modelId)) return 'openai';
    return 'other';
  }

  /**
   * 构造解析结果。connection_type 由连接表补充：普通 Provider 条目为 'provider'，
   * 关联 ai_model_connections 的 cURL 条目为 'curl_openai_chat'（供执行层 cURL 运行时适配分支）。
   */
  private async effective(
    model: ModelEntity,
    sourceScope: ModelResolutionSourceScope,
    sourceRef: string | null,
    fallbackReasons: ModelFallbackReason[]
  ): Promise<EffectiveModelResponse> {
    const provider = modelProviderSchema.safeParse(model.provider);
    const connectionType = await this.loadConnectionType(model.id);
    return {
      model_catalog_id: model.id,
      provider: provider.success ? provider.data : 'other',
      model_id: model.model_id,
      connection_type: connectionType,
      source_scope: sourceScope,
      source_ref: sourceRef,
      fallback_reasons: fallbackReasons
    };
  }

  /** 读取连接类型：关联 cURL 连接行时返回其 connection_type，否则 'provider' */
  private async loadConnectionType(modelCatalogId: string): Promise<ModelConnectionType> {
    const conn = await this.dataSource.getRepository(ModelConnectionEntity).findOneBy({
      model_catalog_id: modelCatalogId
    });
    if (conn && conn.connection_type === 'curl_openai_chat') return 'curl_openai_chat';
    return 'provider';
  }

  /** 构造旧配置兜底结果（无目录 ID，provider 为推断值） */
  private legacyEffective(
    legacy: { provider: ModelProvider; model_id: string },
    sourceScope: ModelResolutionSourceScope,
    fallbackReasons: ModelFallbackReason[]
  ): EffectiveModelResponse {
    return {
      model_catalog_id: null,
      provider: legacy.provider,
      model_id: legacy.model_id,
      connection_type: 'provider',
      source_scope: sourceScope,
      source_ref: null,
      fallback_reasons: fallbackReasons
    };
  }
}

/** 推断绑定失效原因（供 fallback_reasons 记录） */
function hitReason(binding: ModelBindingEntity): string {
  if (!binding.model_catalog_id) return 'model_deleted';
  return 'model_disabled';
}
