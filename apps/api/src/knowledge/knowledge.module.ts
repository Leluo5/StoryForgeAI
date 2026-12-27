import { Module, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type Redis from 'ioredis';
import { env } from '../config/env';
import type { SubgraphRequest } from '@storyforge/contracts';

// 实体（知识库全部实体，T27 装配）
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeTagSuggestionEntity } from '../database/knowledge-tag-suggestion.entity';
import { KnowledgeMergeSuggestionEntity } from '../database/knowledge-merge-suggestion.entity';
import { KnowledgeMergeSnapshotEntity } from '../database/knowledge-merge-snapshot.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import { KnowledgeEntryEmbeddingEntity } from '../database/knowledge-entry-embedding.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { KnowledgeJobEventEntity } from '../database/knowledge-job-event.entity';

// 鉴权（SessionGuard / CsrfGuard）
import { AuthModule } from '../auth/auth.module';
// 接口契约 §5.7.2 库务 Job：执行 Agent 解析复用 M3b AgentService（默认 Agent 兜底）
import { AgentModule } from '../agent/agent.module';
// M-Ed-6 T04：正文引用写入复用 M2 的审计服务（写 knowledge_citation_* 审计）
import { RevisionModule } from '../revision/revision.module';
import { FeatureSettingsModule } from '../feature-settings/feature-settings.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';

// ── 新知识库模块（T21-T26） ──
// Controller
import { KnowledgeEntriesController } from './entries.controller';
import { KnowledgeTagsController } from './tags.controller';
import { KnowledgeTagSuggestionsController } from './tag-suggestions.controller';
import { KnowledgeMergeSuggestionsController } from './merge-suggestions.controller';
import { KnowledgeMaintenanceController } from './maintenance.controller';
import { KnowledgeLinksController } from './links.controller';
import { KnowledgeWorkRefsController } from './work-refs.controller';
import { KnowledgeCitationsController } from './citations.controller';
import { KnowledgeInjectionController } from './knowledge-injection.controller';
// 知识上下文 ContextPort（接口契约 §5.7.1，步 1 最小闭环）
import { KnowledgeContextController } from './knowledge-context.controller';
import { KNOWLEDGE_SUBGRAPH_PORT, KnowledgeContextService, type KnowledgeSubgraphPort } from './knowledge-context.service';
import { KnowledgeRecallService } from './knowledge-recall.service';
import {
  KNOWLEDGE_CONTEXT_RATE_LIMITER,
  createKnowledgeContextRateLimiterClient
} from './knowledge-context-rate-limit';
import { SubgraphService } from '../character/subgraph/subgraph.service';
import { KnowledgeUploadsController } from './uploads.controller';
import { KnowledgeJobsController } from './jobs.controller';
import { KnowledgeJobsSseController } from './jobs-sse.controller';
// D-6 作者级信任自动标设置（GET/PUT /knowledge/settings）
import { KnowledgeSettingsController } from './knowledge-settings.controller';
import { KnowledgeSettingsService } from './knowledge-settings.service';
import { KnowledgePortabilityController } from './portability.controller';
import { KnowledgeBackupController } from './backup.controller';
import { KnowledgeToolsController } from './knowledge-tools.controller';
// RA-4 T05：小说快照角色提升（流程 A）
import { NovelCharacterController } from './novel-character.controller';
import { NovelCharacterPromoteService } from './novel-character-promote.service';
// 旧端点兼容别名（T27）
import { KnowledgeLegacyAliasController } from './legacy-alias.controller';
// Service
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeTagsService } from './tags.service';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import { KnowledgeMergeSuggestionsService } from './merge-suggestions.service';
import { KnowledgeMergeActionsService } from './merge-actions.service';
import { KnowledgeStructuredMigrationService } from './structured-migration.service';
import { KnowledgeLinksService } from './links.service';
import { KnowledgeRefsService } from './refs.service';
import { KnowledgeCitationsService } from './citations.service';
import { KnowledgeReferencesService } from './references.service';
import { KnowledgeInjectionService } from './knowledge-injection.service';
import { KnowledgeTrashService } from './trash.service';
import { KnowledgeSearchService } from './search.service';
import { KnowledgeIngestService } from './knowledge-ingest.service';
import { KnowledgeJobService } from './jobs.processor';
import { KnowledgeAgentJobService } from './knowledge-agent-jobs.service';
import { KnowledgeAgentJobExecutor } from './knowledge-agent-job.executor';
import { KnowledgeAgentJobConsumeService } from './knowledge-agent-job.consume.service';
import { KnowledgeJobSseService, KnowledgeJobEventBus } from './jobs.sse';
import { KnowledgePortabilityService } from './knowledge-portability.service';
import { KnowledgeBackupService } from './knowledge-backup.service';
import { KnowledgeToolsService } from './knowledge-tools.service';
import { KnowledgeStructureHandler } from './knowledge-structure.handler';
import { KnowledgeJobWorker } from './knowledge-job.worker';
// Provider 依赖（结构 / 嵌入 / LLM，当前均为 Mock）
import {
  KNOWLEDGE_STRUCTURE_PROVIDER,
  MockKnowledgeStructureProvider
} from './structure.provider';
import { LlmKnowledgeStructureProvider } from './structure.llm';
import { KNOWLEDGE_EMBEDDING_PROVIDER, type KnowledgeEmbeddingProvider } from './embedding.provider';
import { MockEmbeddingProvider } from './embedding.mock';
import { KNOWLEDGE_LLM_PROVIDER, MockKnowledgeLlmProvider, type KnowledgeLlmProvider } from './knowledge-llm.provider';
import { RealKnowledgeLlmProvider } from './knowledge-llm.real';
import { RealEmbeddingProvider } from './knowledge-embedding.real';
import { KnowledgeOpenAiClient, KnowledgeModelError } from './knowledge-openai.client';
import { KnowledgeCozeClient } from './knowledge-coze.client';
import { KNOWLEDGE_TYPE_DETECTION, type KnowledgeTypeDetectionPort } from './knowledge-type-detection.port';
import { RealKnowledgeTypeDetection } from './knowledge-type-detection.real';
// ── M3c-5 T06 标签建议 provider（词典 / 提示词 / 解析 / LLM） ──
import {
  KNOWLEDGE_TAG_SUGGESTION_PROVIDER,
  buildTagSuggestionProvider
} from './tag-suggestion/tag-suggestion.port';
// 队列
import { createKnowledgeJobsQueue } from './jobs.queue';

