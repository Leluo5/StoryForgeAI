import { Inject, Injectable, Logger, Optional, forwardRef } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { Job, Worker, UnrecoverableError } from 'bullmq';
import type { AiTaskEvent, KnowledgeInjection, PlotTreeDraftPayload, ProseMirrorNode, CharacterMemoryInjection, KnowledgeContextResult } from '@storyforge/contracts';
import {
  KNOWLEDGE_INJECTION_MAX_CHARS,
  KNOWLEDGE_INJECTION_MAX_ENTRIES,
  knowledgeContextRequestSchema,
  knowledgeInjectionSchema,
  subgraphContextSchema,
  subgraphExtraIdsSchema
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AgentEntity } from '../database/agent.entity';
import { resolveAgentModelParams, type AgentModelParams } from '../agent/model-config';
import {
  emptyKnowledgeInjection,
  renderKnowledgePromptBlock
} from '../knowledge/knowledge-injection.service';
import { KnowledgeContextService, type KnowledgeSubgraphPort } from '../knowledge/knowledge-context.service';
import {
  knowledgeContextToInjection,
  renderKnowledgeContextPromptBlocks
} from '../knowledge/knowledge-context-prompt';
import { CharacterMemoryInjectionService, renderCharacterMemoryPromptBlock } from '../character/character-memory-injection.service';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { AuditService } from '../revision/audit.service';
import { AI_TASK_QUEUE_NAME } from './ai-task.queue';
import { AiModelError, type AiModelProvider, type AiModelContext, type AiModelCandidate, AI_MODEL_PROVIDER } from './ai-model.provider';
import { AiTaskEventBus, AI_TASK_EVENT_BUS } from './ai-task.sse';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { buildCharacterRefContext } from '../plot/plot-character-roster';
import { renderPlotNodeDraftPromptBlock } from '../plot/plot-node-draft';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import {
  MockPlotModelProvider,
  PlotModelError,
  type PlotContextNode,
  type PlotModelProvider,
  type PlotStepCandidate,
  type PlotStepContext,
  type PlotTreeContext,
  PLOT_MODEL_PROVIDER
} from '../plot/plot-model.provider';
import { PlotTaskHandler } from '../plot/plot-task.handler';
import { RealPlotModelProvider } from '../plot/real-plot-model.provider';
import {
  CharacterTaskHandler,
  type CharacterTaskContext
} from '../character/character-task.handler';
import {
  CharacterMapTaskHandler,
  type CharacterMapTaskContext
} from '../character/character-map.handler';
import { CollabTaskHandler } from '../collab/collab-task.handler';
import { CollabUpstreamError } from '../collab/channel/collab-upstream.error';
import { WorkflowRunHandler } from '../collab/workflow-run.handler';
import { env } from '../config/env';
import { ModelExecutionResolver, type ModelExecutionResult, type ModelExecutionScope } from '../model/model-execution.resolver';
import { ModelConnectionService } from '../model/model-connection.service';
import { CurlOpenAiChatClient } from '../model/model-curl-client.runtime';
import type { CurlTemplate } from '@storyforge/contracts';
import { RealAiModelProvider } from './real-ai-model.provider';
import {
  MockSelectionRewriteProvider,
  RealSelectionRewriteProvider,
  SELECTION_REWRITE_PROVIDER,
  SelectionRewriteError,
  buildSelectionWindow,
  deriveCandidateId,
  trimToBudget,
  type SelectionRewriteInput,
  type SelectionRewriteProvider
} from './selection-rewrite.provider';
import { readSelectionFromDocument } from '../editor/selection-document';
import { FeatureSettingsService } from '../feature-settings/feature-settings.service';
import type { FeatureSettingValue } from '@storyforge/contracts';
import {
  DEFAULT_SELECTION_LIMITS,
  DEFAULT_SELECTION_PROMPT_BUDGET,
  clampSelectionCandidates,
  resolveSelectionLimits,
  resolveSelectionPromptBudget,
  type SelectionLimitKey,
  type SelectionLimits,
  type SelectionPromptBudget,
  type SelectionPromptBudgetKey
} from './selection-prompt-budget';

// ───────────────────────────── 结果映射端口（A6 实现，避免 A5↔A6 循环依赖） ─────────────────────────────

export interface AiRevisionSetResult {
  /** 修订集 id；章节基准版本已变化（stale）时为 null */
  revision_set_id: string | null;
  /** 候选输出基于旧版本生成，作者需提示重新生成 */
  stale: boolean;
}

export interface AiResultMapperPort {
  /**
   * 生成 AI 修订集（actor_type='ai' / ai_set=true）。
   * @param manager 调用方事务（修订集创建与任务状态推进需原子）
   */
  toAiRevisionSet(
    manager: EntityManager,
    ctx: { authorId: string; workId: string; chapterId: string; baseVersion: number; candidateDocument: ProseMirrorNode }
  ): Promise<AiRevisionSetResult>;
}

export const AI_RESULT_MAPPER = Symbol('AI_RESULT_MAPPER');

// ───────────────────────────── 处理器 ─────────────────────────────

/** 写进度事件：event_seq 单调递增（UNIQUE(task_id, event_seq) 兜底），同步推进并持久化 task.event_seq */
async function appendEvent(
  manager: EntityManager,
  task: AiTaskEntity,
  bus: AiTaskEventBus,
  type: 'queued' | 'running' | 'progress' | 'candidate' | 'succeeded' | 'failed' | 'cancelled',
  payload: Record<string, unknown>,
  /** 候选事件去重键（M-Ed-2）：局部唯一索引冲突时抛 AppendEventDuplicateError，调用方静默跳过 */
  candidateId?: string
): Promise<void> {
  const seq = task.event_seq + 1;
  const event = manager.getRepository(AiTaskEventEntity).create();
  event.id = randomUUID();
  event.task_id = task.id;
  event.event_seq = seq;
  event.type = type;
  event.payload = payload;
  event.candidate_id = candidateId ?? null;
  try {
    await manager.save(event);
  } catch (err) {
    // 候选去重：uq_ai_task_events_candidate 冲突（23505）→ 同任务同 index 已有候选，静默跳过
    if (isUniqueViolation(err)) throw new AppendEventDuplicateError('candidate already exists');
    throw err;
  }
  task.event_seq = seq;
  await manager.save(task);
  // 广播给该任务的所有 SSE 订阅者（payload 完整，订阅者无需回读 DB；事务内广播安全）
  bus.publish(task.id, {
    id: event.id,
    task_id: task.id,
    event_seq: seq,
    type: type as AiTaskEvent['type'],
    payload,
    created_at: event.created_at.toISOString()
  });
}

/** 候选事件去重冲突（Postgres 局部唯一索引 23505）：同任务同 index 重试复用同一 candidate_id */
class AppendEventDuplicateError extends Error {}

/** 判定是否为唯一约束冲突（Postgres 23505） */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/** 未装配子图端口时的兜底：章节生成不重复构建子图（§7.2），恒返回空块 */
const NO_SUBGRAPH_PORT: KnowledgeSubgraphPort = {
  build: async () => ({ rendered: '', nodes: [] })
};

interface BaseProcessContext {
  taskId: string;
  authorId: string;
  tool: string;
  inputSummary: Record<string, unknown>;
}

interface ChapterProcessContext extends BaseProcessContext {
  kind: 'chapter';
  workId: string;
  chapterId: string;
  baseVersion: number;
  baseDocument: ProseMirrorNode;
  /** 知识注入快照（input_summary.knowledge_injection 解析结果或 ContextPort 组装结果；D12 / P0-3） */
  knowledgeInjection: KnowledgeInjection;
  /** 已渲染的参考素材块（ContextPort 或前端快照，空串表示不插入标题） */
  knowledgePromptBlock: string;
  /** 已渲染的子图块（ContextPort subgraph_block 优先，回落任务创建时快照；空串不插入标题） */
  subgraphPromptBlock: string;
  /** 角色记忆注入快照（input_summary.memory 解析结果；RA-2 T05） */
  memoryInjection: CharacterMemoryInjection;
  /** Agent 模型参数（T1.4）：来自任务绑定 Agent 的 model_config；未配置为空对象 */
  modelParams: AgentModelParams;
  /** 模型配置中心 P3：执行层解析出的模型名；未配置中心/解析失败时缺省，零行为变化 */
  model?: string;
  /**
   * 模型配置中心 P3b：解析结果的连接类型（'provider' | 'curl_openai_chat'）。
   * cURL 条目为 'curl_openai_chat'，调用方据此解密模板构造 CurlOpenAiChatClient 执行。
   * 绝不携带模板/凭据。
   */
  connectionType?: string;
}

