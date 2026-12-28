// 接口契约 §5.7.2 / §5.7.4 库务 Job 执行器（步 4 · K-Agent-2/3）
//
// 职责：消费 knowledge-jobs 队列中的 kb.* 作业，按 kind 产出 `result`（不直写 L0）：
//   kb.type_detect     → { type, confidence?, reason? }（LLM 判定 + 规则兜底，同判定编排口径）
//   kb.structure       → { type, structured, warnings? }（结构化 Provider，不落条目）
//   kb.auto_tag        → { suggestions[], new_tag_candidates[], prefilled?, llm_dropped? }（写建议表，不改条目标签）
//   kb.link_suggest    → { links[] }（ContextPort 注入 + 文本相似度，不自动建边）
//   kb.consistency_check → { findings[] }（只读报告，不改条目）
//
// 幂等/重试：
// - 同 job 重复投递由 worker 的状态检查兜住（仅 queued 才执行）；成功/失败均写库。
// - 可重试错误：running → queued（releaseForRetry）后抛 KnowledgeAgentJobRetrySignal，
//   由 BullMQ 指数退避重投；达上限（3 次）落 failed + error，不丢原文。
// - 业务错误（条目不存在 / 角色 Agent）不重试，直接 failed。
//
// D29：执行前复核 Agent 归属、启用状态与可绑定性；角色 Agent 不执行，
// 不可用时回落系统兜底 Agent 并在 result.meta 记 agent_fallback。
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import {
  knowledgeConsistencyPayloadSchema,
  knowledgeContextRequestSchema,
  knowledgeEntryTypeSchema,
  knowledgeLinkSuggestPayloadSchema,
  knowledgeStructurePayloadSchema,
  knowledgeTypeDetectPayloadSchema,
  knowledgeAutoTagPayloadSchema,
  KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE,
  type KnowledgeAgentJobResultMeta,
  type KnowledgeConsistencyFinding,
  type KnowledgeEntryType,
  type KnowledgeLinkSuggestItem
} from '@storyforge/contracts';
import { AgentEntity } from '../database/agent.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { AgentService } from '../agent/agent.service';
import { isKnowledgeBindableAgent } from '../agent/knowledge-bindable';
import { KnowledgeJobService, type JobError } from './jobs.processor';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import { KnowledgeContextService } from './knowledge-context.service';
import { KnowledgeAgentJobConsumeService } from './knowledge-agent-job.consume.service';
import { KnowledgeSettingsService } from './knowledge-settings.service';
import {
  KNOWLEDGE_STRUCTURE_PROVIDER,
  type KnowledgeStructureProvider
} from './structure.provider';
import { KNOWLEDGE_TYPE_DETECTION, type KnowledgeTypeDetectionPort } from './knowledge-type-detection.port';
import { resolveDetection } from './knowledge-type-orchestrator';
import { tfidfSimilarity } from './knowledge-linker.service';
import {
  ModelExecutionResolver,
  type ModelExecutionResult
} from '../model/model-execution.resolver';
import { ModelConnectionService } from '../model/model-connection.service';
import { CurlOpenAiChatClient } from '../model/model-curl-client.runtime';
import type { CurlTemplate } from '@storyforge/contracts';

/** kb.* 作业的有界重试（接口契约 §5.7.2「队列可重试（有界）」） */
export const KNOWLEDGE_AGENT_JOB_MAX_ATTEMPTS = 3;
export const KNOWLEDGE_AGENT_JOB_RETRY_BACKOFF_MS = 2_000;

/** 关联建议：文本相似度阈值与条数上限（与 knowledge.link_similarity_threshold 默认 0.15 同口径） */
const LINK_SIMILARITY_THRESHOLD = 0.15;
const LINK_SUGGEST_MAX = 5;

/** kb.* kind 命名空间（§5.7.2：scope=knowledge 由 kind 命名空间体现） */
const KNOWLEDGE_AGENT_JOB_KINDS = new Set<string>([
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
]);

export function isKnowledgeAgentJobKind(kind: string): boolean {
  return KNOWLEDGE_AGENT_JOB_KINDS.has(kind);
}

