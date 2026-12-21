import { createHash, randomUUID } from 'node:crypto';
import {
  Inject, Injectable, Logger, NotFoundException, Optional,
  ConflictException, UnprocessableEntityException, HttpException
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type Redis from 'ioredis';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Candidate, FeatureSettingValue } from '@storyforge/contracts';
import { selectionRewriteRequestSchema } from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { RevisionService } from '../revision/revision.service';
import { AI_TASK_QUEUE, AiTaskQueuePort } from '../ai/ai-task.service';
import { AiTaskSseService } from '../ai/ai-task.sse';
import { readSelectionFromDocument } from './selection-document';
import { FeatureSettingsService } from '../feature-settings/feature-settings.service';
import {
  DEFAULT_SELECTION_LIMITS,
  clampSelectionCandidates,
  resolveSelectionLimits,
  type SelectionLimitKey,
  type SelectionLimits
} from '../ai/selection-prompt-budget';

/** 限流 Redis 客户端注入 token：由 SelectionTaskModule 提供（不可达时降级放行） */
export const SELECTION_RATE_LIMITER = 'SELECTION_RATE_LIMITER';

/** 选区 AI 发起请求（与契约 schema 推断类型一致；contracts 只导出 schema，不导出 infer 类型） */
export type SelectionRewriteRequest = z.infer<typeof selectionRewriteRequestSchema>;

// ───────────────────────────── 业务错误码（设计文档 §六） ─────────────────────────────

/** 409 / 422 / 429 / 404 / 403 的业务错误码集中定义，避免散落魔法字符串 */
export const SELECTION_ERROR = {
  NOT_OWNER: 'NOT_OWNER',
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  CANDIDATE_NOT_FOUND: 'CANDIDATE_NOT_FOUND',
  CHAPTER_VERSION_CONFLICT: 'CHAPTER_VERSION_CONFLICT',
  TASK_RUNNING: 'TASK_RUNNING',
  TASK_CANCELLED: 'TASK_CANCELLED',
  CANDIDATE_ALREADY_CONSUMED: 'CANDIDATE_ALREADY_CONSUMED',
  CHAPTER_READONLY: 'CHAPTER_READONLY',
  SELECTION_TOO_LONG: 'SELECTION_TOO_LONG',
  SELECTION_TEXT_MISMATCH: 'SELECTION_TEXT_MISMATCH',
  MODE_SELECTION_MISMATCH: 'MODE_SELECTION_MISMATCH',
  INVALID_RANGE: 'INVALID_RANGE',
  RATE_LIMITED: 'RATE_LIMITED',
} as const;

/** 选区字符上限（注册表默认；逐作者生效值由 resolveSelectionLimits 收敛） */
export const SELECTION_MAX_CHARS = DEFAULT_SELECTION_LIMITS.maxChars;
/** 单任务候选上限（注册表默认；逐作者生效值由 resolveSelectionLimits 收敛） */
export const SELECTION_MAX_CANDIDATES = DEFAULT_SELECTION_LIMITS.maxCandidates;
/** 每作者发起速率上限：60 秒窗口内 ≤ 10 次（设计文档 §九，可配） */
export const SELECTION_RATE_LIMIT_WINDOW_SECONDS = 60;
export const SELECTION_RATE_LIMIT_MAX = 10;
/** 工具标识：任务类型用既有 tool 列（不新增 kind/task_type 列） */
export const SELECTION_TOOL = 'selection_rewrite';

/** 409/422/429 等结构化业务错误：HTTP 状态 + 业务码 + 可选 details */
function businessError(status: number, code: string, details: Record<string, unknown> = {}): HttpException {
  const ctor = status === 409
    ? ConflictException
    : status === 422
      ? UnprocessableEntityException
      : HttpException;
  return new ctor({ message: code, code, ...details }, status);
}

// ───────────────────────────── 纯函数：幂等键与选区校验 ─────────────────────────────

/**
 * 选区原文哈希：sha256(selection_text)。
 * 服务端重算 selection_hash，防止前端伪造范围（设计文档 §一.5）。
 */
export function computeSelectionHash(selectionText: string): string {
  return createHash('sha256').update(selectionText, 'utf8').digest('hex');
}

/**
 * 发起幂等键（设计文档 §3.1）：
 * sha256(chapter_id | base_version | from | to | mode | tone | ratio | candidates | selection_hash)
 * 纯函数，供单测直接断言稳定性。
 */