/**
 * 从 input_summary 安全解析知识注入快照。
 * 前端写入时未做结构校验（input_summary 为宽松 record），此处按契约 schema 校验；
 * 缺失或畸形一律按空注入处理，不阻断任务（与事件 meta 一致记为空数组）。
 */
function parseKnowledgeInjection(summary: Record<string, unknown> | null | undefined): KnowledgeInjection {
  const parsed = knowledgeInjectionSchema.safeParse(summary?.knowledge_injection);
  return parsed.success ? parsed.data : emptyKnowledgeInjection();
}

/**
 * M3c-7 T08：从 input_summary.subgraph 取渲染块（创建任务时已按契约校验并落库）。
 * 缺失或畸形一律按空块处理，编排模板据此不插入标题；不重复构建子图（§7.2）。
 */
function parseSubgraphBlock(summary: Record<string, unknown> | null | undefined): string {
  const parsed = subgraphContextSchema.safeParse(summary?.subgraph);
  return parsed.success ? parsed.data.rendered : '';
}


interface PlotDerivationProcessContext extends BaseProcessContext {
  kind: 'plot';
  workId: string;
  operation: 'derivation';
  sessionId: string;
  stepNo: number;
  // W17 分叉：非空时结果写分叉行而非主线步骤
  forkId: string | null;
  plot: PlotStepContext;
}

interface PlotGenerationProcessContext extends BaseProcessContext {
  kind: 'plot';
  workId: string;
  operation: 'generation';
  draftId: string;
  plot: PlotTreeContext;
}

type PlotProcessContext = PlotDerivationProcessContext | PlotGenerationProcessContext;

interface CharacterProcessContext extends BaseProcessContext {
  kind: 'character';
  workId: string;
}

interface CharacterMapProcessContext extends BaseProcessContext {
  kind: 'character_map';
  workId: string;
  /** 模型配置中心 P3：执行层解析出的模型名；未配置中心/解析失败时缺省，零行为变化 */
  model?: string;
}

interface RoleProfileProcessContext extends BaseProcessContext {
  kind: 'role_profile';
  workId: string;
}

interface WorkflowRunProcessContext extends BaseProcessContext {
  kind: 'workflow_run';
  workId: string | null; // M4-T7 工作流运行任务可能无作品归属
}

/**
 * M-Ed-2 选区 AI 任务上下文（scope='editor'）。
 * 选区原文不入库（input_summary 只存 mode/from/to/length/tone/ratio），
 * 由 startRunning 按 chapter_id + base_version 读权威正文重建。
 */
interface EditorProcessContext extends BaseProcessContext {
  kind: 'editor';
  workId: string;
  chapterId: string;
  baseVersion: number;
  /** 上下文窗口（已按 6000 字预算裁剪，供 Provider 组装提示词） */
  windowBefore: string;
  windowAfter: string;
  chapterTitle: string;
  /** 权威选区原文（服务端从 document 取出；with input_summary.length 不一致时以服务端为准） */
  selectionText: string;
  selectionLength: number;
  from: number;
  to: number;
  mode: 'continue' | 'polish' | 'expand' | 'condense' | 'rewrite';
  tone: 'concise' | 'webnovel' | 'literary';
  ratio: number | null;
  /** 候选条数（1–3，缺省 1） */
  candidates: number;
  /** 模型配置中心 P3：执行层解析出的模型名；未配置中心/解析失败时缺省，零行为变化 */
  model?: string;
}

type ProcessContext = ChapterProcessContext | PlotProcessContext | CharacterProcessContext | RoleProfileProcessContext | WorkflowRunProcessContext | CharacterMapProcessContext | EditorProcessContext;

/**
 * AI 任务处理器：消费 BullMQ 队列，执行一次 AI 创作任务。
 * 状态流：queued → running → succeeded / failed；被取消（cancelled）时检查点退出。
 * 失败语义：retryable 模型错误按 BullMQ 退避重试（共 attempts 次）；超限/不可重试标 failed。
 * 并发上限：M5 T04 / 06 域 T1.3 起由 `env.AI_TASK_QUEUE_CONCURRENCY`（1–32，默认 8）提供，越界启动失败。
 */
