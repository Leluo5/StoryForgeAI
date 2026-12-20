// 接口契约 §5.7.2 库务 Job（步 2：创建）
//
// 职责：POST /api/knowledge/jobs 的领域校验与执行 Agent 解析，落 knowledge_jobs（queued）并投递队列。
// - 批量上限（§5.7.2 冻结）→ 422 BATCH_LIMIT_EXCEEDED
// - 工具停用/未注册（§5.7.6）→ 409 TOOL_DISABLED
// - 条目不存在/非本人 → 404；作品非本人 → 403
// - 作者限流（running / queued+running / 次每分钟 / 条目·次每小时）→ 429 RATE_LIMITED
// - 同 entry + 同 kind（structure↔auto_tag 链）已 queued/running → 409 JOB_IN_FLIGHT
// - Agent 解析序（§5.7.2 + §5.7.6 步 3）：请求 agent_id → 作者级工具绑定 → legacy 全局绑定 → 系统内置兜底
//
// 边界：不直写 L0；执行由 knowledge-jobs 队列 Worker 的 KnowledgeAgentJobExecutor 完成（步 4），
// apply/dismiss 由 KnowledgeAgentJobConsumeService 在作者显式请求下落库。
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import {
  KNOWLEDGE_AGENT_JOB_BATCH_LIMITS,
  type KnowledgeAgentJobCreateRequest,
  type KnowledgeAgentJobCreateResponse,
  type KnowledgeAgentJobKind
} from '@storyforge/contracts';
import { AgentEntity } from '../database/agent.entity';
import { AiToolEntity } from '../database/ai-tool.entity';
import { KnowledgeToolBindingEntity } from '../database/knowledge-tool-binding.entity';
import { isKnowledgeBindableAgent } from '../agent/knowledge-bindable';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { WorkEntity } from '../database/work.entity';
import { AgentService } from '../agent/agent.service';
import { KnowledgeJobService } from './jobs.processor';
import {
  KNOWLEDGE_AGENT_JOB_MAX_ATTEMPTS,
  KNOWLEDGE_AGENT_JOB_RETRY_BACKOFF_MS
} from './knowledge-agent-job.executor';

/** 作者级限流阈值（接口契约 §5.7.2 冻结） */
export const KNOWLEDGE_AGENT_JOB_RATE_LIMITS = {
  running: 3,
  queuedRunning: 20,
  perMinute: 30,
  entryOpsPerHour: 500
} as const;

/** structure ↔ auto_tag 视为同一条链，任一在跑即拒绝第二条 */
const IN_FLIGHT_CHAINS: Partial<Record<KnowledgeAgentJobKind, KnowledgeAgentJobKind[]>> = {
  'kb.structure': ['kb.structure', 'kb.auto_tag'],
  'kb.auto_tag': ['kb.structure', 'kb.auto_tag']
};

export const KNOWLEDGE_AGENT_JOB_FORBIDDEN = 'KNOWLEDGE_AGENT_JOB_FORBIDDEN';

type AgentSource = 'request' | 'tool' | 'fallback';

interface OwnedEntries {
  scope: 'global' | 'work';
  workId: string | null;
}