export function computeIdempotencyKey(params: {
  chapterId: string;
  baseVersion: number;
  from: number;
  to: number;
  mode: SelectionRewriteRequest['mode'];
  tone: SelectionRewriteRequest['tone'] | undefined;
  ratio: number | undefined;
  candidates: number;
  selectionHash: string;
}): string {
  const raw = [
    params.chapterId,
    String(params.baseVersion),
    String(params.from),
    String(params.to),
    params.mode,
    params.tone ?? '',
    params.ratio == null ? '' : String(params.ratio),
    String(params.candidates),
    params.selectionHash,
  ].join('|');
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * 选区接受幂等键（§九）：candidate_id + base_version。
 * 同候选重复接受 → 返回首次结果，不二次写正文。
 */
export function computeAcceptIdempotencyKey(candidateId: string, baseVersion: number): string {
  return `${candidateId}:${baseVersion}`;
}

/**
 * ProseMirror 节点尺寸（与 PM 的 nodeSize 一致）：
 * text = 文本长度；hard_break = 1；其余节点 = 开始/结束各 1 + 子节点尺寸。
 */
type JsonNode = { type?: string; text?: string; content?: unknown[] };

function nodeSize(node: JsonNode): number {
  if (node.type === 'text') return node.text?.length ?? 0;
  if (node.type === 'hard_break') return 1;
  const children = (Array.isArray(node.content) ? node.content : []) as JsonNode[];
  return 2 + children.reduce<number>((sum, child) => sum + nodeSize(child), 0);
}

/**
 * 权威正文的最大合法位置（与前端选区坐标同一坐标系）。
 * 旧实现按「文本字符 + 每块 1」估算，单段时碰巧等于 PM 末尾位置，
 * 多段时会小于真实 doc.content.size - 1，导致合法跨段选区被误判 INVALID_RANGE
 * （M-Ed-2 T29 E2E 实测：两段正文全选必然 422）。
 */
function documentCharRange(document: unknown): { chars: number } {
  const root = document as { content?: unknown[] } | undefined;
  const blocks = (Array.isArray(root?.content) ? root.content : []) as JsonNode[];
  const size = blocks.reduce<number>((sum, block) => sum + nodeSize(block), 0);
  return { chars: Math.max(0, size - 1) };
}

/**
 * 发起阶段的服务端校验（422 分支）：
 * - 续写（continue）必须无选区；其他 mode 必须有非空选区
 * - from > to 或 to 越界 → INVALID_RANGE
 * - 选区字符数 > 4000 → SELECTION_TOO_LONG
 * - 客户端传入的 selection_hash 一律以服务端重算结果为准（防伪造范围）
 */
export function validateSelection(
  input: SelectionRewriteRequest,
  document: unknown,
  limits: SelectionLimits = DEFAULT_SELECTION_LIMITS
): { selectionHash: string; length: number } {
  const needsSelection = input.mode !== 'continue';
  const hasSelection = input.selection_text.trim().length > 0;
  if (needsSelection && !hasSelection) {
    throw businessError(422, SELECTION_ERROR.MODE_SELECTION_MISMATCH, {
      mode: input.mode, reason: 'empty_selection'
    });
  }
  if (!needsSelection && hasSelection) {
    throw businessError(422, SELECTION_ERROR.MODE_SELECTION_MISMATCH, {
      mode: input.mode, reason: 'unexpected_selection'
    });
  }
  if (input.from > input.to) {
    throw businessError(422, SELECTION_ERROR.INVALID_RANGE, {
      from: input.from, to: input.to, reason: 'from_gt_to'
    });
  }
  const { chars } = documentCharRange(document);
  if (input.to > chars) {
    throw businessError(422, SELECTION_ERROR.INVALID_RANGE, {
      from: input.from, to: input.to, max: chars, reason: 'out_of_range'
    });
  }
  // T18：选区长度以权威正文的 [from, to) 文本为准（PM 位置差含块边界，不能直接当字符数）
  const { selectionText } = readSelectionFromDocument(document, input.from, input.to);
  const length = selectionText.length;
  if (length > limits.maxChars || input.selection_text.length > limits.maxChars) {
    throw businessError(422, SELECTION_ERROR.SELECTION_TOO_LONG, {
      length, max: limits.maxChars
    });
  }
  // selection_text 只作请求副本，必须与权威正文逐字一致
  if (input.selection_text !== selectionText) {
    throw businessError(422, SELECTION_ERROR.SELECTION_TEXT_MISMATCH, {
      reason: 'selection_text_mismatch'
    });
  }
  return { selectionHash: computeSelectionHash(input.selection_text), length };
}

/**
 * 候选 step：ProseMirror ReplaceStep JSON。
 * insert（from===to）与 replace 统一走 ReplaceStep，slice.content 为内联文本片段，
 * 由 ProseMirror 按 from/to 所在段落的开放边界决定插入/替换语义（已探针验证 applyOperations 可正确应用）。
 */
function toStep(kind: Candidate['kind'], from: number, to: number, text: string): Record<string, unknown> {
  return kind === 'insert'
    ? { stepType: 'replace', from, to: from, slice: { content: [{ type: 'text', text }] } }
    : { stepType: 'replace', from, to, slice: { content: [{ type: 'text', text }] } };
}

/** 候选事件 → 契约候选视图（type='candidate' 的 ai_task_events 行） */
function toCandidate(entity: AiTaskEventEntity | null | undefined): Candidate | null {
  const payload = entity?.payload as { candidate?: Candidate } | undefined;
  if (!payload?.candidate || typeof payload.candidate !== 'object') return null;
  return payload.candidate;
}

// ───────────────────────────── Redis 限流（不可达必须降级放行） ─────────────────────────────

/**
 * ioredis 客户端工厂：短超时 + 关闭离线队列 + 不自动重连，
 * 保证 Redis 不可达时快速失败而非挂起（供降级路径立即放行）。
 */
export function createSelectionRateLimiterClient(redisUrl: string): Redis {
  // 运行时 require 避免静态导入带来的启动期连接行为
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Redis } = require('ioredis') as typeof import('ioredis');
  return new Redis(redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 150,
    lazyConnect: true,
    retryStrategy: () => null,
  });
}