// ── 旧一代 service（legacy-alias 复用，T27 兼容别名） ──
import { KnowledgeService } from './knowledge.service';
import { KnowledgeOutlineService } from './knowledge-outline.service';
import { KnowledgeMarkdownService } from './knowledge-markdown.service';
// P3 收敛子项：逐请求模型解析（ModelExecutionResolver）+ cURL 模板解密（ModelConnectionService）
import { ModelModule } from '../model/model.module';

/**
 * 知识库作业队列 token（KnowledgeJobService 构造的 queue 为裸接口类型，
 * 无 @Inject 注解，DI 无法按类型解析接口，故用本地 token + useFactory 提供实例）。
 */
const KNOWLEDGE_JOBS_QUEUE = Symbol('KNOWLEDGE_JOBS_QUEUE');

/**
 * 知识库管理模块（T27 · F4 编码实现 L3 收官）。
 *
 * 装配范围：
 * - 新知识库控制器（T21-T26）共 9 个 + 旧端点兼容别名（legacy-alias）。
 * - 新 service / worker / handler / eventBus 及其 provider 依赖（structure/embedding/llm Mock）。
 * - 旧一代 service（knowledge/outline/markdown）供 legacy-alias 复用（不改业务逻辑）。
 *
 * 路由冲突处理（用户已决策）：旧 knowledge.controller.ts 不再挂载；
 * 其 POST/GET /knowledge/entries 由新 entries.controller 取代；
 * 其余 7 条非冲突旧端点由 legacy-alias 保留（挂 @deprecated + X-Knowledge-Deprecated 头）。
 *
 * 导出 KnowledgeService 供其他模块复用（如 AI 助手挂载知识库上下文）；
 * 导出 KnowledgeContextService 供 AiTaskModule 在章节生成路径进程内自调（P0-3）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      KnowledgeEntryEntity,
      KnowledgeWorkRefEntity,
      KnowledgeTagEntity,
      KnowledgeTagSuggestionEntity,
      KnowledgeMergeSuggestionEntity,
      KnowledgeMergeSnapshotEntity,
      KnowledgeEntryTagEntity,
      KnowledgeEntryLinkEntity,
      KnowledgeEntryEmbeddingEntity,
      KnowledgeJobEntity,
      KnowledgeJobEventEntity
    ]),
    AuthModule,
    // 接口契约 §5.7.2：库务 Job 执行 Agent 解析（工具绑定 → 系统内置兜底）
    AgentModule,
    // M-Ed-6 T04：AuditService（knowledge_citation_created / knowledge_citation_rebound）
    RevisionModule,
    // W28 P1：单文件上传上限读作者生效值
    FeatureSettingsModule,
    // 运行态开关：KNOWLEDGE_PREVIEW（批次 2 只读开关）
    RuntimeFlagsModule,
    // P3 收敛子项：逐请求模型解析（ModelExecutionResolver / ModelConnectionService 按需注入）
    ModelModule
  ],
  controllers: [
    // 新知识库控制器（T21-T26）
    KnowledgeEntriesController,
    KnowledgeTagsController,
    KnowledgeTagSuggestionsController,
    KnowledgeMergeSuggestionsController,
    KnowledgeMaintenanceController,
    KnowledgeLinksController,
    KnowledgeWorkRefsController,
    // M-Ed-6 T04：正文知识引用写入（创建 / 重挂）
    KnowledgeCitationsController,
    KnowledgeInjectionController,
    // 知识上下文 ContextPort（§5.7.1）：HTTP 对前端可选，写作主路径由 AiTaskProcessor 进程内调用同一 service
    KnowledgeContextController,
    KnowledgeUploadsController,
    KnowledgeJobsController,
    KnowledgeJobsSseController,
    // D-6：作者级信任自动标设置（只读写本人）
    KnowledgeSettingsController,
    KnowledgePortabilityController,
    KnowledgeBackupController,
    KnowledgeToolsController,
    // RA-4 T05：小说快照角色提升（流程 A）
    NovelCharacterController,
    // 旧端点兼容别名（T27）
    KnowledgeLegacyAliasController
  ],
  providers: [
    // ── 新 service ──
    KnowledgeEntriesService,
    KnowledgeTagsService,
    KnowledgeTagSuggestionService,
    KnowledgeMergeSuggestionsService,
    KnowledgeMergeActionsService,
    KnowledgeStructuredMigrationService,
    KnowledgeLinksService,
    KnowledgeRefsService,
    KnowledgeCitationsService,
    KnowledgeReferencesService,
    KnowledgeInjectionService,
    // 知识上下文 ContextPort（§5.7.1）。构造参数含「选项对象」与可选限流客户端，
    // 不适合按类型反射注入，改用 useFactory 显式装配（单测直接 new 不受影响）。
    {
      provide: KnowledgeContextService,
      useFactory: (
        dataSource: DataSource,
        subgraph: KnowledgeSubgraphPort,
        rateLimiter: Redis,
        recall: KnowledgeRecallService,
        runtimeFlags: RuntimeFlagsService
      ) => new KnowledgeContextService(dataSource, subgraph, {}, rateLimiter, recall, runtimeFlags),
      inject: [
        DataSource,
        KNOWLEDGE_SUBGRAPH_PORT,
        KNOWLEDGE_CONTEXT_RATE_LIMITER,
        KnowledgeRecallService,
        RuntimeFlagsService
      ]
    },
    // 检索分层软召回 A–E（卷 F §3.2）：ContextPort 单条 SQL 五档取数
    KnowledgeRecallService,
    // P0-3：ContextPort 作者级固定窗口限流（Redis；不可达时降级放行）
    {
      provide: KNOWLEDGE_CONTEXT_RATE_LIMITER,
      useFactory: (): Redis => createKnowledgeContextRateLimiterClient(env.REDIS_URL)
    },
    KnowledgeTrashService,
    KnowledgeSearchService,
    KnowledgeIngestService,
    KnowledgeJobSseService,
    KnowledgePortabilityService,
    KnowledgeBackupService,
    KnowledgeToolsService,
    // RA-4 T05：快照提升（流程 A，预览 + 确认落库 + 回写链接）
    NovelCharacterPromoteService,
    KnowledgeStructureHandler,
    KnowledgeJobWorker,
    KnowledgeJobEventBus,
    // 接口契约 §5.7.2 库务 Job 创建（步 2）：校验 + Agent 解析 + 落 queued
    KnowledgeAgentJobService,
    // 接口契约 §5.7.2/§5.7.4 库务 Job 执行（步 4）：kb.* 分派、result 产出、有界重试
    KnowledgeAgentJobExecutor,
    // 接口契约 §5.7.5 库务 Job 消费（步 4）：apply 写 L0 / dismiss
    KnowledgeAgentJobConsumeService,
    // D-6 作者级信任自动标设置（site_config.trust_auto_tag 列级读写 + 审计）
    KnowledgeSettingsService,
    // KnowledgeJobService 的 queue 为裸接口类型（无 @Inject），DI 无法按类型解析接口，
    // 故用 useFactory 显式注入 DataSource + 队列 token + eventBus 实例。
    {
      provide: KnowledgeJobService,
      useFactory: (ds: DataSource, queue: ReturnType<typeof createKnowledgeJobsQueue>, bus?: KnowledgeJobEventBus) =>
        new KnowledgeJobService(ds, queue, bus),
      inject: [DataSource, KNOWLEDGE_JOBS_QUEUE, KnowledgeJobEventBus]
    },
    // ── 队列（BullMQ 连接） ──
    {
      provide: KNOWLEDGE_JOBS_QUEUE,
      useFactory: () => createKnowledgeJobsQueue({ url: env.REDIS_URL, maxRetriesPerRequest: null })
    },
    // ── 知识上下文 · 子图端口（§5.7.1）：运行时按 ModuleRef 解析 SubgraphService，
    // 避免 KnowledgeModule ⇄ CharacterModule 静态模块环；解析不到时按 subgraph_error fail-open。
    {
      provide: KNOWLEDGE_SUBGRAPH_PORT,
      useFactory: (moduleRef: ModuleRef) => ({
        build: (authorId: string, workId: string, request: SubgraphRequest) =>
          moduleRef.get(SubgraphService, { strict: false }).build(authorId, workId, request)
      }),
      inject: [ModuleRef]
    },
    // ── provider 依赖（结构 / 嵌入 / LLM）：凭据存在→真实，缺失→Mock（M3b 关联 D19） ──
    // 凭据来源为全局 env（COZE_* / KNOWLEDGE_OPENAI_*）；作者级 site-config 动态读取
    // 需贯穿 ownerId 到 Provider 的链路改造，超出本次最小闭环，故采用全局 env + 回退 Mock。
    { provide: KNOWLEDGE_STRUCTURE_PROVIDER, useFactory: (llm: KnowledgeLlmProvider) => {
        if (llm instanceof MockKnowledgeLlmProvider) return new MockKnowledgeStructureProvider();
        return new LlmKnowledgeStructureProvider(llm);
      }, inject: [KNOWLEDGE_LLM_PROVIDER] },
    { provide: KNOWLEDGE_EMBEDDING_PROVIDER, useFactory: () => buildEmbeddingProvider(resolveEmbeddingFromEnv()) },
    { provide: KNOWLEDGE_LLM_PROVIDER, useFactory: () => buildLlmProvider(resolveLlmFromEnv()) },
    // ── R06 类型判定端口：复用 LLM 底层（Coze/OpenAI 回退链），输出 {type, confidence, reason} ──
    // 底层 chat({system,user}) 约定与 knowledge-llm.real.ts 一致；无凭据时 chat 缺省 → 空结果走规则兜底。
    { provide: KNOWLEDGE_TYPE_DETECTION, useFactory: () => buildTypeDetectionProvider(resolveLlmFromEnv()) },
    // ── M3c-5 T06 标签建议端口：复用 LLM 底层（Coze/OpenAI 回退链），
    // 无凭据时 chat 缺省 → 仅规则层（llm_dropped=true），LLM 层超时 8 秒 fail-open。
    { provide: KNOWLEDGE_TAG_SUGGESTION_PROVIDER, useFactory: () => buildTagSuggestionProvider(resolveLlmFromEnv()) },
    // ── 旧一代 service（legacy-alias 复用） ──
    KnowledgeService,
    KnowledgeOutlineService,
    KnowledgeMarkdownService
  ],
  exports: [KnowledgeService, KnowledgeContextService]
})
export class KnowledgeModule {}

// ───────────────────────────── M3b 关联 · D19 真实模型装配 ─────────────────────────────
//
// 凭据来源：全局 env（COZE_* / KNOWLEDGE_OPENAI_*）。
// 作者级 site-config 动态读取需贯穿 ownerId 到 Provider 的链路改造（StructureInput 无
// ownerId、KnowledgeLlmProvider 接口无 ownerId 参数），超出本次 M3b 关联最小闭环，
// 故采用全局 env + 凭据缺失回退 Mock（CI/本地不炸，生产配置后走真实模型）。
//
// 装配策略（用户已确认：厂商=回退链 / 范围=LLM+嵌入 / 凭据缺失回退 Mock）：
//   KNOWLEDGE_LLM_PROVIDER = 'coze'   → 强制 Coze（无凭据抛 NOT_CONFIGURED，构建即抛）
//   KNOWLEDGE_LLM_PROVIDER = 'openai' → 强制 OpenAI 兼容（无凭据抛 NOT_CONFIGURED）
//   KNOWLEDGE_LLM_PROVIDER = 'auto'   → 有凭据的底层都装配，内部 Coze→OpenAI 回退
//   均无可用凭据 → MockKnowledgeLlmProvider（确定性，CI/本地不炸）

const knowledgeModelLogger = new Logger('KnowledgeModel');

/**
 * LLM 装配输入：mode + 可选 Coze/OpenAI 凭据。
 * 模块层从 env 解析出本对象；测试直接注入本对象（隔离全局 env）。
 */