@Injectable()
export class KnowledgeAgentJobService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeJobService) private readonly jobs: KnowledgeJobService,
    @Inject(AgentService) private readonly agents: AgentService
  ) {}

  /** POST /api/knowledge/jobs：校验 → 解析执行 Agent → 落 queued 任务 → 返回父 job 视图 */
  async create(
    authorId: string,
    input: KnowledgeAgentJobCreateRequest
  ): Promise<KnowledgeAgentJobCreateResponse> {
    const entryIds = input.entry_id ? [input.entry_id] : [...(input.entry_ids ?? [])];
    this.assertBatchLimit(input.kind, entryIds.length);

    const tool = await this.assertToolEnabled(input.kind);
    const owned = await this.loadOwnedEntries(authorId, entryIds, input.work_id ?? null);
    const { agentId, source } = await this.resolveAgent(authorId, input.agent_id ?? null, tool);

    await this.assertRates(authorId, entryIds, input.kind);

    const job = await this.jobs.createJob({
      ownerId: authorId,
      scope: owned.scope,
      workId: owned.workId,
      entryId: input.entry_id ?? null,
      agentId,
      kind: input.kind,
      input: {
        entry_ids: entryIds,
        agent_source: source,
        ...(input.payload ? { payload: input.payload } : {})
      },
      // 父 Job 进度基线：GET 视图与创建响应同口径（done/total）
      progress: { stage: 'queued', processed: 0, total: entryIds.length, percent: 0 },
      createdBy: authorId,
      // 步 4：接入执行器（知识库队列 + Worker 分派），kb.* 作业有界退避重试
      enqueue: true,
      retryOptions: {
        attempts: KNOWLEDGE_AGENT_JOB_MAX_ATTEMPTS,
        backoffMs: KNOWLEDGE_AGENT_JOB_RETRY_BACKOFF_MS
      }
    });

    return {
      job_id: job.id,
      status: 'queued',
      agent_id: agentId,
      progress: { done: 0, total: entryIds.length }
    };
  }

  // ───────────────────────────── 校验 ─────────────────────────────

  private assertBatchLimit(kind: KnowledgeAgentJobKind, got: number): void {
    const max = KNOWLEDGE_AGENT_JOB_BATCH_LIMITS[kind];
    if (got > max) {
      throw new UnprocessableEntityException({
        message: `单个 ${kind} 任务的条目数超过上限`,
        details: { subcode: 'BATCH_LIMIT_EXCEEDED', kind, max, got }
      });
    }
  }

  /** 工具未注册与停用同口径：409 TOOL_DISABLED（§5.7.6） */
  private async assertToolEnabled(kind: KnowledgeAgentJobKind): Promise<AiToolEntity> {
    const tool = await this.dataSource.getRepository(AiToolEntity).findOneBy({ tool_id: kind });
    if (!tool || !tool.enabled) {
      throw new ConflictException({
        message: '知识库工具已停用',
        details: { subcode: 'TOOL_DISABLED', tool_id: kind }
      });
    }
    return tool;
  }

  /** 条目必须存在且归属作者；作品级条目按 works.author_id 校验，跨作者统一 404 不泄露存在性 */
  private async loadOwnedEntries(
    authorId: string,
    entryIds: string[],
    requestedWorkId: string | null
  ): Promise<OwnedEntries> {
    const uniqueIds = [...new Set(entryIds)];
    const rows = await this.dataSource.getRepository(KnowledgeEntryEntity).find({
      where: { id: In(uniqueIds) }
    });
    const byId = new Map(rows.filter((row) => !row.deleted_at).map((row) => [row.id, row]));
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new NotFoundException({
        message: '知识条目不存在',
        details: { subcode: 'KNOWLEDGE_ENTRY_NOT_FOUND', entry_ids: missing }
      });
    }

    const workIds = [...new Set(
      uniqueIds
        .map((id) => byId.get(id)!)
        .filter((entry) => entry.library_scope === 'work' && entry.work_id)
        .map((entry) => entry.work_id as string)
    )];
    const works = workIds.length > 0
      ? await this.dataSource.getRepository(WorkEntity).find({ where: { id: In(workIds) } })
      : [];
    const workAuthors = new Map(works.map((work) => [work.id, work.author_id]));

    for (const id of uniqueIds) {
      const entry = byId.get(id)!;
      const owned = entry.library_scope === 'work'
        ? workAuthors.get(entry.work_id ?? '') === authorId
        : entry.owner_id === authorId;
      if (!owned) {
        throw new NotFoundException({
          message: '知识条目不存在',
          details: { subcode: 'KNOWLEDGE_ENTRY_NOT_FOUND', entry_ids: [id] }
        });
      }
    }

    if (requestedWorkId) {
      const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: requestedWorkId });
      if (!work || work.author_id !== authorId) {
        throw new ForbiddenException({
          code: KNOWLEDGE_AGENT_JOB_FORBIDDEN,
          message: '无权访问该作品'
        });
      }
      return { scope: 'work', workId: requestedWorkId };
    }

    if (workIds.length === 0) {
      return { scope: 'global', workId: null };
    }
    if (workIds.length > 1) {
      throw new BadRequestException({
        message: '批量任务只能涉及同一作品的条目',
        details: { subcode: 'BATCH_SCOPE_MIXED', work_ids: workIds }
      });
    }
    return { scope: 'work', workId: workIds[0]! };
  }

  // ───────────────────────────── Agent 解析 ─────────────────────────────

  /**
   * 解析序（§5.7.2 + §5.7.6 步 3）：请求覆写（若传且作者可用）→ 作者级工具绑定（绑定行存在即生效，
   * null 表示显式解绑并遮蔽 legacy）→ ai_tools.agent_id 的 legacy 全局绑定（须本作者）→ 系统内置兜底。
   * D29：角色身份 Agent 不得执行知识库任务，请求显式指向时 409 AGENT_NOT_BINDABLE。
   * 外置通道/绑定不可用时不把 Job 打成参数错误，直接回落兜底。
   */
  private async resolveAgent(
    authorId: string,
    requestedAgentId: string | null,
    tool: AiToolEntity
  ): Promise<{ agentId: string; source: AgentSource }> {
    const repo = this.dataSource.getRepository(AgentEntity);
    if (requestedAgentId) {
      const requested = await repo.findOneBy({ id: requestedAgentId, author_id: authorId });
      if (requested && !isKnowledgeBindableAgent(requested)) {
        throw new ConflictException({
          message: '角色 Agent 不能执行知识库任务',
          details: { subcode: 'AGENT_NOT_BINDABLE', agent_id: requested.id, tool_id: tool.tool_id }
        });
      }
      if (requested && requested.status === 'active') {
        return { agentId: requested.id, source: 'request' };
      }
    }

    const binding = await this.dataSource.getRepository(KnowledgeToolBindingEntity)
      .findOneBy({ author_id: authorId, tool_id: tool.tool_id });
    if (binding) {
      // 作者已显式配置（含解绑 null）：以其为准，不再回落到 legacy 全局绑定
      if (binding.agent_id) {
        const bound = await repo.findOneBy({ id: binding.agent_id });
        if (
          bound &&
          bound.author_id === authorId &&
          bound.status === 'active' &&
          isKnowledgeBindableAgent(bound)
        ) {
          return { agentId: bound.id, source: 'tool' };
        }
      }
      const fallback = await this.agents.ensureDefaultAgent(authorId);
      return { agentId: fallback.id, source: 'fallback' };
    }

    if (tool.agent_id) {
      // ai_tools 为全局表：绑定 Agent 非本作者时视为未绑定，避免跨作者串用
      const bound = await repo.findOneBy({ id: tool.agent_id });
      if (
        bound &&
        bound.author_id === authorId &&
        bound.status === 'active' &&
        isKnowledgeBindableAgent(bound)
      ) {
        return { agentId: bound.id, source: 'tool' };
      }
    }
    const fallback = await this.agents.ensureDefaultAgent(authorId);
    return { agentId: fallback.id, source: 'fallback' };
  }

  // ───────────────────────────── 限流与互斥 ─────────────────────────────

  private async assertRates(
    authorId: string,
    entryIds: string[],
    kind: KnowledgeAgentJobKind
  ): Promise<void> {
    const [counters] = await this.dataSource.query<{
      running: string;
      active: string;
      last_minute: string;
      entry_ops: string;
    }[]>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'running') AS running,
         COUNT(*) FILTER (WHERE status IN ('queued','running')) AS active,
         COUNT(*) FILTER (WHERE created_at >= now() - interval '1 minute') AS last_minute,
         COALESCE(SUM(
           CASE WHEN jsonb_typeof(input->'entry_ids') = 'array'
                THEN jsonb_array_length(input->'entry_ids') ELSE 1 END
         ) FILTER (WHERE created_at >= now() - interval '1 hour'), 0) AS entry_ops
       FROM knowledge_jobs
       WHERE owner_id = $1 AND kind LIKE 'kb.%'`,
      [authorId]
    );
    const running = Number(counters?.running ?? 0);
    const active = Number(counters?.active ?? 0);
    const lastMinute = Number(counters?.last_minute ?? 0);
    const entryOps = Number(counters?.entry_ops ?? 0);

    const rateLimited = (limit: string, max: number, retryAfterSec: number) =>
      new HttpException(
        {
          message: '库务任务触发作者级限流',
          details: { subcode: 'RATE_LIMITED', limit, max, retry_after_sec: retryAfterSec }
        },
        HttpStatus.TOO_MANY_REQUESTS
      );

    if (running >= KNOWLEDGE_AGENT_JOB_RATE_LIMITS.running) {
      throw rateLimited('author_running', KNOWLEDGE_AGENT_JOB_RATE_LIMITS.running, 30);
    }
    if (active >= KNOWLEDGE_AGENT_JOB_RATE_LIMITS.queuedRunning) {
      throw rateLimited('author_queued_running', KNOWLEDGE_AGENT_JOB_RATE_LIMITS.queuedRunning, 60);
    }
    if (lastMinute >= KNOWLEDGE_AGENT_JOB_RATE_LIMITS.perMinute) {
      throw rateLimited('author_jobs_per_minute', KNOWLEDGE_AGENT_JOB_RATE_LIMITS.perMinute, 60);
    }
    if (entryOps + entryIds.length > KNOWLEDGE_AGENT_JOB_RATE_LIMITS.entryOpsPerHour) {
      throw rateLimited('author_entry_ops_hour', KNOWLEDGE_AGENT_JOB_RATE_LIMITS.entryOpsPerHour, 3600);
    }

    const chain = IN_FLIGHT_CHAINS[kind] ?? [kind];
    const [inflight] = await this.dataSource.query<{ hit: number }[]>(
      `SELECT 1 AS hit
         FROM knowledge_jobs j
        WHERE j.owner_id = $1
          AND j.status IN ('queued','running')
          AND j.kind = ANY($2::text[])
          AND (
            j.entry_id = ANY($3::uuid[])
            OR EXISTS (
              SELECT 1
                FROM jsonb_array_elements_text(
                  CASE WHEN jsonb_typeof(j.input->'entry_ids') = 'array'
                       THEN j.input->'entry_ids' ELSE '[]'::jsonb END
                ) AS e
               WHERE e = ANY($4::text[])
            )
          )
        LIMIT 1`,
      [authorId, chain, entryIds, entryIds]
    );
    if (inflight) {
      throw new ConflictException({
        message: '同一条目已有同类型库务任务在执行',
        details: { subcode: 'JOB_IN_FLIGHT', kind, entry_ids: entryIds }
      });
    }
  }
}