/**
 * 滑动窗口限流：每作者每 60s ≤ 10 次发起。
 * Redis 不可达 / 命令超时 / 连接异常一律降级放行（可用性优先），返回 allowed=true。
 */
export async function tryAcquireSelectionRateLimit(
  client: Redis | null,
  authorId: string,
  logger?: Logger,
  max = SELECTION_RATE_LIMIT_MAX,
  windowSeconds = SELECTION_RATE_LIMIT_WINDOW_SECONDS
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (!client) return { allowed: true, retryAfterSeconds: 0 };
  const key = `selection-task:rate:${authorId}`;
  try {
    await client.connect().catch(() => undefined);
    const count = await client.incr(key);
    if (count === 1) await client.expire(key, windowSeconds).catch(() => undefined);
    if (count <= max) return { allowed: true, retryAfterSeconds: 0 };
    const ttl = await client.ttl(key).catch(() => -2);
    return { allowed: false, retryAfterSeconds: ttl > 0 ? ttl : windowSeconds };
  } catch (error) {
    logger?.warn(`选区限流降级放行：${String((error as Error)?.message ?? error)}`);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

// ───────────────────────────── 归属校验（复用 M3a 悲观锁模式） ─────────────────────────────

/** 悲观锁章节行 + 归属校验（works.author_id 不匹配 → 404，不泄露存在性） */
async function assertOwnedChapter(
  manager: EntityManager,
  workId: string,
  chapterId: string,
  authorId: string,
  lock = false
): Promise<ChapterEntity> {
  const qb = manager.getRepository(ChapterEntity).createQueryBuilder('chapter')
    .innerJoin(WorkEntity, 'work', 'work.id = chapter.work_id')
    .where('chapter.id = :chapterId', { chapterId })
    .andWhere('chapter.work_id = :workId', { workId })
    .andWhere('work.author_id = :authorId', { authorId });
  if (lock) qb.setLock('pessimistic_write');
  const chapter = await qb.getOne();
  if (!chapter) throw new NotFoundException('Chapter not found');
  return chapter;
}

/** 悲观锁选区任务 + 归属校验（任务 → 作品 → 作者；scope 必须是 editor） */
async function assertOwnedSelectionTask(
  manager: EntityManager,
  taskId: string,
  authorId: string,
  lock = false
): Promise<AiTaskEntity> {
  const qb = manager.getRepository(AiTaskEntity).createQueryBuilder('task')
    .innerJoin(WorkEntity, 'work', 'work.id = task.work_id')
    .where('task.id = :taskId', { taskId })
    .andWhere('task.scope = :scope', { scope: 'editor' })
    .andWhere('work.author_id = :authorId', { authorId });
  if (lock) qb.setLock('pessimistic_write');
  const task = await qb.getOne();
  if (!task) throw new NotFoundException('Selection task not found');
  return task;
}

/** 作品只读态校验：已归档作品禁止发起/接受（前端已禁用，服务端仍校验） */
async function assertWorkWritable(manager: EntityManager, workId: string): Promise<void> {
  const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId });
  if (work?.status === 'archived') {
    throw businessError(409, SELECTION_ERROR.CHAPTER_READONLY, { work_status: work.status });
  }
}