export interface LlmAssemblyInput {
  mode: 'coze' | 'openai' | 'auto';
  coze?: { baseUrl: string; pat: string; botId: string };
  openai?: { baseUrl: string; apiKey: string; model: string };
}

/**
 * 嵌入装配输入：可选 OpenAI 嵌入凭据。
 */
export interface EmbeddingAssemblyInput {
  openai?: {
    baseUrl: string;
    apiKey: string;
    model: string;
    embedModel?: string;
    embedDimensions?: number;
  };
}

/** 从全局 env 解析 LLM 装配输入（凭据缺失时省略该属性，兼容 exactOptionalPropertyTypes） */
function resolveLlmFromEnv(): LlmAssemblyInput {
  // 测试环境不装配真实 LLM：类型判定走规则兜底（空结果），
  // 避免 knowledge e2e 在 CI 中因调用外部 Coze/OpenAI 服务而阻塞（.env 含真实凭据）。
  // 生产环境不受影响；符合「测试不依赖外部服务」原则。
  // 返回 mode='auto' 且无凭据：buildLlmProvider/buildTypeDetectionProvider 内部自动回退 Mock/空结果。
  if (env.NODE_ENV === 'test') return { mode: 'auto' };
  return {
    mode: env.KNOWLEDGE_LLM_PROVIDER,
    ...(env.COZE_API_BASE && env.COZE_PAT && env.COZE_BOT_ID
      ? {
          coze: { baseUrl: env.COZE_API_BASE, pat: env.COZE_PAT, botId: env.COZE_BOT_ID }
        }
      : {}),
    ...(env.KNOWLEDGE_OPENAI_BASE_URL && env.KNOWLEDGE_OPENAI_API_KEY && env.KNOWLEDGE_OPENAI_MODEL
      ? {
          openai: {
            baseUrl: env.KNOWLEDGE_OPENAI_BASE_URL,
            apiKey: env.KNOWLEDGE_OPENAI_API_KEY,
            model: env.KNOWLEDGE_OPENAI_MODEL
          }
        }
      : {})
  };
}