/** 业务错误（retryable=false 时不走 BullMQ 重试） */
export class KnowledgeAgentJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false
  ) {
    super(message);
    this.name = 'KnowledgeAgentJobError';
  }
}

/** 已落库的重试信号：worker 重新抛给 BullMQ 触发退避重投，不再二次 markFailed */
export class KnowledgeAgentJobRetrySignal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KnowledgeAgentJobRetrySignal';
  }
}

interface ResolvedAgent {
  agentId: string;
  source: 'request' | 'tool' | 'fallback';
  fallback: boolean;
}

interface KindOutcome {
  payload: Record<string, unknown>;
  contextMeta?: Partial<KnowledgeAgentJobResultMeta>;
}

@Injectable()
export class KnowledgeAgentJobExecutor {
  private readonly logger = new Logger(KnowledgeAgentJobExecutor.name);

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeJobService) private readonly jobs: KnowledgeJobService,
    @Inject(AgentService) private readonly agents: AgentService,
    @Inject(KNOWLEDGE_TYPE_DETECTION) private readonly typeDetection: KnowledgeTypeDetectionPort,
    @Inject(KNOWLEDGE_STRUCTURE_PROVIDER) private readonly structure: KnowledgeStructureProvider,
    @Inject(KnowledgeTagSuggestionService)
    private readonly tagSuggestions: KnowledgeTagSuggestionService,
    @Inject(KnowledgeContextService) private readonly contextPort: KnowledgeContextService,
    // D-6：作者级信任自动标（site_config.trust_auto_tag）
    @Inject(KnowledgeSettingsService) private readonly settings: KnowledgeSettingsService,
    // D-6：自动 apply 复用人工 apply 同一套语义（merge_empty_only + 审计 + 幂等）
    @Inject(KnowledgeAgentJobConsumeService)
    private readonly consume: KnowledgeAgentJobConsumeService,
    // P3 收敛子项：逐请求模型解析（MODEL_CONFIG_CENTER 门控；未注入 = 关闭态零变化）
    @Optional()
    @Inject(ModelExecutionResolver)
    private readonly modelResolver?: ModelExecutionResolver,
    // P3b：cURL 条目解密模板构造运行时客户端（@Optional 未注入 = 未接连接服务，fail-open 回落 env）
    @Optional()
    @Inject(ModelConnectionService)
    private readonly modelConnectionService?: ModelConnectionService
  ) {}

  /**
   * 执行一个已置 running 的 kb.* 作业。
   * 成功 → finishSucceeded；可重试错误 → releaseForRetry + RetrySignal；最终失败 → markFailed。
   */
  async execute(entity: KnowledgeJobEntity, attempt: number): Promise<void> {
    try {
      const agent = await this.resolveExecutionAgent(entity);
      const entries = await this.loadEntries(entity);
      const { payload, contextMeta } = await this.dispatch(entity, entries, agent);
      const meta: KnowledgeAgentJobResultMeta = {
        agent_id: agent.agentId,
        agent_source: agent.source,
        ...(agent.fallback ? { agent_fallback: true } : {}),
        entry_count: entries.length,
        ...(contextMeta ?? {})
      };
      await this.jobs.finishSucceeded(entity.id, { ...payload, meta: { ...meta } });
      // D-6：仅 kb.auto_tag 在作者 trust_auto_tag=on 时自动 apply；失败不阻断本 Job 成功
      if (entity.kind === 'kb.auto_tag') await this.autoApplyIfTrusted(entity);
    } catch (error) {
      const jobError = this.toJobError(error);
      const retryable = this.isRetryable(error);
      if (retryable && attempt + 1 < KNOWLEDGE_AGENT_JOB_MAX_ATTEMPTS) {
        await this.jobs.releaseForRetry(entity.id, attempt + 1, jobError);
        throw new KnowledgeAgentJobRetrySignal(jobError.message);
      }
      await this.jobs.markFailed(entity.id, jobError);
    }
  }

  // ───────────────────────────── D-6 信任自动标 ─────────────────────────────

  /**
   * 作者 `trust_auto_tag=on` 时，`kb.auto_tag` 成功后再自动 apply 一次（仅 tags，merge_empty_only）。
   * - off（默认）：不做任何事，保持人工 apply；
   * - 只作用于 kb.auto_tag：link_suggest / consistency_check 不读该设置（本方法仅由 auto_tag 调用）；
   * - 任何失败都不改变 Job 成功状态：读设置失败跳过，apply 失败记日志并回写
   *   `result.meta.auto_apply{status:'failed',error}`，审计仅在真正写入时产生。
   */
  private async autoApplyIfTrusted(entity: KnowledgeJobEntity): Promise<void> {
    let enabled: boolean;
    try {
      enabled = (await this.settings.get(entity.owner_id)).trust_auto_tag;
    } catch (error) {
      this.logger.warn(
        `[kb-job ${entity.id}] 读取 trust_auto_tag 失败，按 off 处理：${errorMessage(error)}`
      );
      return;
    }
    if (!enabled) return;

    try {
      await this.consume.apply(
        entity.owner_id,
        entity.id,
        { fields: ['tags'], tag_mode: KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE },
        { trigger: 'trust_auto_tag' }
      );
    } catch (error) {
      const message = errorMessage(error);
      this.logger.warn(`[kb-job ${entity.id}] 信任自动标 apply 失败（不阻断 Job）：${message}`);
      await this.recordAutoApplyFailure(entity.id, message).catch((recordError) => {
        this.logger.warn(
          `[kb-job ${entity.id}] 自动 apply 失败记录写入失败：${errorMessage(recordError)}`
        );
      });
    }
  }

  /** 自动 apply 失败只回写 result.meta.auto_apply，不改 status/error（Job 仍为 succeeded） */
  private async recordAutoApplyFailure(jobId: string, message: string): Promise<void> {
    const repo = this.dataSource.getRepository(KnowledgeJobEntity);
    const job = await repo.findOneBy({ id: jobId });
    if (!job) return;
    const result = { ...((job.result ?? {}) as Record<string, unknown>) };
    const meta = { ...((result.meta as Record<string, unknown> | undefined) ?? {}) };
    meta.auto_apply = {
      status: 'failed',
      tag_mode: KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE,
      applied_count: 0,
      entry_ids: [],
      error: message.slice(0, 500)
    };
    await repo.update({ id: jobId }, { result: { ...result, meta } });
  }

  // ───────────────────────────── P3 收敛子项：逐请求模型 ─────────────────────────────

  /**
   * 解析知识库库务的逐请求模型（knowledge_agent scope，作者级绑定）。
   * - 开关关闭（MODEL_CONFIG_CENTER=false）/ resolver 未注入 → 返回 undefined（零行为变化）。
   * - 解析失败 / 未配置 → 返回 undefined，回落既有 env 静态模型（fail-open，绝不阻断）。
   * - 普通 Provider 条目：调用方取 `result.model` 透传既有 chat 依赖。
   * - cURL 条目（resolution.connection_type='curl_openai_chat'）：调用方经
   *   `resolveCurlChatForJob` 解密模板构造 curlClient，把 `curlClient.chat` 作为逐请求
   *   chatOverride 传给三消费点；失败 fail-open 回落既有 env 模型（不伪造覆盖，§7.1）。
   * - 本方法不写库（解析快照落账由调用方负责）。
   */
  private async resolveModelForJob(entity: KnowledgeJobEntity): Promise<ModelExecutionResult | undefined> {
    if (!this.modelResolver) return undefined;
    const resolved = await this.modelResolver.resolveForExecution({
      authorId: entity.owner_id,
      scope: 'knowledge_agent'
    });
    return resolved ?? undefined;
  }

  /**
   * 模型配置中心 P3b：cURL 条目逐请求 chat 覆盖（knowledge_agent scope）。
   * - 解析快照非 cURL / 未注入 ModelConnectionService / 无 model_catalog_id / 解密或校验失败
   *   → 返回 undefined（fail-open），调用方沿用既有 env chat 依赖，不因 cURL 运行时异常阻断任务。
   * - 成功 → 返回 `curlClient.chat.bind(curlClient)`（cURL 客户端的 chat 方法），
   *   模板/凭据只在客户端存活期间存在，绝不写入日志或 Job result。
   */
  private async resolveCurlChatForJob(
    entity: KnowledgeJobEntity,
    resolved: ModelExecutionResult
  ): Promise<((input: { system: string; user: string; model?: string }) => Promise<string>) | undefined> {
    if (resolved.resolution.connection_type !== 'curl_openai_chat') return undefined;
    if (!this.modelConnectionService) return undefined;
    const catalogId = resolved.resolution.model_catalog_id;
    if (!catalogId) return undefined;

    let template: CurlTemplate;
    try {
      const conn = await this.modelConnectionService.getConnectionTemplate(entity.owner_id, catalogId);
      const parsed = JSON.parse(conn.template) as CurlTemplate;
      // 防解析失败：模板必须含 type/method/url/body，否则 fail-open
      if (
        parsed?.type !== 'curl_openai_chat' ||
        parsed.method !== 'POST' ||
        !parsed.url ||
        !parsed.body
      ) {
        this.logger.warn(
          `[model-execution] cURL 模板结构非法（fail-open）：scope=knowledge_agent job=${entity.id}`
        );
        return undefined;
      }
      template = parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 模板解密失败（fail-open，回落既有 env 模型）：` +
          `scope=knowledge_agent job=${entity.id} ${message}`
      );
      return undefined;
    }

    try {
      const curlClient = new CurlOpenAiChatClient(template);
      return curlClient.chat.bind(curlClient);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 客户端构造失败（fail-open，回落既有 env 模型）：` +
          `scope=knowledge_agent job=${entity.id} ${message}`
      );
      return undefined;
    }
  }

  // ───────────────────────────── Agent（D29） ─────────────────────────────

  /**
   * 执行前复核：任务解析出的 Agent 必须归属本作者、启用且可绑定（非角色 Agent）。
   * 不满足则回落系统兜底 Agent（仍须可绑定），并回写任务 agent_id，保证角色 Agent 永不执行。
   */
  private async resolveExecutionAgent(entity: KnowledgeJobEntity): Promise<ResolvedAgent> {
    const repo = this.dataSource.getRepository(AgentEntity);
    if (entity.agent_id) {
      const agent = await repo.findOneBy({ id: entity.agent_id });
      if (
        agent &&
        agent.author_id === entity.owner_id &&
        agent.status === 'active' &&
        isKnowledgeBindableAgent(agent)
      ) {
        return {
          agentId: agent.id,
          source: (entity.input?.agent_source as ResolvedAgent['source'] | undefined) ?? 'fallback',
          fallback: false
        };
      }
    }

    const fallback = await this.agents.ensureDefaultAgent(entity.owner_id);
    if (fallback.status !== 'active' || !isKnowledgeBindableAgent(fallback)) {
      throw new KnowledgeAgentJobError(
        'AGENT_NOT_BINDABLE',
        '角色 Agent 不能执行知识库任务',
        false
      );
    }
    if (entity.agent_id !== fallback.id) {
      await this.dataSource
        .getRepository(KnowledgeJobEntity)
        .update({ id: entity.id }, { agent_id: fallback.id });
    }
    return { agentId: fallback.id, source: 'fallback', fallback: true };
  }

  // ───────────────────────────── 条目 ─────────────────────────────

  private readEntryIds(entity: KnowledgeJobEntity): string[] {
    const inputIds = Array.isArray(entity.input?.entry_ids)
      ? (entity.input.entry_ids as unknown[]).filter((v): v is string => typeof v === 'string')
      : [];
    const ids = [...(entity.entry_id ? [entity.entry_id] : []), ...inputIds];
    return [...new Set(ids)];
  }

  private async loadEntries(entity: KnowledgeJobEntity): Promise<KnowledgeEntryEntity[]> {
    const ids = this.readEntryIds(entity);
    if (ids.length === 0) {
      throw new KnowledgeAgentJobError('KNOWLEDGE_ENTRY_NOT_FOUND', '作业缺少 entry_id', false);
    }
    const rows = await this.dataSource
      .getRepository(KnowledgeEntryEntity)
      .find({ where: { id: In(ids) } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const missing = ids.filter((id) => {
      const row = byId.get(id);
      return !row || row.deleted_at !== null || row.owner_id !== entity.owner_id;
    });
    if (missing.length > 0) {
      throw new KnowledgeAgentJobError(
        'KNOWLEDGE_ENTRY_NOT_FOUND',
        `知识条目不存在：${missing.join(',')}`,
        false
      );
    }
    // 保持创建时的条目顺序
    return ids.map((id) => byId.get(id)!);
  }

  // ───────────────────────────── 分派 ─────────────────────────────

  private async dispatch(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[],
    agent: ResolvedAgent
  ): Promise<KindOutcome> {
    switch (entity.kind) {
      case 'kb.type_detect':
        return this.runTypeDetect(entity, entries);
      case 'kb.structure':
        return this.runStructure(entity, entries);
      case 'kb.auto_tag':
        return this.runAutoTag(entity, entries);
      case 'kb.link_suggest':
        return this.runLinkSuggest(entity, entries);
      case 'kb.consistency_check':
        return this.runConsistencyCheck(entity, entries);
      default:
        throw new KnowledgeAgentJobError(
          'KNOWLEDGE_JOB_UNKNOWN_KIND',
          `未知库务作业类型：${entity.kind}（agent=${agent.agentId}）`,
          false
        );
    }
  }

  /** 单条平铺 / 批量 items 的两种 result 形态（§5.7.4） */
  private pack(items: Array<Record<string, unknown>>): Record<string, unknown> {
    if (items.length === 1) {
      const { entry_id: _entryId, ...rest } = items[0]!;
      return rest;
    }
    return { items };
  }

  private async reportProgress(
    jobId: string,
    stage: string,
    processed: number,
    total: number
  ): Promise<void> {
    const percent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
    await this.jobs.reportProgress(jobId, { stage, processed, total, percent });
  }

  // ───────────────────────────── kb.type_detect ─────────────────────────────

  private async runTypeDetect(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<KindOutcome> {
    const items: Array<Record<string, unknown>> = [];
    const resolved = await this.resolveModelForJob(entity);
    const model = resolved?.model;
    // P3b：cURL 条目逐请求 chat 覆盖；失败 fail-open（未传即回落既有 env chat 依赖）
    const chatOverride = resolved ? await this.resolveCurlChatForJob(entity, resolved) : undefined;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const detection = await this.typeDetection.detectType({
        title: entry.title,
        rawContent: entry.original_text,
        ...(model ? { model } : {}),
        ...(chatOverride ? { chatOverride } : {})
      });
      const resolution = resolveDetection({
        detection,
        fallbackInput: { title: entry.title, rawContent: entry.original_text }
      });
      const confidence = resolution.type_confidence ?? (detection.type ? detection.confidence : null);
      const payload = knowledgeTypeDetectPayloadSchema.parse({
        type: resolution.type,
        ...(confidence !== null ? { confidence: round(confidence, 2) } : {}),
        ...(detection.reason ? { reason: detection.reason.slice(0, 500) } : {})
      });
      items.push({ entry_id: entry.id, ...payload });
      await this.reportProgress(entity.id, entity.kind, index + 1, entries.length);
    }
    // 模型配置中心：解析快照落 result.meta（口径与 AI 任务 input_summary.model_resolution 一致）
    return {
      payload: this.pack(items),
      ...(resolved ? { contextMeta: { model_resolution: resolved.resolution } } : {})
    };
  }

  // ───────────────────────────── kb.structure ─────────────────────────────

  private async runStructure(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<KindOutcome> {
    const items: Array<Record<string, unknown>> = [];
    const resolved = await this.resolveModelForJob(entity);
    const model = resolved?.model;
    // P3b：cURL 条目逐请求 chat 覆盖；失败 fail-open（未传即回落既有 env chat 依赖）
    const chatOverride = resolved ? await this.resolveCurlChatForJob(entity, resolved) : undefined;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      // 只产出结构化草案，不写条目（apply 时才落 structured）
      const outcome = await this.structure.structure({
        entryId: entry.id,
        rawContent: entry.original_text,
        entryType: entry.entry_type as KnowledgeEntryType,
        title: entry.title,
        ...(model ? { model } : {}),
        ...(chatOverride ? { chatOverride } : {})
      });
      const payload = knowledgeStructurePayloadSchema.parse({
        type: knowledgeEntryTypeSchema.parse(entry.entry_type),
        structured: outcome.structured,
        ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings.slice(0, 20) } : {})
      });
      items.push({ entry_id: entry.id, ...payload });
      await this.reportProgress(entity.id, entity.kind, index + 1, entries.length);
    }
    return {
      payload: this.pack(items),
      ...(resolved ? { contextMeta: { model_resolution: resolved.resolution } } : {})
    };
  }

  // ───────────────────────────── kb.auto_tag ─────────────────────────────

  private async runAutoTag(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<KindOutcome> {
    const items: Array<Record<string, unknown>> = [];
    const resolved = await this.resolveModelForJob(entity);
    const model = resolved?.model;
    // P3b：cURL 条目逐请求 chat 覆盖；失败 fail-open（未传即回落既有 env chat 依赖）
    const chatOverride = resolved ? await this.resolveCurlChatForJob(entity, resolved) : undefined;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const outcome = await this.tagSuggestions.runSuggestionForEntryDetailed(
        entity.owner_id,
        entry.id,
        model,
        chatOverride
      );
      if (!outcome) {
        throw new KnowledgeAgentJobError(
          'KNOWLEDGE_ENTRY_NOT_FOUND',
          `知识条目不存在：${entry.id}`,
          false
        );
      }
      const payload = knowledgeAutoTagPayloadSchema.parse({
        suggestions: outcome.suggestions,
        new_tag_candidates: outcome.new_tag_candidates,
        ...(outcome.prefilled.length > 0 ? { prefilled: outcome.prefilled } : {}),
        llm_dropped: outcome.llm_dropped
      });
      items.push({ entry_id: entry.id, ...payload });
      await this.reportProgress(entity.id, entity.kind, index + 1, entries.length);
    }
    return {
      payload: this.pack(items),
      ...(resolved ? { contextMeta: { model_resolution: resolved.resolution } } : {})
    };
  }

  // ───────────────────────────── kb.link_suggest ─────────────────────────────

  private async runLinkSuggest(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<KindOutcome> {
    // ContextPort 注入（§5.7.1 同一实现）：提供本条目的相关参考条，作为候选优先来源；
    // 失败 fail-open（meta.context_error），不阻断建议产出。
    const contextMeta = await this.collectContext(entity, entries);

    const items: Array<Record<string, unknown>> = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const candidates = await this.loadLinkCandidates(entity, entry);
      const links: KnowledgeLinkSuggestItem[] = candidates
        .map((candidate) => ({
          target_entry_id: candidate.id,
          score: round(tfidfSimilarity(entry.original_text, candidate.original_text), 4),
          title: candidate.title
        }))
        .filter((candidate) => candidate.score >= LINK_SIMILARITY_THRESHOLD && candidate.target_entry_id !== entry.id)
        .sort((a, b) => b.score - a.score)
        .slice(0, LINK_SUGGEST_MAX)
        .map((candidate) => ({
          target_entry_id: candidate.target_entry_id,
          relation: 'related',
          score: candidate.score,
          reason: `文本相似度 ${candidate.score}（${candidate.title}）`.slice(0, 500)
        }));
      const payload = knowledgeLinkSuggestPayloadSchema.parse({ links });
      items.push({ entry_id: entry.id, ...payload });
      await this.reportProgress(entity.id, entity.kind, index + 1, entries.length);
    }
    return { payload: this.pack(items), contextMeta };
  }

  /** 同域候选条目（全局库按作者、作品库按作品），排除自身与已删条目 */
  private async loadLinkCandidates(
    entity: KnowledgeJobEntity,
    entry: KnowledgeEntryEntity
  ): Promise<Array<{ id: string; title: string; original_text: string }>> {
    const qb = this.dataSource
      .getRepository(KnowledgeEntryEntity)
      .createQueryBuilder('entry')
      .select(['entry.id', 'entry.title', 'entry.original_text'])
      .where('entry.deleted_at IS NULL')
      .andWhere('entry.id <> :selfId', { selfId: entry.id });
    if (entity.library_scope === 'work' && entity.work_id) {
      qb.andWhere('entry.library_scope = :scope', { scope: 'work' })
        .andWhere('entry.work_id = :workId', { workId: entity.work_id });
    } else {
      qb.andWhere('entry.owner_id = :ownerId', { ownerId: entity.owner_id })
        .andWhere('entry.library_scope = :scope', { scope: 'global' });
    }
    return qb.limit(50).getMany();
  }

  // ───────────────────────────── kb.consistency_check ─────────────────────────────

  private async runConsistencyCheck(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<KindOutcome> {
    const contextMeta = await this.collectContext(entity, entries);
    const findings: KnowledgeConsistencyFinding[] = [];

    const titleCount = new Map<string, number>();
    for (const entry of entries) {
      titleCount.set(entry.title_key, (titleCount.get(entry.title_key) ?? 0) + 1);
    }

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (entry.structure_status === 'failed') {
        findings.push({
          level: 'P1',
          entry_id: entry.id,
          message: '条目的结构化状态为失败，建议重新执行结构化作答',
          evidence: `structure_status=failed`
        });
      } else if (!entry.structured) {
        findings.push({
          level: 'P2',
          entry_id: entry.id,
          message: '条目缺少结构化数据，建议执行 kb.structure 后再使用',
          evidence: `entry_type=${entry.entry_type}`
        });
      }
      const duplicates = titleCount.get(entry.title_key) ?? 0;
      if (duplicates > 1) {
        findings.push({
          level: 'P1',
          entry_id: entry.id,
          message: `标题「${entry.title}」在本次巡检的 ${entries.length} 条中重复 ${duplicates} 次`,
          evidence: `title_key=${entry.title_key}`
        });
      }
      await this.reportProgress(entity.id, entity.kind, index + 1, entries.length);
    }

    // 层级排序：P0 → P1 → P2（同级按输入顺序）
    const order: Record<string, number> = { P0: 0, P1: 1, P2: 2 };
    findings.sort((a, b) => order[a.level]! - order[b.level]!);
    const payload = knowledgeConsistencyPayloadSchema.parse({ findings });
    return { payload, contextMeta };
  }

  // ───────────────────────────── ContextPort ─────────────────────────────

  /**
   * 进程内调用 ContextPort 取相关参考条（只读、fail-open）。
   * 任务缺少 work_id 时按 global；失败只记 meta.context_error，不影响结果产出。
   */
  private async collectContext(
    entity: KnowledgeJobEntity,
    entries: KnowledgeEntryEntity[]
  ): Promise<Partial<KnowledgeAgentJobResultMeta>> {
    try {
      const queryText = entries
        .map((entry) => `${entry.title}\n${entry.original_text.slice(0, 400)}`)
        .join('\n')
        .slice(0, 2000);
      const result = await this.contextPort.assemble(entity.owner_id, knowledgeContextRequestSchema.parse({
        ...(entity.work_id ? { work_id: entity.work_id } : {}),
        task_type: 'kb_qa',
        query_text: queryText,
        include_subgraph: false,
        max_entries: 8
      }));
      return {
        context_entry_ids: result.meta.entry_ids,
        context_truncated: result.meta.truncated
      };
    } catch (error) {
      this.logger.warn(
        `[kb-job ${entity.id}] ContextPort 注入失败（fail-open）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { context_error: 'context_error' };
    }
  }

  // ───────────────────────────── 错误归一 ─────────────────────────────

  private isRetryable(error: unknown): boolean {
    if (error instanceof KnowledgeAgentJobError) return error.retryable;
    return true;
  }

  private toJobError(error: unknown): JobError {
    if (error instanceof KnowledgeAgentJobRetrySignal) {
      return { code: 'KNOWLEDGE_AGENT_JOB_FAILED', message: error.message };
    }
    if (error instanceof KnowledgeAgentJobError) {
      return { code: error.code, message: error.message.slice(0, 500) };
    }
    if (error instanceof Error) {
      return { code: 'KNOWLEDGE_AGENT_JOB_FAILED', message: error.message.slice(0, 500) };
    }
    return { code: 'KNOWLEDGE_AGENT_JOB_FAILED', message: '库务作业执行失败' };
  }
}

/** 数值归一（避免浮点噪声写入 result） */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 错误消息归一（日志与 meta.auto_apply 共用） */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