/** 写事件（复用 M3a 的 event_seq 单调推进；candidate 行以 candidate_id 局部唯一索引去重） */
async function appendSelectionEvent(
  manager: EntityManager,
  task: AiTaskEntity,
  type: 'queued' | 'running' | 'progress' | 'candidate' | 'succeeded' | 'failed' | 'cancelled',
  payload: Record<string, unknown>,
  candidateId?: string | null
): Promise<void> {
  const seq = task.event_seq + 1;
  const event = manager.getRepository(AiTaskEventEntity).create();
  event.id = randomUUID();
  event.task_id = task.id;
  event.event_seq = seq;
  event.type = type;
  event.payload = payload;
  event.candidate_id = candidateId ?? null;
  await manager.save(event);
  task.event_seq = seq;
  await manager.save(task);
}

/** 读取任务的全部候选（按事件序号升序；candidate_id 去重由局部唯一索引保证） */
async function listCandidates(manager: EntityManager, taskId: string): Promise<Candidate[]> {
  const events = await manager.getRepository(AiTaskEventEntity).createQueryBuilder('event')
    .where('event.task_id = :taskId', { taskId })
    .andWhere('event.type = :type', { type: 'candidate' })
    .orderBy('event.event_seq', 'ASC')
    .getMany();
  return events
    .map((event) => toCandidate(event))
    .filter((candidate): candidate is Candidate => candidate != null);
}

// ───────────────────────────── 服务 ─────────────────────────────

/**
 * M-Ed-2 选区 AI 服务层（T18/T20/T21）。
 * - 只产候选：候选写入 ai_task_events.payload（不进 revision_sets、不进正文）
 * - 接受时惰性物化 revision_set（actor_type='ai', ai_set=true, actor_id=task_id），
 *   并复用 M2 resolveOperation 的 `ai_set && accept` 分支写正文（不得新开第二条写正文路径）
 */