/** 从全局 env 解析嵌入装配输入（凭据缺失时省略该属性） */
function resolveEmbeddingFromEnv(): EmbeddingAssemblyInput {
  if (!env.KNOWLEDGE_OPENAI_BASE_URL || !env.KNOWLEDGE_OPENAI_API_KEY) return {};
  return {
    openai: {
      baseUrl: env.KNOWLEDGE_OPENAI_BASE_URL,
      apiKey: env.KNOWLEDGE_OPENAI_API_KEY,
      model:
        env.KNOWLEDGE_OPENAI_EMBED_MODEL ?? env.KNOWLEDGE_OPENAI_MODEL ?? 'text-embedding-3-small',
      ...(env.KNOWLEDGE_OPENAI_EMBED_MODEL
        ? { embedModel: env.KNOWLEDGE_OPENAI_EMBED_MODEL }
        : {}),
      embedDimensions: env.KNOWLEDGE_OPENAI_EMBED_DIM
    }
  };
}

/**
 * 装配真实 LLM Provider（Coze→OpenAI 回退链）或 Mock。
 * 纯函数：仅依赖注入的 assembly 输入 + logger，便于单测各凭据组合（隔离全局 env）。
 */
export function buildLlmProvider(
  input: LlmAssemblyInput,
  logger: { warn: (message: string) => void; log: (message: string) => void } = knowledgeModelLogger
): KnowledgeLlmProvider {
  const { mode, coze: cozeCreds, openai: openaiCreds } = input;

  let coze: KnowledgeCozeClient | null = null;
  let openai: KnowledgeOpenAiClient | null = null;

  if (mode === 'coze') {
    if (!cozeCreds) {
      logger.warn('[knowledge-llm] KNOWLEDGE_LLM_PROVIDER=coze 但 Coze 凭据缺失，回退 Mock');
      return new MockKnowledgeLlmProvider();
    }
    coze = new KnowledgeCozeClient(cozeCreds);
  } else if (mode === 'openai') {
    if (!openaiCreds) {
      logger.warn('[knowledge-llm] KNOWLEDGE_LLM_PROVIDER=openai 但 OpenAI 凭据缺失，回退 Mock');
      return new MockKnowledgeLlmProvider();
    }
    openai = new KnowledgeOpenAiClient(openaiCreds);
  } else {
    // auto：有凭据的底层都装配（内部 Coze→OpenAI 回退链）
    if (cozeCreds) coze = new KnowledgeCozeClient(cozeCreds);
    if (openaiCreds) openai = new KnowledgeOpenAiClient(openaiCreds);
  }

  if (!coze && !openai) {
    logger.warn('[knowledge-llm] 无可用 LLM 凭据（coze/openai 均缺失），回退 Mock');
    return new MockKnowledgeLlmProvider();
  }

  logger.log(
    `[knowledge-llm] 真实 LLM 已装配（coze=${Boolean(coze)}, openai=${Boolean(openai)}, mode=${mode}）`
  );
  return new RealKnowledgeLlmProvider({ coze, openai, logger });
}