@Injectable()
export class AiTaskProcessor {
  private readonly logger = new Logger(AiTaskProcessor.name);

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(AI_MODEL_PROVIDER) private readonly model: AiModelProvider,
    @Inject(AI_RESULT_MAPPER) private readonly mapper: AiResultMapperPort,
    @Inject(AI_TASK_EVENT_BUS) private readonly eventBus: AiTaskEventBus,
    @Inject(PLOT_MODEL_PROVIDER) private readonly plotModel: PlotModelProvider = new MockPlotModelProvider(),
    @Inject(PlotTaskHandler) private readonly plotHandler: PlotTaskHandler = new PlotTaskHandler(),
    @Optional()
    @Inject(forwardRef(() => CharacterTaskHandler))
    private readonly characterHandler?: CharacterTaskHandler,
    @Optional()
    @Inject(forwardRef(() => CharacterMapTaskHandler))
    private readonly characterMapHandler?: CharacterMapTaskHandler,
    @Optional()
    @Inject(CollabTaskHandler)
    private readonly collabHandler?: CollabTaskHandler,
    @Optional()
    @Inject(WorkflowRunHandler)
    private readonly workflowRunHandler?: WorkflowRunHandler,
    @Optional()
    @Inject(SELECTION_REWRITE_PROVIDER)
    private readonly selectionRewrite: SelectionRewriteProvider = new MockSelectionRewriteProvider(),
    /**
     * W28 P1 首批：选区提示词预算的作者级生效值来源。
     * 可选注入：单测直接 new 或未装配时回落到注册表默认，行为与 P0 完全一致。
     */
    @Optional()
    @Inject(FeatureSettingsService)
    private readonly featureSettings: FeatureSettingsService | null = null,
    /** P0-3：知识上下文 ContextPort（KnowledgeModule 装配；单测省略时按需懒建） */
    @Optional()
    @Inject(KnowledgeContextService)
    private readonly contextPort: KnowledgeContextService | null = null,
    /**
     * 模型配置中心 P3：执行层模型解析（ModelModule 装配；单测直接 new 时缺省）。
     * 未注入或开关关闭时恒不触发解析，行为与改造前完全一致。
     */
    @Optional()
    @Inject(ModelExecutionResolver)
    private readonly modelExecutionResolver: ModelExecutionResolver | null = null,
    /**
     * 模型配置中心 P3b：cURL 连接解密（ModelConnectionService）。
     * 可选注入：单测直接 new 时缺省；未注入时 cURL 条目回退既有 env 模型（fail-open）。
     */
    @Optional()
    @Inject(ModelConnectionService)
    private readonly modelConnectionService: ModelConnectionService | null = null
  ) {}

  /** RA-2 T05：角色记忆注入服务（懒实例化，仅依赖 DataSource，避免与 CharacterModule 循环依赖） */
  private memoryInjectionService?: CharacterMemoryInjectionService;
  private get memoryService(): CharacterMemoryInjectionService {
    if (!this.memoryInjectionService) {
      this.memoryInjectionService = new CharacterMemoryInjectionService(this.dataSource);
    }
    return this.memoryInjectionService;
  }

  /**
   * 模型配置中心 P3：执行层模型解析（fail-open）。
   * - 开关关闭 / 未注入 resolver → 返回 null，零行为变化。
   * - 解析失败 / cURL 条目不支持 → 返回 null（resolver 内已记日志），回落既有 env 模型。
   * - 成功 → 返回解析结果，调用方写入 input_summary.model_resolution 快照并透传 model。
   */
  private async resolveExecutionModel(
    scope: ModelExecutionScope,
    input: { authorId: string; workId?: string; agentId?: string; workflowId?: string }
  ): Promise<ModelExecutionResult | null> {
    if (!this.modelExecutionResolver) return null;
    return this.modelExecutionResolver.resolveForExecution({
      authorId: input.authorId,
      scope,
      ...(input.workId ? { workId: input.workId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {})
    });
  }

  /**
   * 模型配置中心 P3b：从 input_summary 解析快照读取 cURL 目录条目并解密模板，构造 cURL 运行时客户端。
   * - 未注入 ModelConnectionService / 无 model_catalog_id / 解密或校验失败 → 返回 null（fail-open），
   *   调用方回落既有 env Provider，不因 cURL 运行时异常阻断任务。
   * - 成功 → 返回 CurlOpenAiChatClient（模板/凭据只在客户端存活期间存在，绝不写入日志或 input_summary）。
   * @param authorId 模型归属作者（getConnectionTemplate 按作者校验目录条目归属）
   * @param logScope 日志用作用域标识（如 chapter/plot/editor/character_map），便于追踪失败来源
   */
  private async createCurlClient(
    authorId: string,
    inputSummary: Record<string, unknown> | null | undefined,
    logScope: string
  ): Promise<CurlOpenAiChatClient | null> {
    if (!this.modelConnectionService) return null;
    // model_catalog_id 由解析快照携带；未解析出目录条目（旧配置兜底）时无 cURL 连接可解密
    const catalogId = (inputSummary?.model_resolution as { model_catalog_id?: string | null } | undefined)?.model_catalog_id;
    if (!catalogId) return null;

    let template: CurlTemplate;
    try {
      const conn = await this.modelConnectionService.getConnectionTemplate(authorId, catalogId);
      const parsed = JSON.parse(conn.template) as CurlTemplate;
      // 防解析失败：模板必须含 type/method/url/body，否则 fail-open
      if (
        parsed?.type !== 'curl_openai_chat' ||
        parsed.method !== 'POST' ||
        !parsed.url ||
        !parsed.body
      ) {
        this.logger.warn(`[model-execution] cURL 模板结构非法（fail-open）：scope=${logScope}`);
        return null;
      }
      template = parsed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 模板解密失败（fail-open，回落既有 env 模型）：scope=${logScope} ${message}`
      );
      return null;
    }

    try {
      return new CurlOpenAiChatClient(template);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 客户端构造失败（fail-open，回落既有 env 模型）：scope=${logScope} ${message}`
      );
      return null;
    }
  }

  /**
   * 模型配置中心 P3b：cURL 条目运行时执行。
   * - 未注入 ModelConnectionService / 无 model_catalog_id / 解密或解析失败 → 返回 null（fail-open），
   *   调用方回落既有 env Provider，不因 cURL 运行时异常阻断任务。
   * - 成功 → 返回候选文档 + 用量（与 this.model.generate 同构），调用方走 finishSucceeded。
   * 绝不把模板/凭据写入日志或 input_summary。
   */
  private async generateWithCurl(
    context: ChapterProcessContext
  ): Promise<{ candidateDocument: AiModelCandidate['candidateDocument']; usage?: AiModelCandidate['usage'] } | null> {
    const curlClient = await this.createCurlClient(context.authorId, context.inputSummary, 'chapter');
    if (!curlClient) return null;

    try {
      const realProvider = new RealAiModelProvider(curlClient);
      return await realProvider.generate({
        ...context,
        knowledgePromptBlock: context.knowledgePromptBlock,
        memoryPromptBlock: renderCharacterMemoryPromptBlock(context.memoryInjection),
        subgraphPromptBlock: context.subgraphPromptBlock,
        plotNodePromptBlock: renderPlotNodeDraftPromptBlock(context.inputSummary)
      });
    } catch (error) {
      // cURL 运行时错误不落模板/凭据；只记脱敏后的可读消息，回落既有 env Provider
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] cURL 运行时执行失败（fail-open，回落既有 env 模型）：chapter=${context.chapterId} ${message}`
      );
      return null;
    }
  }

  /**
   * 模型配置中心 P3b：判断任务解析快照是否为 cURL 条目（input_summary.model_resolution）。
   * 章节链路另有 context.connectionType（同口径）；plot/editor/character_map 等链路无该字段，
   * 一律以解析快照为准——快照在任务启动时写入，不含模板/凭据。
   */
  private isCurlResolution(inputSummary: Record<string, unknown> | null | undefined): boolean {
    return (
      (inputSummary?.model_resolution as { connection_type?: string } | undefined)?.connection_type ===
      'curl_openai_chat'
    );
  }

  /** RA-2 T05：从 input_summary 解析注入角色 id 列表（宽松：非数组/非字符串一律跳过） */
  private parseCharacterIds(summary: Record<string, unknown> | null | undefined): string[] {
    const value = summary?.character_ids;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string');
  }

  /**
   * 知识上下文 ContextPort（§5.7.1 / P0-3 章节生成接入）。
   * 生产装配由 KnowledgeModule 注入（含子图端口与作者级限流）；单测直接 new 时按需懒建，
   * 仅依赖 DataSource（不构建子图、不接限流），保证与模块解耦可测。
   */
  private fallbackContextPort?: KnowledgeContextService;
  private get knowledgeContext(): KnowledgeContextService {
    if (this.contextPort) return this.contextPort;
    if (!this.fallbackContextPort) {
      this.fallbackContextPort = new KnowledgeContextService(this.dataSource, NO_SUBGRAPH_PORT);
    }
    return this.fallbackContextPort;
  }

  /**
   * 服务端重解析的 entry_ids：优先 input_summary.entry_ids（作者点选的唯一事实来源）；
   * 旧客户端仅带快照时，以快照 refs 作为重解析输入（不直接信任快照内容）。
   */
  private parseKnowledgeEntryIds(summary: Record<string, unknown> | null | undefined): string[] {
    const value = summary?.entry_ids;
    let ids: string[] = [];
    if (Array.isArray(value)) {
      ids = value.filter((item): item is string => typeof item === 'string');
    }
    if (ids.length === 0) {
      const parsed = knowledgeInjectionSchema.safeParse(summary?.knowledge_injection);
      ids = parsed.success ? parsed.data.refs.map((ref) => ref.entry_id) : [];
    }
    // 推荐「加入生成」extras 条目（卷 F 第五部）：与显式条目合并去重，一并交给 ContextPort
    return [...new Set([...ids, ...this.parseExtraIds(summary?.extra_entry_ids)])];
  }

  /** input_summary 里的 extras（卷 F 第五部）：脏值/超限只丢 extras，不影响原注入 */
  private parseExtraIds(value: unknown): string[] {
    const list = Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
    const parsed = subgraphExtraIdsSchema.safeParse(list);
    return parsed.success ? parsed.data : [];
  }

  /**
   * 生成前知识上下文（接口契约 §5.7.1 / P0-3）：ContextPort 为唯一组装实现。
   * - `KNOWLEDGE_INJECTION` 开启：进程内调 `resolveForGeneration`（fail-open），把
   *   subgraph_block / reference_blocks / setting_cards 映射为与旧注入等价的提示块，
   *   结果回写 input_summary.knowledge_injection 供审计/重放；前端预览退回「可选能力」。
   * - 关闭：与改造前完全一致，直接采用前端快照（parseKnowledgeInjection，fail-open 空注入），
   *   且不发生任何知识库/Redis 查询。
   * - `partial_errors` 只记日志（不进提示、不阻断生成）；ContextPort 失败按空注入处理。
   */
  private async resolveKnowledgeInjection(
    task: AiTaskEntity,
    manager: EntityManager
  ): Promise<{ injection: KnowledgeInjection; knowledgePromptBlock: string; subgraphPromptBlock: string }> {
    const summary = task.input_summary ?? {};
    // 子图块真源仍是任务创建时快照（§7.2 不重复构建子图）；ContextPort 有块时优先
    const snapshotSubgraph = parseSubgraphBlock(summary);
    if (!env.KNOWLEDGE_INJECTION) {
      const snapshot = parseKnowledgeInjection(summary);
      return {
        injection: snapshot,
        knowledgePromptBlock: renderKnowledgePromptBlock(snapshot),
        subgraphPromptBlock: snapshotSubgraph
      };
    }

    const entryIds = this.parseKnowledgeEntryIds(summary);
    const result = await this.resolveContextForGeneration(task, entryIds);    if (result?.meta.partial_errors?.length) {
      this.logger.warn(
        `知识上下文软失败（fail-open，不阻断生成）：task=${task.id} partial_errors=${result.meta.partial_errors.join(',')}`
      );
    }
    const blocks = renderKnowledgeContextPromptBlocks(result);
    const injection = result
      ? knowledgeInjectionSchema.parse(knowledgeContextToInjection(result, entryIds))
      : emptyKnowledgeInjection();
    if (entryIds.length > 0 || summary.knowledge_injection !== undefined) {
      task.input_summary = { ...summary, knowledge_injection: injection };
      await manager.save(task);
    }
    return {
      injection,
      knowledgePromptBlock: blocks.knowledgePromptBlock,
      subgraphPromptBlock: blocks.subgraphPromptBlock || snapshotSubgraph
    };
  }

  /**
   * ContextPort 请求映射（§5.7.1 请求体）：
   * - 只带作者显式点选的条目（extra_entry_ids）+ 旧注入预算（8 条 / 4000 字），
   *   保证开启态不因接入 ContextPort 而少注入作者点选素材；
   * - `include_subgraph=false`：子图仍用任务创建时快照（§7.2）。
   */
  private async resolveContextForGeneration(
    task: AiTaskEntity,
    entryIds: string[]
  ): Promise<KnowledgeContextResult | null> {
    const parsed = knowledgeContextRequestSchema.safeParse({
      work_id: task.work_id!,
      task_type: 'scene_write',
      // 推荐「加入生成」extras（卷 F 第五部）：与任务创建时的子图快照同源，一并交给 ContextPort
      extra_focus_ids: this.parseExtraIds(task.input_summary?.extra_focus_ids),
      extra_entry_ids: entryIds,
      include_subgraph: false,
      max_entries: KNOWLEDGE_INJECTION_MAX_ENTRIES,
      max_chars: KNOWLEDGE_INJECTION_MAX_CHARS
    });
    if (!parsed.success) {
      this.logger.warn(`知识上下文请求非法（按空注入处理）：task=${task.id}`);
      return null;
    }
    // 章节分支已校验 work_id 非空
    return this.knowledgeContext.resolveForGeneration(task.created_by, task.work_id!, parsed.data);
  }

  /** 创建消费该队列的 BullMQ Worker（A8 在 main.ts 启动；测试可直接调用） */
  createWorker(): Worker {
    const worker = new Worker(
      AI_TASK_QUEUE_NAME,
      (job) => this.process(job),
      {
        connection: { url: this.redisUrl(), maxRetriesPerRequest: null },
        concurrency: env.AI_TASK_QUEUE_CONCURRENCY
      }
    );
    // 兜底：最终失败但 DB 任务仍非终态 → 标 failed（process 内已处理，此处仅防进程异常遗漏）
    worker.on('failed', (job, err) => void this.onJobFailed(job, err));
    worker.on('error', (err) => this.logger.error(`Worker error: ${err.message}`));
    return worker;
  }

  /** 单次执行（BullMQ processor 回调） */
  async process(job: Job<{ taskId: string }>): Promise<void> {
    const taskId = job.data.taskId;
    const attempts = job.opts.attempts ?? 1;
    const isFinalAttempt = job.attemptsMade + 1 >= attempts;
    try {
      const started = await this.startRunning(taskId, job.attemptsMade);
      if (started.skipped) return; // 任务已被取消/完成，无事可做

      if (started.context.kind === 'character') {
        if (!this.characterHandler) {
          throw new Error('CharacterTaskHandler 未装配');
        }
        const summary = await this.characterHandler.handle({
          taskId: started.context.taskId,
          authorId: started.context.authorId,
          workId: started.context.workId,
          tool: started.context.tool,
          inputSummary: started.context.inputSummary
        });
        await this.finishCharacterSucceeded(started.context, summary);
        return;
      }

      // M4-T8 AI 建图（scope='character_map'，无章节；仅基于已入库角色生成关系边）
      if (started.context.kind === 'character_map') {
        if (!this.characterMapHandler) {
          throw new Error('CharacterMapTaskHandler 未装配');
        }
        const summary = await this.characterMapHandler.handle({
          taskId: started.context.taskId,
          authorId: started.context.authorId,
          workId: started.context.workId,
          tool: started.context.tool,
          inputSummary: started.context.inputSummary,
          ...(started.context.model ? { model: started.context.model } : {})
        });
        await this.finishCharacterMapSucceeded(started.context, summary);
        return;
      }

      if (started.context.kind === 'role_profile') {
        if (!this.collabHandler) {
          throw new Error('CollabTaskHandler 未装配');
        }
        const summary = await this.collabHandler.handle({
          taskId: started.context.taskId,
          authorId: started.context.authorId,
          workId: started.context.workId,
          tool: started.context.tool,
          inputSummary: started.context.inputSummary
        });
        await this.finishRoleProfileSucceeded(started.context, summary);
        return;
      }

      // M4-T7 工作流运行（scope='workflow_run'，无章节、可无作品归属）
      if (started.context.kind === 'workflow_run') {
        if (!this.workflowRunHandler) {
          throw new Error('WorkflowRunHandler 未装配');
        }
        const summary = await this.workflowRunHandler.handle({
          taskId: started.context.taskId,
          authorId: started.context.authorId,
          workId: started.context.workId,
          tool: started.context.tool,
          inputSummary: started.context.inputSummary
        });
        await this.finishWorkflowRunSucceeded(started.context, summary);
        return;
      }

      // M-Ed-2 选区 AI（scope='editor'）：候选只写 ai_task_events，不进 revision_sets、不进正文
      if (started.context.kind === 'editor') {
        await this.handleEditorTask(started.context);
        return;
      }

      if (started.context.kind === 'plot') {
        // 模型配置中心 P3b：剧情链路 cURL 运行时适配。
        // 解析到 cURL 条目（input_summary.model_resolution.connection_type='curl_openai_chat'）时，
        // 逐请求构造 CurlOpenAiChatClient 作为 chat 端口，包成 RealPlotModelProvider 执行；
        // 失败 fail-open 回落既有 this.plotModel（env Provider），不因 cURL 运行时异常阻断任务。
        if (this.isCurlResolution(started.context.inputSummary)) {
          const curlClient = await this.createCurlClient(
            started.context.authorId,
            started.context.inputSummary,
            'plot'
          );
          if (curlClient) {
            const curlPlotModel = new RealPlotModelProvider(curlClient);
            if (started.context.operation === 'generation') {
              const payload = await curlPlotModel.generateTree(started.context.plot);
              await this.finishPlotGenerationSucceeded(started.context, payload);
              return;
            }
            const plotCandidate = await curlPlotModel.generateStep(started.context.plot);
            if (started.context.forkId) {
              await this.finishPlotForkSucceeded(started.context, plotCandidate);
              return;
            }
            await this.finishPlotSucceeded(started.context, plotCandidate);
            return;
          }
          // curlClient 为 null 表示 cURL 运行时不可用（未注入连接服务/解密失败），继续走既有 Provider
        }
        if (started.context.operation === 'generation') {
          const payload = await this.plotModel.generateTree(started.context.plot);
          await this.finishPlotGenerationSucceeded(started.context, payload);
          return;
        }
        const plotCandidate = await this.plotModel.generateStep(started.context.plot);
        if (started.context.forkId) {
          await this.finishPlotForkSucceeded(started.context, plotCandidate);
          return;
        }
        await this.finishPlotSucceeded(started.context, plotCandidate);
        return;
      }

      // 模型配置中心 P3b：cURL 条目走独立运行时客户端（模板 URL/凭据/请求头来自加密模板，
      // 不能复用既有 env Provider）。解密模板→构造 CurlOpenAiChatClient→RealAiModelProvider 执行。
      // 失败 fail-open：回落既有 env Provider（this.model），不因 cURL 运行时异常阻断任务。
      if (started.context.connectionType === 'curl_openai_chat') {
        const candidate = await this.generateWithCurl(started.context);
        if (candidate) {
          const outcome = await this.finishSucceeded(started.context, candidate.candidateDocument, candidate.usage);
          if (outcome.skipped) return; // 执行期间被取消
          return;
        }
        // candidate 为 null 表示 cURL 运行时不可用（未注入连接服务/解密失败），继续走既有 Provider
      }

      const candidate = await this.model.generate({
        ...started.context,
        knowledgePromptBlock: started.context.knowledgePromptBlock,
        memoryPromptBlock: renderCharacterMemoryPromptBlock(started.context.memoryInjection),
        // M3c-7 T08 / P0-3：ContextPort 子图块优先，回落任务创建时快照；空串不插入标题
        subgraphPromptBlock: started.context.subgraphPromptBlock,
        // W17 T08：节点起草上下文（本章节点 / 前置剧情 / 归属角色）；普通章节任务为空串
        plotNodePromptBlock: renderPlotNodeDraftPromptBlock(started.context.inputSummary),
        // 06 域 T1.4（D-3=A）：Agent 模型参数透传；未配置的键不出现，Provider 回落既有默认
        ...(started.context.modelParams.temperature !== undefined
          ? { temperature: started.context.modelParams.temperature }
          : {}),
        ...(started.context.modelParams.maxTokens !== undefined
          ? { maxTokens: started.context.modelParams.maxTokens }
          : {}),
        ...(started.context.modelParams.systemPrompt !== undefined
          ? { systemPrompt: started.context.modelParams.systemPrompt }
          : {})
      });
      const outcome = await this.finishSucceeded(started.context, candidate.candidateDocument, candidate.usage);
      if (outcome.skipped) return; // 执行期间被取消
    } catch (err) {
      // 不可重试或最后一次尝试 → 标 failed；否则保持 running，由 BullMQ 退避重试
      const retryable =
        err instanceof AiModelError ||
        err instanceof PlotModelError ||
        err instanceof SelectionRewriteError
          ? err.retryable
          : false;
      const shouldMarkFailed = isFinalAttempt || !retryable;
      if (shouldMarkFailed) {
        await this.markFailed(taskId, err).catch(() => undefined);
      }
      if (!retryable && !(err instanceof UnrecoverableError)) {
        throw new UnrecoverableError(err instanceof Error ? err.message : 'Unrecoverable model error');
      }
      throw err;
    }
  }

  /** 事务1：锁任务，queued→running（重试进入时 running 直接放行），读基准章节 */
  private async startRunning(taskId: string, attemptsMade: number): Promise<{ skipped: boolean; context: ProcessContext }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task) return { skipped: true, context: null as never };

      // 终态（已取消/已成功/已失败）→ 检查点退出；仅 queued 或 running（重试）可进入
      if (task.status === 'cancelled' || task.status === 'succeeded' || task.status === 'failed') {
        return { skipped: true, context: null as never };
      }
      const wasQueued = task.status === 'queued';
      task.status = 'running';
      task.attempts = task.attempts + 1;
      if (wasQueued) {
        await appendEvent(manager, task, this.eventBus, 'running', { tool: task.tool, attempts: task.attempts });
      } else {
        await manager.save(task); // 重试进入：仅推进 attempts，不重复写 running 事件
      }

      // scope='character' 的任务无章节，直接构建角色上下文
      if (task.scope === 'character') {
        if (!task.work_id) throw new Error(`Character task ${task.id} missing work_id`);
        return {
          skipped: false,
          context: {
            kind: 'character',
            taskId: task.id,
            authorId: task.created_by,
            workId: task.work_id,
            tool: task.tool,
            inputSummary: task.input_summary
          }
        };
      }

      // scope='role_profile'（F11）任务无章节，通道已在任务创建时写入 task.channel
      if (task.scope === 'role_profile') {
        if (task.channel !== 'flowise' && task.channel !== 'coze') {
          throw new Error(`Role profile task ${task.id} missing valid channel`);
        }
        if (!task.work_id) throw new Error(`Role profile task ${task.id} missing work_id`);
        return {
          skipped: false,
          context: {
            kind: 'role_profile',
            taskId: task.id,
            authorId: task.created_by,
            workId: task.work_id,
            tool: task.tool,
            inputSummary: task.input_summary
          }
        };
      }

      // scope='workflow_run'（M4-T7）任务无章节，可无作品归属
      if (task.scope === 'workflow_run') {
        return {
          skipped: false,
          context: {
            kind: 'workflow_run',
            taskId: task.id,
            authorId: task.created_by,
            workId: task.work_id,
            tool: task.tool,
            inputSummary: task.input_summary
          }
        };
      }

      // scope='character_map'（M4-T8）任务无章节，仅基于已入库角色生成关系边
      if (task.scope === 'character_map') {
        if (!task.work_id) throw new Error(`Character map task ${task.id} missing work_id`);
        // 模型配置中心 P3：建图解析（fail-open；开关关闭返回 null，零行为变化）。
        // 解析结果写入 input_summary.model_resolution 快照，并在上下文透传 model。
        const mapModel = await this.resolveExecutionModel('character_map', { authorId: task.created_by, workId: task.work_id });
        if (mapModel) {
          task.input_summary = { ...(task.input_summary ?? {}), model_resolution: mapModel.resolution };
          await manager.save(task);
        }
        return {
          skipped: false,
          context: {
            kind: 'character_map',
            taskId: task.id,
            authorId: task.created_by,
            workId: task.work_id,
            tool: task.tool,
            inputSummary: task.input_summary,
            ...(mapModel ? { model: mapModel.model } : {})
          }
        };
      }

      // scope='editor'（M-Ed-2 选区 AI）：读权威正文重建上下文；选区原文不入库
      if (task.scope === 'editor') {
        return { skipped: false, context: await this.buildEditorContext(manager, task) };
      }

      // scope='plot' 的任务无章节，按推衍会话构建上下文
      if (task.scope === 'plot') {
        return { skipped: false, context: await this.buildPlotContext(manager, task) };
      }

      // scope='chapter' 的任务必有章节（DB 迁移已允许 plot 任务为空）
      if (!task.chapter_id) throw new Error(`Chapter task ${task.id} missing chapter_id`);
      if (!task.work_id) throw new Error(`Chapter task ${task.id} missing work_id`);
      const chapter = await manager.getRepository(ChapterEntity).findOneByOrFail({ id: task.chapter_id });
      // 06 域 T1.4（D-3=A）：读取任务绑定 Agent 的 model_config，只提取显式配置的三个参数
      const agent = task.agent_id
        ? await manager.getRepository(AgentEntity).findOneBy({ id: task.agent_id, author_id: task.created_by })
        : null;
      const modelParams = resolveAgentModelParams(agent?.model_config);

      // RA-2 T05：生成前解析角色记忆注入（fail-open：关闭/无事件/异常均为空注入，不阻断生成）。
      // 解析结果写入 input_summary.memory（同任务重试已写过则跳过，不重复），并记 progress 事件。
      const memoryInjection = await this.memoryService.resolveForGeneration(
        task.created_by,
        task.work_id,
        this.parseCharacterIds(task.input_summary)
      );
      const summary = { ...(task.input_summary ?? {}) };
      if (memoryInjection.characters.length > 0 && !summary.memory) {
        summary.memory = memoryInjection;
        task.input_summary = summary;
        await manager.save(task);
      }
      if (memoryInjection.characters.length > 0) {
        await appendEvent(manager, task, this.eventBus, 'progress', {
          kind: 'memory_injected',
          total_chars: memoryInjection.total_chars,
          characters: memoryInjection.characters.map((item) => item.name)
        });
      }
      const knowledge = await this.resolveKnowledgeInjection(task, manager);
      // 模型配置中心 P3：执行层模型解析（fail-open；开关关闭返回 null，零行为变化）。
      // 解析结果写入 input_summary.model_resolution 快照（§4.3），并在上下文透传 model。
      const resolvedModel = await this.resolveExecutionModel('chapter', {
        authorId: task.created_by,
        workId: task.work_id
      });
      const summaryWithModel = { ...(task.input_summary ?? {}) };
      if (resolvedModel) {
        summaryWithModel.model_resolution = resolvedModel.resolution;
        task.input_summary = summaryWithModel;
        await manager.save(task);
      }
      return {
        skipped: false,
        context: {
          kind: 'chapter',
          taskId: task.id,
          authorId: task.created_by,
          workId: task.work_id,
          chapterId: task.chapter_id,
          tool: task.tool,
          inputSummary: task.input_summary,
          baseVersion: task.base_version,
          baseDocument: chapter.document as ProseMirrorNode,
          knowledgeInjection: knowledge.injection,
          knowledgePromptBlock: knowledge.knowledgePromptBlock,
          subgraphPromptBlock: knowledge.subgraphPromptBlock,
          memoryInjection: memoryInjection,
          modelParams,
          ...(resolvedModel ? { model: resolvedModel.model } : {}),
          ...(resolvedModel ? { connectionType: resolvedModel.resolution.connection_type } : {})
        }
      };
    });
  }

  /** 按工具构建剧情任务上下文，避免自动建树误入推衍会话链路。 */
  private async buildPlotContext(manager: EntityManager, task: AiTaskEntity): Promise<PlotProcessContext> {
    if (!task.work_id) throw new Error(`Plot task ${task.id} missing work_id`);
    // 模型配置中心 P3：剧情解析（fail-open；开关关闭返回 null，零行为变化）。
    // 解析结果写入 input_summary.model_resolution 快照，并在 plot 上下文透传 model。
    const plotModel = await this.resolveExecutionModel('plot', { authorId: task.created_by, workId: task.work_id });
    if (plotModel) {
      task.input_summary = { ...(task.input_summary ?? {}), model_resolution: plotModel.resolution };
      await manager.save(task);
    }
    if (task.tool === 'plot_generate') return this.buildPlotGenerationContext(manager, task, plotModel?.model);
    if (task.tool !== 'plot_derivation') throw new Error(`Unsupported plot tool ${task.tool}`);

    const sessionId = typeof task.input_summary?.session_id === 'string' ? task.input_summary.session_id : null;
    const stepNo = Number(task.input_summary?.step_no);
    if (!sessionId) throw new Error(`Plot task ${task.id} missing session_id`);
    if (!Number.isInteger(stepNo) || stepNo < 1) throw new Error(`Plot task ${task.id} has invalid step_no`);

    const session = await manager
      .getRepository(DerivationSessionEntity)
      .findOneBy({ id: sessionId, work_id: task.work_id });
    if (!session) throw new Error(`Plot task ${task.id} session ${sessionId} not found`);

    const nodeRepository = manager.getRepository(PlotNodeEntity);
    const loadNodes = async (ids: string[]): Promise<PlotContextNode[]> => {
      if (ids.length === 0) return [];
      const nodes = await nodeRepository.find({ where: ids.map((id) => ({ id, tree_id: session.tree_id })) });
      const byId = new Map(nodes.map((node) => [node.id, node]));
      // 保持会话中记录的先后顺序，已删除的节点静默忽略
      return ids
        .map((id) => byId.get(id))
        .filter((node): node is PlotNodeEntity => Boolean(node))
        .map((node) => ({ id: node.id, title: node.title, summary: node.summary }));
    };

    const history = Array.isArray(task.input_summary?.history)
      ? (task.input_summary.history as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];

    return {
      kind: 'plot',
      operation: 'derivation',
      taskId: task.id,
      authorId: task.created_by,
      workId: task.work_id,
      tool: task.tool,
      inputSummary: task.input_summary,
      sessionId: session.id,
      stepNo,
      forkId: typeof task.input_summary?.fork_id === 'string' ? task.input_summary.fork_id : null,
      plot: {
        workId: task.work_id,
        sessionId: session.id,
        stepNo,
        place: session.place,
        background: session.background,
        timeNode: session.time_node,
        premiseNodes: await loadNodes(session.premise_node_ids),
        relatedNodes: await loadNodes(session.related_node_ids),
        characters: session.characters,
        characterRefs: await buildCharacterRefContext(manager, session),
        randomEnabled: session.random_enabled,
        randomCharacterEnabled: session.random_character_enabled,
        history,
        ...(plotModel ? { model: plotModel.model } : {})
      }
    };
  }

  private async buildPlotGenerationContext(
    manager: EntityManager,
    task: AiTaskEntity,
    modelOverride?: string
  ): Promise<PlotGenerationProcessContext> {
    if (!task.work_id) throw new Error(`Plot generation task ${task.id} missing work_id`);
    const draftId = typeof task.input_summary?.draft_id === 'string' ? task.input_summary.draft_id : null;
    if (!draftId) throw new Error(`Plot generation task ${task.id} missing draft_id`);
    const draft = await manager.getRepository(PlotGenerationDraftEntity).findOneBy({ id: draftId, work_id: task.work_id });
    if (!draft || draft.task_id !== task.id) throw new Error(`Plot generation task ${task.id} draft not found`);

    return {
      kind: 'plot',
      operation: 'generation',
      taskId: task.id,
      authorId: task.created_by,
      workId: task.work_id,
      tool: task.tool,
      inputSummary: task.input_summary,
      draftId: draft.id,
      plot: {
        workId: task.work_id,
        draftId: draft.id,
        source: draft.source as PlotTreeContext['source'],
        inputText: draft.input_text,
        ...(modelOverride ? { model: modelOverride } : {})
      }
    };
  }

  private async finishPlotGenerationSucceeded(
    context: PlotGenerationProcessContext,
    payload: PlotTreeDraftPayload
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      const result = await this.plotHandler.writeGeneration(manager, {
        taskId: task.id,
        draftId: context.draftId,
        workId: context.workId,
        payload
      });
      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        draft_id: result.draft_id
      });
      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        draft_id: result.draft_id
      }, context.workId);
      return { skipped: false };
    });
  }

  /** 事务2（分叉）：锁任务，写分叉结果快照 + succeeded + 事件 + 审计（原子） */
  private async finishPlotForkSucceeded(
    context: PlotDerivationProcessContext,
    candidate: PlotStepCandidate
  ): Promise<{ skipped: boolean }> {
    const forkId = context.forkId;
    if (!forkId) return { skipped: true };
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      const result = await this.plotHandler.writeForkResult(manager, {
        taskId: task.id,
        sessionId: context.sessionId,
        workId: context.workId,
        forkId,
        candidate
      });

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        session_id: context.sessionId,
        fork_id: result.fork_id
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        session_id: context.sessionId,
        fork_id: result.fork_id
      }, context.workId);

      return { skipped: false };
    });
  }

  /** 事务2（剧情）：锁任务，写入推衍步骤 + succeeded + 事件 + 审计（原子） */
  private async finishPlotSucceeded(
    context: PlotDerivationProcessContext,
    candidate: PlotStepCandidate
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      const result = await this.plotHandler.writeStep(manager, {
        taskId: task.id,
        sessionId: context.sessionId,
        workId: context.workId,
        stepNo: context.stepNo,
        candidate
      });

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        session_id: context.sessionId,
        step_no: result.step_no,
        step_id: result.step_id
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        session_id: context.sessionId,
        step_no: result.step_no,
        step_id: result.step_id
      }, context.workId);

      return { skipped: false };
    });
  }

  /** 事务2：锁任务，创建修订集 + succeeded + 事件 + 审计（原子；执行期间被取消则跳过） */
  private async finishSucceeded(
    context: ChapterProcessContext,
    candidateDocument: ProseMirrorNode,
    usage?: { prompt_tokens?: number; completion_tokens?: number }
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true }; // 被取消/状态异常 → 不落地结果

      const result = await this.mapper.toAiRevisionSet(manager, {
        authorId: context.authorId,
        workId: context.workId,
        chapterId: context.chapterId,
        baseVersion: context.baseVersion,
        candidateDocument
      });

      task.status = 'succeeded';
      task.result_revision_set_id = result.revision_set_id;
      // 06 域批次 5（T5.1）：usage 落账到任务行（无 usage 保持 0 / ''）
      if (usage) {
        task.prompt_tokens = usage.prompt_tokens ?? task.prompt_tokens;
        task.completion_tokens = usage.completion_tokens ?? task.completion_tokens;
      }
      const modelFromSummary = task.input_summary?.model;
      if (typeof modelFromSummary === 'string' && modelFromSummary) {
        task.model = modelFromSummary;
      }
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        revision_set_id: result.revision_set_id,
        stale: result.stale,
        base_version: context.baseVersion,
        // 06 域批次 5（T5.1）：succeeded 事件 payload 同时落账（出口判据 G-5 任务行与事件均含 usage）
        ...(usage ? { usage } : {}),
        // D12：事件 meta 记录知识注入实际带入与被丢弃条目
        knowledge_injection: {
          included_entry_ids: context.knowledgeInjection.refs.map((ref) => ref.entry_id),
          dropped_entry_ids: context.knowledgeInjection.dropped_entry_ids,
          total_chars: context.knowledgeInjection.total_chars
        },
        // RA-2 T05：事件 meta 记录角色记忆注入实际带入与被丢弃事件
        memory_injection: {
          included_event_ids: context.memoryInjection.characters.flatMap((character) =>
            character.events.map((event) => event.event_id)
          ),
          dropped_event_ids: context.memoryInjection.dropped_event_ids,
          total_chars: context.memoryInjection.total_chars
        }
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        chapter_id: context.chapterId,
        tool: context.tool,
        revision_set_id: result.revision_set_id,
        stale: result.stale
      }, context.workId);

      return { skipped: false };
    });
  }

  /** 事务2（角色）：锁任务，succeeded + SSE 事件 + 审计（原子） */
  private async finishCharacterSucceeded(
    context: CharacterProcessContext,
    summary: Record<string, unknown>
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        ...summary
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        scope: 'character',
        ...summary
      }, context.workId);

      return { skipped: false };
    });
  }

  /** 事务2（AI 建图）：锁任务，succeeded + SSE 事件 + 审计（原子；写库已由 handler 在事务内完成） */
  private async finishCharacterMapSucceeded(
    context: CharacterMapProcessContext,
    summary: Record<string, unknown>
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        ...summary
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        scope: 'character_map',
        ...summary
      }, context.workId);

      return { skipped: false };
    });
  }

  /** F11 角色资料任务成功：锁任务 → succeeded + 审计（写回已由 handler 在事务内完成） */
  private async finishRoleProfileSucceeded(
    context: RoleProfileProcessContext,
    summary: Record<string, unknown>
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        ...summary
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        scope: 'role_profile',
        ...summary
      }, context.workId);

      return { skipped: false };
    });
  }

  /** M4-T7 工作流运行成功：写 succeeded 事件 + 审计（不生成修订集，输出在 summary.data） */
  private async finishWorkflowRunSucceeded(
    context: WorkflowRunProcessContext,
    summary: Record<string, unknown>
  ): Promise<{ skipped: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId: context.taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task || task.status !== 'running') return { skipped: true };

      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        ...summary
      });

      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        scope: 'workflow_run',
        ...summary
      }, context.workId ?? undefined);

      return { skipped: false };
    });
  }

  // ─────────────────────── M-Ed-2 选区 AI（scope='editor'，T19 + T22） ───────────────────────
  // 候选只写 ai_task_events.payload（不进 revision_sets、不进正文）；接受时才惰性物化。

  /**
   * W28 P1 写作批次：读取作者级选区生效值（提示词预算 + 请求额度）。
   * 未注入 FeatureSettingsService（单测）或读取失败（DB 异常）→ 注册表默认，不阻断任务。
   */
  private async resolveSelectionSettings(
    authorId: string
  ): Promise<{ budget: SelectionPromptBudget; limits: SelectionLimits }> {
    const fallback = { budget: DEFAULT_SELECTION_PROMPT_BUDGET, limits: DEFAULT_SELECTION_LIMITS };
    if (!this.featureSettings) return fallback;
    try {
      const [continueBefore, promptBudget, maxChars, maxCandidates] = await Promise.all([
        this.featureSettings.getEffectiveValue(authorId, 'writing.continue_before_limit'),
        this.featureSettings.getEffectiveValue(authorId, 'writing.prompt_budget_chars'),
        this.featureSettings.getEffectiveValue(authorId, 'writing.selection_max_chars'),
        this.featureSettings.getEffectiveValue(authorId, 'writing.selection_max_candidates')
      ]);
      const budgetValues: Partial<Record<SelectionPromptBudgetKey, FeatureSettingValue>> = {};
      if (continueBefore !== undefined) budgetValues['writing.continue_before_limit'] = continueBefore;
      if (promptBudget !== undefined) budgetValues['writing.prompt_budget_chars'] = promptBudget;
      const limitValues: Partial<Record<SelectionLimitKey, FeatureSettingValue>> = {};
      if (maxChars !== undefined) limitValues['writing.selection_max_chars'] = maxChars;
      if (maxCandidates !== undefined) limitValues['writing.selection_max_candidates'] = maxCandidates;
      return {
        budget: resolveSelectionPromptBudget(budgetValues),
        limits: resolveSelectionLimits(limitValues)
      };
    } catch (error) {
      this.logger.warn(`读取选区功能设置失败，回落默认值：${String((error as Error)?.message ?? error)}`);
      return fallback;
    }
  }

  /**
   * 构建选区上下文：按 chapter_id 读权威正文，用 from/to 从 document 取选区文本。
   * input_summary 只存参数摘要（不存选区原文）；与 input_summary.length 不一致时以服务端为准。
   */
  private async buildEditorContext(manager: EntityManager, task: AiTaskEntity): Promise<EditorProcessContext> {
    if (!task.chapter_id) throw new Error(`Editor task ${task.id} missing chapter_id`);
    if (!task.work_id) throw new Error(`Editor task ${task.id} missing work_id`);
    // 模型配置中心 P3：选区解析（fail-open；开关关闭返回 null，零行为变化）。
    // 解析结果写入 input_summary.model_resolution 快照，并在上下文透传 model。
    const editorModel = await this.resolveExecutionModel('editor', { authorId: task.created_by, workId: task.work_id });
    if (editorModel) {
      task.input_summary = { ...(task.input_summary ?? {}), model_resolution: editorModel.resolution };
      await manager.save(task);
    }
    const chapter = await manager.getRepository(ChapterEntity).findOneByOrFail({ id: task.chapter_id });

    const summary = task.input_summary;
    const mode = (summary.mode as EditorProcessContext['mode']) ?? 'polish';
    const from = Number(summary.from ?? 0);
    const to = Number(summary.to ?? 0);
    const tone = (summary.tone as EditorProcessContext['tone']) ?? 'webnovel';
    const ratioRaw = Number(summary.ratio);
    // W28 P1：续写前文上限、提示词预算、选区上限、候选上限按作者生效值收敛
    const { budget, limits } = await this.resolveSelectionSettings(task.created_by);
    // 候选数按作者上限收敛（不报错）；Provider 实际能产多少由 Provider 决定，按可用多少返多少
    const candidates = clampSelectionCandidates(Math.round(Number(summary.candidates ?? 1)) || 1, limits);
    const ratio = Number.isFinite(ratioRaw) ? ratioRaw : null;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
      throw new SelectionRewriteError('选区范围非法', false, 'INVALID_RANGE');
    }
    if (mode !== 'continue') {
      const declaredLength = Number(summary.length ?? 0);
      if (to - from < 1 && (Number.isFinite(declaredLength) ? declaredLength : 1) < 1) {
        throw new SelectionRewriteError('润色/扩写/缩写/改写必须有非空选区', false, 'MODE_SELECTION_MISMATCH');
      }
    }

    // 从权威正文取选区原文与上下文窗口（选区文本不入库，一律以 document 为准）
    const { selectionText, selectionLength, windowBefore, windowAfter } = readSelectionFromDocument(
      chapter.document as ProseMirrorNode,
      from,
      to
    );
    const chapterTitle = chapter.title;
    // W28 P1：续写前文上限与提示词预算按作者生效值裁剪（缺省 = 注册表默认，行为不变）
    const window = trimToBudget(
      buildSelectionWindow({ mode, windowBefore, windowAfter, selectionText, chapterTitle }, budget),
      selectionText,
      budget.promptBudgetChars
    );
    // 一致性校验：选区长度以服务端 document 为准（input_summary.length 仅供诊断，不一致时记日志）
    const declaredLength = Number(summary.length);
    if (Number.isFinite(declaredLength) && declaredLength > 0 && declaredLength !== selectionLength) {
      this.logger.warn(
        `选区长度与服务端不一致，以服务端为准（task=${task.id} declared=${declaredLength} server=${selectionLength}）`
      );
    }

    return {
      kind: 'editor',
      taskId: task.id,
      authorId: task.created_by,
      workId: task.work_id,
      tool: task.tool,
      inputSummary: task.input_summary,
      chapterId: task.chapter_id,
      baseVersion: task.base_version,
      windowBefore: window.windowBefore,
      windowAfter: window.windowAfter,
      chapterTitle,
      selectionText,
      selectionLength,
      from,
      to,
      mode,
      tone,
      ratio,
      candidates,
      ...(editorModel ? { model: editorModel.model } : {})
    };
  }

  /** 选区 AI 执行：running{context} → generate/progress → 逐条 candidate → succeeded（原子写事件） */
  private async handleEditorTask(context: EditorProcessContext): Promise<void> {
    const startedAt = Date.now();
    await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, context.taskId);
      if (!task || task.status !== 'running') return;
      await appendEvent(manager, task, this.eventBus, 'running', { tool: context.tool, stage: 'context' });
    });

    const input: SelectionRewriteInput = {
      mode: context.mode,
      tone: context.tone,
      ratio: context.ratio,
      selectionText: context.selectionText,
      selectionLength: context.selectionLength,
      windowBefore: context.windowBefore,
      windowAfter: context.windowAfter,
      chapterTitle: context.chapterTitle,
      candidates: context.candidates,
      from: context.from,
      to: context.to,
      ...(context.model ? { model: context.model } : {})
    };

    await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, context.taskId);
      if (!task || task.status !== 'running') return;
      await appendEvent(manager, task, this.eventBus, 'running', { tool: context.tool, stage: 'generate' });
    });

    // 模型配置中心 P3b：选区链路 cURL 运行时适配。
    // 解析到 cURL 条目时逐请求构造 CurlOpenAiChatClient 作为 chat 端口，包成
    // RealSelectionRewriteProvider 执行；失败 fail-open 回落既有 this.selectionRewrite。
    let rewriteProvider = this.selectionRewrite;
    if (this.isCurlResolution(context.inputSummary)) {
      const curlClient = await this.createCurlClient(context.authorId, context.inputSummary, 'editor');
      if (curlClient) rewriteProvider = new RealSelectionRewriteProvider(curlClient);
      // curlClient 为 null 表示 cURL 运行时不可用（未注入连接服务/解密失败），继续走既有 Provider
    }

    const candidates = await rewriteProvider.generate(input);
    const count = await this.writeEditorCandidates(context, candidates);
    await this.finishEditorSucceeded(context, count, Date.now() - startedAt);
  }

  /** 事务：锁任务，succeeded + 审计（选区任务无修订集，result_revision_set_id 保持为空） */
  private async finishEditorSucceeded(
    context: EditorProcessContext,
    candidatesCount: number,
    latencyMs: number
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const task = await this.lockTask(manager, context.taskId);
      if (!task || task.status !== 'running') return;
      task.status = 'succeeded';
      await appendEvent(manager, task, this.eventBus, 'succeeded', {
        tool: context.tool,
        candidates_count: candidatesCount,
        latency_ms: Math.max(0, Math.round(latencyMs))
      });
      await this.auditService.record(context.authorId, 'ai_task_succeeded', 'ai_task', task.id, {
        tool: context.tool,
        scope: 'editor',
        candidates_count: candidatesCount,
        latency_ms: Math.max(0, Math.round(latencyMs))
      }, context.workId);
    });
  }

  /**
   * 逐条写候选事件（每条一个事务，独立 event_seq 单调递增）。
   * candidate_id 由 sha256(taskId|index) 派生：同任务同 index 重试复用同一 id，
   * 局部唯一索引冲突（23505）静默跳过 —— 去重幂等，不抛错。
   */
  private async writeEditorCandidates(
    context: EditorProcessContext,
    candidates: Array<{ index: number; kind: 'insert' | 'replace'; text: string; finish_reason: string; tokens?: number }>
  ): Promise<number> {
    let written = 0;
    for (const candidate of candidates) {
      const candidateId = deriveCandidateId(context.taskId, candidate.index);
      const payload: Record<string, unknown> = {
        candidate: {
          candidate_id: candidateId,
          index: candidate.index,
          kind: candidate.kind,
          text: candidate.text,
          from: context.from,
          to: context.to,
          finish_reason: candidate.finish_reason
        }
      };
      try {
        await this.dataSource.transaction(async (manager) => {
          const task = await this.lockTask(manager, context.taskId);
          if (!task || task.status !== 'running') return;
          await appendEvent(manager, task, this.eventBus, 'candidate', payload, candidateId);
          written += 1;
        });
      } catch (err) {
        if (err instanceof AppendEventDuplicateError) continue; // 去重命中：已有同 index 候选
        throw err;
      }
    }
    return written;
  }

  private async lockTask(manager: EntityManager, taskId: string): Promise<AiTaskEntity | null> {
    return manager.getRepository(AiTaskEntity).createQueryBuilder('task')
      .where('task.id = :taskId', { taskId })
      .setLock('pessimistic_write')
      .getOne();
  }

  /** 标记任务失败：锁任务，仅 running/queued 可转 failed（终态跳过，幂等） */
  private async markFailed(taskId: string, err: unknown): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    const isModel = err instanceof AiModelError || err instanceof PlotModelError;
    const isCollab = err instanceof CollabUpstreamError;
    const retryable = isModel || isCollab
      ? (err as { retryable: boolean }).retryable
      : true;
    const code = isModel || isCollab
      ? (err as { code: string }).code
      : 'UNKNOWN';
    const pendingCharacter: {
      context: CharacterTaskContext | null;
      error: Record<string, unknown> | null;
    } = { context: null, error: null };

    await this.dataSource.transaction(async (manager) => {
      const task = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.id = :taskId', { taskId })
        .setLock('pessimistic_write')
        .getOne();
      if (!task) return;
      if (task.status === 'cancelled' || task.status === 'succeeded' || task.status === 'failed') return;

      task.status = 'failed';
      task.error = { message, code, retryable };
      if (task.scope === 'plot' && task.tool === 'plot_generate') {
        if (!task.work_id) throw new Error(`Plot generation task ${task.id} missing work_id`);
        await this.plotHandler.failGeneration(manager, {
          taskId: task.id,
          workId: task.work_id,
          error: task.error
        });
      }
      // W17 分叉：单条失败回落 draft，其他分叉与主线不受影响
      if (task.scope === 'plot' && task.tool === 'plot_derivation') {
        const forkId = typeof task.input_summary?.fork_id === 'string' ? task.input_summary.fork_id : null;
        if (forkId) {
          await this.plotHandler.failFork(manager, {
            taskId: task.id,
            forkId,
            error: task.error ?? { message, code, retryable }
          });
        }
      }
      if (task.scope === 'character') {
        if (!task.work_id) throw new Error(`Character task ${task.id} missing work_id`);
        pendingCharacter.context = {
          taskId: task.id,
          authorId: task.created_by,
          workId: task.work_id,
          tool: task.tool,
          inputSummary: task.input_summary
        };
        pendingCharacter.error = task.error;
      }
      await appendEvent(manager, task, this.eventBus, 'failed', { message, code, retryable });

      await this.auditService.record(task.created_by, 'ai_task_failed', 'ai_task', task.id, {
        chapter_id: task.chapter_id,
        tool: task.tool,
        message,
        code,
        retryable
      }, task.work_id ?? undefined);
    });

    if (pendingCharacter.context && this.characterHandler) {
      await this.characterHandler
        .failDraft(pendingCharacter.context, pendingCharacter.error ?? { message, code, retryable })
        .catch(() => undefined);
    }
  }

  /** Worker 'failed' 兜底：最终失败但 DB 仍非终态 → 标 failed（process 内已处理则幂等跳过） */
  private async onJobFailed(job: Job<{ taskId: string }> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) return; // 还会重试，不标
    await this.markFailed(job.data.taskId, err).catch((e) => this.logger.error(`markFailed fallback error: ${(e as Error).message}`));
  }

  private redisUrl(): string {
    return env.REDIS_URL;
  }
}