@Injectable()
export class SelectionTaskService {
  private readonly logger = new Logger(SelectionTaskService.name);

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(RevisionService) private readonly revisionService: RevisionService,
    @Inject(AiTaskSseService) private readonly sseService: AiTaskSseService,
    @Inject(AI_TASK_QUEUE) private readonly queue: AiTaskQueuePort,
    @Optional() @Inject(SELECTION_RATE_LIMITER) private readonly redis: Redis | null = null,
    /** W28 P1：选区上限/候选数按作者生效值收敛；缺省注入时回落到注册表默认 */
    @Optional() @Inject(FeatureSettingsService) private readonly featureSettings: FeatureSettingsService | null = null
  ) {}

  /** 关闭限流客户端（lazyConnect 且短超时，进程退出时释放连接，避免句柄泄漏） */
  async onModuleDestroy(): Promise<void> {
    await this.redis?.quit().catch(() => undefined);
  }

  /**
   * 读取作者级选区额度（W28 P1）：字符上限、候选上限。
   * 未注入 FeatureSettingsService（单测）或读取失败（DB 异常）→ 注册表默认，不阻断发起。
   */
  private async readSelectionLimits(authorId: string): Promise<SelectionLimits> {
    if (!this.featureSettings) return DEFAULT_SELECTION_LIMITS;
    try {
      const [maxChars, maxCandidates] = await Promise.all([
        this.featureSettings.getEffectiveValue(authorId, 'writing.selection_max_chars'),
        this.featureSettings.getEffectiveValue(authorId, 'writing.selection_max_candidates')
      ]);
      const values: Partial<Record<SelectionLimitKey, FeatureSettingValue>> = {};
      if (maxChars !== undefined) values['writing.selection_max_chars'] = maxChars;
      if (maxCandidates !== undefined) values['writing.selection_max_candidates'] = maxCandidates;
      return resolveSelectionLimits(values);
    } catch (error) {
      this.logger.warn(`读取选区额度失败，回落默认值：${String((error as Error)?.message ?? error)}`);
      return DEFAULT_SELECTION_LIMITS;
    }
  }

  // ══════════════════════════ T18 发起与并发守卫 ══════════════════════════

  /**
   * 发起选区 AI 任务（§3.1）。
   * - 429 速率超限（Redis 不可达时降级放行）
   * - 404 归属不匹配；422 选区/范围非法；409 版本冲突或同章节已有任务
   * - 幂等命中返回既有 task_id（不新建、不重复入队）
   */
  async createTask(
    authorId: string,
    input: SelectionRewriteRequest
  ): Promise<{ task_id: string; created: boolean }> {
    // 1. 速率限制（每作者 60s ≤ 10 次；降级放行）
    const rate = await tryAcquireSelectionRateLimit(this.redis, authorId, this.logger);
    if (!rate.allowed) {
      throw businessError(429, SELECTION_ERROR.RATE_LIMITED, {
        retry_after_seconds: rate.retryAfterSeconds,
        window_seconds: SELECTION_RATE_LIMIT_WINDOW_SECONDS,
        max: SELECTION_RATE_LIMIT_MAX
      });
    }

    // 逐作者生效值：选区字符上限、候选上限（读取失败 → 注册表默认，不阻断发起）
    const limits = await this.readSelectionLimits(authorId);

    const created = await this.dataSource.transaction(async (manager) => {
      // 2. 归属校验 + 悲观锁章节行（读权威正文做范围校验；selection_text 不作生成输入）
      const chapter = await assertOwnedChapter(manager, input.work_id, input.chapter_id, authorId, true);
      await assertWorkWritable(manager, input.work_id);

      // 3. 服务端重算选区校验（422 分支；上限取作者生效值）
      const { selectionHash, length } = validateSelection(input, chapter.document, limits);
      // 候选数按作者上限收敛：多要时不报错，取可用上限（实际产出由 Provider 决定）
      const candidates = clampSelectionCandidates(input.candidates, limits);
      const idempotencyKey = computeIdempotencyKey({
        chapterId: input.chapter_id,
        baseVersion: input.base_version,
        from: input.from,
        to: input.to,
        mode: input.mode,
        tone: input.tone,
        ratio: input.ratio,
        candidates,
        selectionHash
      });

      // 4. 幂等：命中既有任务直接返回（不新建）
      const existing = await manager.getRepository(AiTaskEntity).findOneBy({ idempotency_key: idempotencyKey });
      if (existing) return { taskId: existing.id, created: false };

      // 5. 基准版本校验：不在服务端自动换版本重试
      if (chapter.version !== input.base_version) {
        throw businessError(409, SELECTION_ERROR.CHAPTER_VERSION_CONFLICT, {
          current_version: chapter.version,
          base_version: input.base_version
        });
      }

      // 6. 同章节并发：已有 queued/running 的选区任务 → 409 TASK_RUNNING（不放行排队，避免候选串版本）
      const running = await manager.getRepository(AiTaskEntity).createQueryBuilder('task')
        .where('task.chapter_id = :chapterId', { chapterId: input.chapter_id })
        .andWhere('task.scope = :scope', { scope: 'editor' })
        .andWhere('task.status IN (:...statuses)', { statuses: ['queued', 'running'] })
        .getOne();
      if (running) {
        throw businessError(409, SELECTION_ERROR.TASK_RUNNING, { task_id: running.id, status: running.status });
      }

      // 7. 建任务：input_summary 只存参数摘要，禁止存选区原文（§8.1）
      const task = manager.getRepository(AiTaskEntity).create();
      task.id = randomUUID();
      task.idempotency_key = idempotencyKey;
      task.work_id = input.work_id;
      task.chapter_id = input.chapter_id;
      task.scope = 'editor';
      task.tool = SELECTION_TOOL;
      task.agent_id = null;
      task.channel = null;
      task.input_summary = {
        mode: input.mode,
        from: input.from,
        to: input.to,
        length,
        tone: input.tone ?? null,
        ratio: input.ratio ?? null,
        candidates
      };
      task.base_version = input.base_version;
      task.status = 'queued';
      task.event_seq = 0;
      task.result_revision_set_id = null;
      task.error = null;
      task.attempts = 0;
      task.created_by = authorId;
      await manager.save(task);

      await appendSelectionEvent(manager, task, 'queued', {
        tool: SELECTION_TOOL,
        scope: 'editor',
        base_version: task.base_version
      });

      await this.auditService.record(authorId, 'ai_task_create', 'ai_task', task.id, {
        chapter_id: input.chapter_id,
        tool: SELECTION_TOOL,
        scope: 'editor',
        base_version: input.base_version,
        client_request_id: input.client_request_id
      }, input.work_id);

      return { taskId: task.id, created: true };
    });

    // 8. 事务提交后入队；入队失败只记日志（任务保留 queued，可恢复）
    if (created.created) {
      await this.queue.enqueue(created.taskId).catch((error: unknown) => {
        this.logger.warn(`选区任务入队失败（任务保留 queued）：${String((error as Error)?.message ?? error)}`);
      });
    }
    return { task_id: created.taskId, created: created.created };
  }

  // ══════════════════════════ T19 快照 ══════════════════════════

  /** 任务快照（含已产候选；GET 端点 200） */
  async getSnapshot(
    authorId: string,
    taskId: string
  ): Promise<{ task_id: string; status: string; chapter_id: string | null; base_version: number; result_revision_set_id: string | null; candidates: Candidate[] }> {
    return this.dataSource.transaction(async (manager) => {
      const task = await assertOwnedSelectionTask(manager, taskId, authorId);
      const candidates = await listCandidates(manager, task.id);
      return {
        task_id: task.id,
        status: task.status,
        chapter_id: task.chapter_id,
        base_version: task.base_version,
        result_revision_set_id: task.result_revision_set_id,
        candidates
      };
    });
  }

  // ══════════════════════════ T20 接受事务 ══════════════════════════

  /**
   * 接受候选（§四 接受事务）。
   * 阶段一（事务内）：章节/任务悲观锁（章节先行）+ 状态与版本校验 + 候选归属校验
   * + **CAS 抢占消费**（`UPDATE ... WHERE consumed_at IS NULL`）+ 物化 revision_set + 回填 result_revision_set_id。
   * 阶段二：复用 M2 resolveOperation 的 `ai_set && accept` 分支写正文（该方法内部自开事务，
   * 且对 opIndex 幂等——重复调用不会二次写正文）。
   * 阶段三：审计 ai_revision_accepted（detail 只记 task_id/mode/chars，不含正文与生成文本）。
   * 幂等（D-3 B2）：`ai_tasks.consumed_at` 只允许 NULL → 非空一次；已消费的重复请求
   * （同候选同 base_version）返回 200 回放，不再写 revision_set 或正文。
   */
  async acceptCandidate(
    authorId: string,
    taskId: string,
    candidateId: string,
    input: { base_version: number }
  ): Promise<{ revision_set_id: string; chapter_version: number }> {
    // ── 阶段一：校验 + CAS 消费 + 物化 ──
    const phase1 = await this.dataSource.transaction(async (manager) => {
      // 锁序（D-3 B1，§四 接受事务）：先锁章节、再锁任务。
      // 章节定位信息来自任务行，故先无锁读任务取 work_id/chapter_id（只定位，不作状态判定），
      // 锁到章节后加锁重读任务；后续状态校验/候选归属/物化/回填一律基于加锁后的任务行。
      const located = await assertOwnedSelectionTask(manager, taskId, authorId);
      const chapter = await assertOwnedChapter(manager, located.work_id!, located.chapter_id!, authorId, true);
      const task = await assertOwnedSelectionTask(manager, taskId, authorId, true);
      const workId = task.work_id!;
      const chapterId = task.chapter_id!;
      await assertWorkWritable(manager, workId);

      if (task.status === 'cancelled') {
        throw businessError(409, SELECTION_ERROR.TASK_CANCELLED, { task_id: task.id });
      }

      // 候选归属与状态校验：候选必须属于该任务（§3.2 规则 2）
      const candidate = await this.findCandidate(manager, task, candidateId);
      if (!candidate) {
        throw businessError(404, SELECTION_ERROR.CANDIDATE_NOT_FOUND, {
          candidate_id: candidateId, task_id: task.id
        });
      }

      // 已消费判定（D-3 B2，先于版本校验，否则版本已推进时会被误判为版本冲突）：
      // 消费态以 `ai_tasks.consumed_at` 为准，不再反查 revision_sets。
      // - 同 candidate_id + 同 base_version → 200 回放（§1.3.2.1，不二次写正文）
      // - 同 candidate_id + 不同 base_version → 409 CANDIDATE_ALREADY_CONSUMED
      // - 不同候选或非 accept 消费 → 409 CANDIDATE_ALREADY_CONSUMED（任务级单次消费）
      if (task.consumed_at) {
        const consumed = await this.findConsumedRevisionSet(manager, task);
        return this.replayConsumed({
          task, set: consumed, candidateId, candidateText: candidate.text,
          baseVersion: input.base_version, chapterVersion: chapter.version, workId, chapterId
        });
      }

      // 版本校验：不自动换版本重试（§5.5）
      if (chapter.version !== input.base_version) {
        throw businessError(409, SELECTION_ERROR.CHAPTER_VERSION_CONFLICT, {
          current_version: chapter.version,
          base_version: input.base_version
        });
      }

      // D-3 B2：CAS 抢占消费（chapter → task 锁序内仍保留 WHERE consumed_at IS NULL，
      // 防御漏锁/未来并发路径；0 行表示已被其它请求消费 → 回放或 409）
      const consumedAt = await this.casConsume(manager, task.id, 'accept');
      if (!consumedAt) {
        const current = await assertOwnedSelectionTask(manager, taskId, authorId);
        const consumed = await this.findConsumedRevisionSet(manager, current);
        return this.replayConsumed({
          task: current, set: consumed, candidateId, candidateText: candidate.text,
          baseVersion: input.base_version, chapterVersion: chapter.version, workId, chapterId
        });
      }
      task.consumed_at = consumedAt;
      task.consume_action = 'accept';

      // 物化修订集（惰性：只在接受时落地，避免为「看一下」付写库成本）
      const step = toStep(candidate.kind, candidate.from, candidate.to, candidate.text);
      const revisionSet = manager.getRepository(RevisionSetEntity).create();
      revisionSet.id = randomUUID();
      revisionSet.chapter_id = chapter.id;
      revisionSet.base_version = input.base_version;
      revisionSet.actor_type = 'ai';
      revisionSet.actor_id = task.id;
      revisionSet.operations = [{ index: 0, step, status: 'pending', candidate_id: candidateId }];
      revisionSet.status = 'pending';
      revisionSet.ai_set = true;
      await manager.save(revisionSet);

      // 回填结果修订集（§四：UPDATE ai_tasks SET result_revision_set_id）
      task.result_revision_set_id = revisionSet.id;
      await manager.save(task);

      // 审计留痕先写：§四的 ai_revision_accepted 记录「AI 接受」动作本身，
      // 与 M2 的 revision_accept 记录「修订集条目被接受」职责不同
      await this.auditService.record(authorId, 'ai_revision_accepted', 'revision_set', revisionSet.id, {
        task_id: taskId,
        candidate_id: candidateId,
        mode: (task.input_summary.mode as string | undefined) ?? null,
        chars: candidate.text.length,
        chapter_id: chapter.id,
        base_version: input.base_version
      }, workId);

      return {
        revisionSetId: revisionSet.id,
        chapterVersion: chapter.version,
        workId,
        chapterId,
        mode: (task.input_summary.mode as string | undefined) ?? null,
        chars: candidate.text.length,
        reused: false
      };
    });

    // ── 阶段二：复用 M2 的 ai_set && accept 分支写正文（不新开第二条写正文路径）──
    // 该方法内部自开事务、且对 opIndex 幂等（已 accepted 直接返回），因此首次与幂等复用都可安全调用。
    await this.revisionService.resolveOperation(authorId, phase1.workId, phase1.revisionSetId, 0, 'accept');
    const chapterNow = await this.dataSource.getRepository(ChapterEntity).findOneBy({ id: phase1.chapterId });

    return {
      revision_set_id: phase1.revisionSetId,
      chapter_version: chapterNow?.version ?? phase1.chapterVersion + (phase1.reused ? 0 : 1)
    };
  }

  // ══════════════════════════ 拒绝（零写入） ══════════════════════════

  /** 拒绝候选（§3.3）：仅校验归属，零写入（不写事件/修订集/正文/审计），可重复调用 */
  async rejectCandidate(authorId: string, taskId: string, candidateId: string): Promise<{ rejected: boolean }> {
    // 只读事务做归属与候选存在性校验，不做任何写入
    await this.dataSource.transaction(async (manager) => {
      const task = await assertOwnedSelectionTask(manager, taskId, authorId);
      const candidate = await this.findCandidate(manager, task, candidateId);
      if (!candidate) {
        throw businessError(404, SELECTION_ERROR.CANDIDATE_NOT_FOUND, {
          candidate_id: candidateId, task_id: task.id
        });
      }
    });
    // 零写入：不建修订集、不写正文、不写审计
    return { rejected: true };
  }

  // ══════════════════════════ 取消 ══════════════════════════

  /** 取消任务（§3.3）：置 cancelled + 写 cancelled 事件 + 出队；幂等 */
  async cancelTask(
    authorId: string,
    taskId: string
  ): Promise<{ task_id: string; status: string }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const task = await assertOwnedSelectionTask(manager, taskId, authorId, true);
      if (task.status !== 'cancelled') {
        task.status = 'cancelled';
        await manager.save(task);
        await appendSelectionEvent(manager, task, 'cancelled', { reason: 'user' });
      }
      return task;
    });
    await this.queue.remove(result.id).catch((error: unknown) => {
      this.logger.warn(`选区任务出队失败（忽略）：${String((error as Error)?.message ?? error)}`);
    });
    return { task_id: result.id, status: result.status };
  }

  // ══════════════════════════ SSE ══════════════════════════

  /**
   * SSE 进度推送：复用 M3a 的事件总线与归属校验（GET .../events，支持 Last-Event-ID / after_seq）。
   * 归属校验先做一次选区任务校验（scope='editor'），再把 SSE 细节委托给 M3a 的 AiTaskSseService。
   */
  async streamEvents(params: {
    authorId: string;
    taskId: string;
    workId: string;
    request: Request;
    response: Response;
    lastEventId?: string | null;
    since?: number;
  }): Promise<void> {
    const task = await this.dataSource.transaction(async (manager) =>
      assertOwnedSelectionTask(manager, params.taskId, params.authorId)
    );
    // 归属校验已在上面完成（任务 → 作品 → 作者）；此处传入真实 work_id，
    // 供 M3a SSE 服务的归属校验复用（空字符串会恒 404）
    const workId = task.work_id ?? params.workId;
    const lastEventId = params.lastEventId ?? null;
    const since = params.since;
    await this.sseService.handleEvents(
      since === undefined
        ? { authorId: params.authorId, workId, taskId: params.taskId, request: params.request, response: params.response, lastEventId }
        : { authorId: params.authorId, workId, taskId: params.taskId, request: params.request, response: params.response, lastEventId, since }
    );
  }

  // ── 私有辅助 ──

  /** 读取任务内候选事件（candidate_id 局部唯一索引保证一候选一行） */
  private async findCandidate(manager: EntityManager, task: AiTaskEntity, candidateId: string): Promise<Candidate | null> {
    const event = await manager.getRepository(AiTaskEventEntity).createQueryBuilder('event')
      .where('event.task_id = :taskId', { taskId: task.id })
      .andWhere('event.type = :type', { type: 'candidate' })
      .andWhere('event.candidate_id = :candidateId', { candidateId })
      .getOne();
    return toCandidate(event);
  }

  /** 读取任务已消费的结果修订集（D-3 B2：只按 result_revision_set_id 定位，不反查 operations） */
  private async findConsumedRevisionSet(
    manager: EntityManager,
    task: AiTaskEntity
  ): Promise<RevisionSetEntity | null> {
    if (!task.result_revision_set_id) return null;
    return manager.getRepository(RevisionSetEntity).findOneBy({ id: task.result_revision_set_id });
  }

  /** 结果修订集物化时的候选 id（operation[0].candidate_id；旧数据缺失为 null） */
  private consumedCandidateId(set: RevisionSetEntity | null): string | null {
    const first = set?.operations[0] as { candidate_id?: string } | undefined;
    return first?.candidate_id ?? null;
  }

  /**
   * D-3 B2 消费 CAS：同一 ai_tasks 行的 consumed_at 只允许从 NULL 转换一次。
   * 返回写入的 consumed_at；返回 null 表示 0 行命中（已被其它请求消费）。
   * 调用方已在 chapter → task 锁序内，仍保留条件更新防御漏锁路径（卷 ED3 §2.3）。
   */
  private async casConsume(
    manager: EntityManager,
    taskId: string,
    action: 'accept' | 'dismiss' | 'reject_via_panel'
  ): Promise<Date | null> {
    // 用 QueryBuilder 而非 raw query：PostgreSQL 的 UPDATE 返回值形态不一致，
    // 且 UpdateResult.affected 是稳定的「本次是否赢得消费权」判据。
    const consumedAt = new Date();
    const result = await manager
      .createQueryBuilder()
      .update(AiTaskEntity)
      .set({ consumed_at: consumedAt, consume_action: action })
      .where('id = :taskId', { taskId })
      .andWhere('consumed_at IS NULL')
      .execute();
    if (!result.affected) return null;
    return consumedAt;
  }

  /**
   * 已消费任务的重放/冲突裁决（§1.3.2.1）：
   * - 同候选 + 同 base_version 且 consume_action=accept → 200 回放首次结果（不再写正文）
   * - 同候选 + 不同 base_version → 409 CANDIDATE_ALREADY_CONSUMED（带首次基准版本）
   * - 其它已消费（不同候选 / dismiss / reject_via_panel）→ 409 CANDIDATE_ALREADY_CONSUMED
   */
  private replayConsumed(params: {
    task: AiTaskEntity;
    set: RevisionSetEntity | null;
    candidateId: string;
    candidateText: string;
    baseVersion: number;
    chapterVersion: number;
    workId: string;
    chapterId: string;
  }): {
    revisionSetId: string;
    chapterVersion: number;
    workId: string;
    chapterId: string;
    mode: string | null;
    chars: number;
    reused: boolean;
  } {
    const { task, set, candidateId, candidateText, baseVersion, chapterVersion } = params;
    if (task.consume_action === 'accept' && set && this.consumedCandidateId(set) === candidateId) {
      if (set.base_version !== baseVersion) {
        throw businessError(409, SELECTION_ERROR.CANDIDATE_ALREADY_CONSUMED, {
          candidate_id: candidateId,
          revision_set_id: set.id,
          consumed_base_version: set.base_version,
          current_version: chapterVersion
        });
      }
      return {
        revisionSetId: set.id,
        chapterVersion,
        workId: params.workId,
        chapterId: params.chapterId,
        mode: (task.input_summary.mode as string | undefined) ?? null,
        chars: candidateText.length,
        reused: true
      };
    }
    throw businessError(409, SELECTION_ERROR.CANDIDATE_ALREADY_CONSUMED, {
      candidate_id: candidateId,
      task_id: task.id,
      consume_action: task.consume_action,
      revision_set_id: set?.id ?? task.result_revision_set_id,
      current_version: chapterVersion
    });
  }
}