/**
 * 装配真实嵌入 Provider（OpenAI /v1/embeddings）或 Mock。
 * 纯函数：仅依赖注入的 assembly 输入 + logger，便于单测凭据组合（隔离全局 env）。
 */
export function buildEmbeddingProvider(
  input: EmbeddingAssemblyInput,
  logger: { warn: (message: string) => void; log: (message: string) => void } = knowledgeModelLogger
): KnowledgeEmbeddingProvider {
  const openaiCreds = input.openai;

  if (!openaiCreds) {
    logger.warn('[knowledge-embedding] 无 OpenAI 嵌入凭据，回退 Mock');
    return new MockEmbeddingProvider();
  }

  logger.log(
    `[knowledge-embedding] 真实嵌入已装配（model=${openaiCreds.embedModel ?? openaiCreds.model}, dim=${openaiCreds.embedDimensions ?? 1024}）`
  );
  return new RealEmbeddingProvider({ openai: new KnowledgeOpenAiClient(openaiCreds), logger });
}

/**
 * 装配 R06 类型判定 Provider（Few-shot LLM）或空结果实现。
 * 纯函数：复用与 buildLlmProvider 相同的凭据装配（Coze→OpenAI 回退链）；
 * 无凭据时 chat 缺省，detectType 返回空结果（type:null），上层走规则兜底。
 * 底层 chat 复用 KnowledgeCozeClient / KnowledgeOpenAiClient 的 chat({system,user}) 约定。
 */
export function buildTypeDetectionProvider(
  input: LlmAssemblyInput,
  logger: { warn: (message: string) => void; log: (message: string) => void } = knowledgeModelLogger
): KnowledgeTypeDetectionPort {
  const { mode, coze: cozeCreds, openai: openaiCreds } = input;

  let coze: KnowledgeCozeClient | null = null;
  let openai: KnowledgeOpenAiClient | null = null;

  if (mode === 'coze') {
    if (cozeCreds) coze = new KnowledgeCozeClient(cozeCreds);
  } else if (mode === 'openai') {
    if (openaiCreds) openai = new KnowledgeOpenAiClient(openaiCreds);
  } else {
    if (cozeCreds) coze = new KnowledgeCozeClient(cozeCreds);
    if (openaiCreds) openai = new KnowledgeOpenAiClient(openaiCreds);
  }

  if (!coze && !openai) {
    logger.warn('[knowledge-type-detection] 无可用 LLM 凭据，类型判定走规则兜底（空结果）');
    return new RealKnowledgeTypeDetection({});
  }

  logger.log(
    `[knowledge-type-detection] Few-shot 判定已装配（coze=${Boolean(coze)}, openai=${Boolean(openai)}, mode=${mode}）`
  );
  return new RealKnowledgeTypeDetection({
    chat: async ({ system, user, model }) => {
      if (coze) {
        try {
          return await coze.chat({ system, user });
        } catch (err) {
          logger.warn(`[knowledge-type-detection] Coze 调用失败，回退 OpenAI：${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (openai) return openai.chat({ system, user, ...(model ? { model } : {}) });
      throw new KnowledgeModelError('真实 LLM 底层不可用（Coze/OpenAI 均未配置）', 'NOT_CONFIGURED');
    },
    logger
  });
}
