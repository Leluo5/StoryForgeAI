import { Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env';
import { AiTaskSseService } from '../ai/ai-task.sse';
import { AI_TASK_QUEUE_NAME } from '../ai/ai-task.queue';
import { KNOWLEDGE_JOBS_QUEUE_NAME } from '../knowledge/jobs.queue';
import { COLLAB_ARCHIVE_QUEUE_NAME } from '../collab/collab-archive.queue';
import { AGENT_TASK_TURN_QUEUE_NAME } from '../agent-task/agent-task-turn.queue';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { httpMetrics, type HttpMetricsSnapshot } from './http-metrics';

// M6 T05 · 上线观测四类指标的数据来源（设计 02 §三）；R-1 起另经 /ops/metrics/prometheus 以文本格式暴露
//   1. 队列积压   BullMQ getJobCounts（ai-task / agent-task-turn / knowledge-jobs / collab-archive）
//   2. 任务失败率 ai_tasks 近 24h failed / (succeeded + failed)
//   3. 生成 P95   ai_task_events 中 running→succeeded 的端到端耗时（近 24h）
//   4. SSE 断连   AiTaskSseService 进程内计数（并打 sse_disconnect 日志派生）
// 首版只保证「有来源、可查询」，不做面板（O7）；指标读取失败降级为 null，不阻断服务。
// 07 T5.1 另加 collab 段（协作治理指标），见 OpsCollabMetrics。
export interface OpsMetrics {
  generated_at: string;
  queue: Record<string, Record<string, number> | { error: string }>;
  tasks: {
    window_hours: number;
    finished: number;
    failed: number;
    failure_rate: number | null;
    generation_p95_ms: number | null;
    generation_samples: number;
    /** 任务统计读取失败时为错误信息（此时各计数为 0、failure_rate / p95 为 null）；正常时省略 */
    error?: string;
  };
  sse: { open: number; opened: number; closed: number };
  collab: OpsCollabMetrics;
}

export interface OpsCollabDayBucket {
  /** UTC 日期 YYYY-MM-DD */
  day: string;
  count: number;
}

/**
 * 07 T5.1 · 协作治理指标（灰度计划 §五「版本冲突率」的可算口径）。
 * 每个指标独立降级：某来源读取失败 → 该指标为 null 并记入 errors（collab:<指标>），端点不 5xx。
 */
export interface OpsCollabMetrics {
  /** 进程启动时间（ISO）——conflict_409 / saves_since_start / conflict_rate 的公共窗口起点，重启归零 */
  window_started_at: string;
  /** 窗口内保存接口返回 409 的次数（进程内 HTTP 计数）；同一路由的 409 还含幂等键复用冲突与 CAS 失败，口径略偏大 */
  conflict_409: number;
  /** 窗口内 chapter_changes 新增行数 */
  saves_since_start: number | null;
  /** conflict_409 / saves_since_start；分母为 0 或读取失败时 null */
  conflict_rate: number | null;
  /** 近 24h chapter_changes 新增行数——Prometheus 记录规则用它算真正的 24h 冲突率 */
  saves_24h: number | null;
  /** 近 7 个 UTC 日（含当日）的 audit_logs 新增行数，按日补零 */
  audit_daily: OpsCollabDayBucket[] | null;
  /** notifications 未读总数（read_at 为空） */
  notifications_unread: number | null;
  /**
   * 运行态开关系统视角告警数（与 GET /runtime-flags/effective 同一构建函数，不带作者上下文）。
   * 含 env 派生的提示性告警（敏感开关开启、无前端开关的能力键开启），这两类在总开关关闭时也会出现、随 env 取值变化；
   * 半边开启、非法行与 force-env 只在开启态出现。
   */
  runtime_flag_warnings: number | null;
  /** 读取失败的来源（collab:<指标>），与 Prometheus 的 metrics_source_error 一一对应；正常时为空 */
  errors: string[];
}

/** 进程启动时间的来源；默认取 Node 进程 uptime，测试可注入固定值 */
export type ProcessStartProvider = () => Date;

const WINDOW_HOURS = 24;
const HOUR_MS = 3_600_000;
/** audit_daily 的桶数：当日 + 前 6 个 UTC 日 */
const AUDIT_DAILY_DAYS = 7;
const COLLAB_SOURCE = 'collab';
/** 保存冲突所在路由的 Express 模式（chapter-save.controller：works/:workId/chapters/:chapterId + POST changes） */
const CHAPTER_CHANGES_ROUTE = '/api/v1/works/:workId/chapters/:chapterId/changes';
const OBSERVED_QUEUES = [
  AI_TASK_QUEUE_NAME,
  AGENT_TASK_TURN_QUEUE_NAME,
  KNOWLEDGE_JOBS_QUEUE_NAME,
  COLLAB_ARCHIVE_QUEUE_NAME
] as const;

function defaultProcessStart(): Date {
  return new Date(Date.now() - process.uptime() * 1000);
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** UTC 日期字符串加减天数（day 为 YYYY-MM-DD） */
function addUtcDays(day: string, offset: number): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  return utcDay(new Date(Date.UTC(year, month - 1, date + offset)));
}

@Injectable()
export class OpsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AiTaskSseService) private readonly sse: AiTaskSseService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService,
    @Optional() private readonly processStartedAt: ProcessStartProvider = defaultProcessStart
  ) {}

  /** 就绪：数据库可查 + Redis 可 ping；任一失败 → 503（Compose healthcheck 依赖） */
  async readiness(): Promise<{ status: 'ready'; checks: { db: boolean; redis: boolean } }> {
    const checks = { db: false, redis: false };
    try {
      await this.dataSource.query('SELECT 1');
      checks.db = true;
    } catch {
      checks.db = false;
    }
    checks.redis = await this.pingRedis();
    if (!checks.db || !checks.redis) {
      throw new ServiceUnavailableException({
        code: 'NOT_READY',
        message: '服务未就绪',
        details: checks
      });
    }
    return { status: 'ready', checks };
  }

  /** http 为调用时的进程内 HTTP 计数快照（collab.conflict_409 取自这里）；默认由单例注册表读取 */
  async metrics(http: HttpMetricsSnapshot = httpMetrics.snapshot()): Promise<OpsMetrics> {
    const [queue, tasks, collab] = await Promise.all([
      this.queueCounts(),
      this.taskStats(),
      this.collabMetrics(http)
    ]);
    return {
      generated_at: new Date().toISOString(),
      queue,
      tasks,
      sse: this.sse.stats(),
      collab
    };
  }

  // ── Redis 就绪探测（短超时、不重连，避免 healthcheck 拖住事件循环） ──

  private async pingRedis(): Promise<boolean> {
    const client = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1_000,
      retryStrategy: () => null
    });
    // 连接失败由下方 catch 处理；挂空监听避免 ioredis 打 Unhandled error event 噪声
    client.on('error', () => undefined);
    try {
      await client.connect();
      return (await client.ping()) === 'PONG';
    } catch {
      return false;
    } finally {
      client.disconnect();
    }
  }

  // ── 1. 队列积压 ──

  private async queueCounts(): Promise<OpsMetrics['queue']> {
    const result: OpsMetrics['queue'] = {};
    for (const name of OBSERVED_QUEUES) {
      const queue = new Queue(name, {
        connection: { url: env.REDIS_URL, maxRetriesPerRequest: 1 }
      });
      try {
        result[name] = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
      } catch (error) {
        result[name] = { error: error instanceof Error ? error.message : String(error) };
      } finally {
        await queue.close().catch(() => undefined);
      }
    }
    return result;
  }

  // ── 2/3. 失败率与生成 P95（近 24h） ──

  private async taskStats(): Promise<OpsMetrics['tasks']> {
    const empty: OpsMetrics['tasks'] = {
      window_hours: WINDOW_HOURS,
      finished: 0,
      failed: 0,
      failure_rate: null,
      generation_p95_ms: null,
      generation_samples: 0
    };
    try {
      const rows: Array<{ finished: number | string; failed: number | string }> = await this.dataSource.query(
        `SELECT
           count(*) FILTER (WHERE status IN ('succeeded', 'failed'))::int AS finished,
           count(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM ai_tasks
         WHERE updated_at >= now() - ($1 || ' hours')::interval`,
        [WINDOW_HOURS]
      );
      const finished = Number(rows[0]?.finished ?? 0);
      const failed = Number(rows[0]?.failed ?? 0);

      // 生成耗时：running → succeeded 的事件时间差（不含排队等待，P95 取近 24h 成功任务）
      const spanRows: Array<{ p95_ms: number | string | null; samples: number | string }> =
        await this.dataSource.query(
          `WITH spans AS (
             SELECT task_id,
                    MIN(created_at) FILTER (WHERE type = 'running') AS started_at,
                    MIN(created_at) FILTER (WHERE type = 'succeeded') AS finished_at
             FROM ai_task_events
             WHERE created_at >= now() - ($1 || ' hours')::interval
             GROUP BY task_id
           )
           SELECT percentile_cont(0.95) WITHIN GROUP (
                    ORDER BY EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000
                  ) AS p95_ms,
                  count(*)::int AS samples
           FROM spans
           WHERE started_at IS NOT NULL AND finished_at IS NOT NULL AND finished_at >= started_at`,
          [WINDOW_HOURS]
        );
      const p95 = spanRows[0]?.p95_ms;

      return {
        window_hours: WINDOW_HOURS,
        finished,
        failed,
        failure_rate: finished > 0 ? Number((failed / finished).toFixed(4)) : null,
        generation_p95_ms: p95 === null || p95 === undefined ? null : Math.round(Number(p95)),
        generation_samples: Number(spanRows[0]?.samples ?? 0)
      };
    } catch (error) {
      return { ...empty, error: error instanceof Error ? error.message : String(error) };
    }
  }

  // ── 07 T5.1 · 协作治理指标 ──
  // 保存冲突（409 VERSION_CONFLICT）在写 chapter_changes 之前抛出、不落任何表，只有进程内 HTTP 计数器有，
  // 所以 JSON 里的 conflict_rate 只能取「进程启动至今」的同窗口径：分子分母同一窗口、重启一起归零。
  // 真正的近 24h 比率不在这里算，由 Prometheus 记录规则用 saves_24h 与冲突计数的 24h 增量得出。
  // 四个来源顺序读取、各自降级：顺序固定保证 errors 的顺序稳定；错误原文不进响应。

  private async collabMetrics(http: HttpMetricsSnapshot): Promise<OpsCollabMetrics> {
    const errors: string[] = [];
    const startedAt = this.processStartedAt();
    const conflict409 = http.requests
      .filter((entry) => entry.method === 'POST' && entry.route === CHAPTER_CHANGES_ROUTE && entry.status === 409)
      .reduce((total, entry) => total + entry.count, 0);

    const saves = await this.collabSource(errors, 'saves', () => this.saveCounts(startedAt));
    const auditDaily = await this.collabSource(errors, 'audit_daily', () => this.auditDaily());
    const unread = await this.collabSource(errors, 'notifications_unread', async () => {
      const rows: Array<{ count: number | string }> = await this.dataSource.query(
        `SELECT count(*)::int AS count
           FROM notifications
          WHERE read_at IS NULL`
      );
      return Number(rows[0]?.count ?? 0);
    });
    const flagWarnings = await this.collabSource(errors, 'runtime_flag_warnings', () =>
      this.runtimeFlags.countWarningsForSystem()
    );

    const sinceStart = saves?.since_start ?? null;
    return {
      window_started_at: startedAt.toISOString(),
      conflict_409: conflict409,
      saves_since_start: sinceStart,
      conflict_rate:
        sinceStart !== null && sinceStart > 0 ? Number((conflict409 / sinceStart).toFixed(4)) : null,
      saves_24h: saves?.last_window ?? null,
      audit_daily: auditDaily,
      notifications_unread: unread,
      runtime_flag_warnings: flagWarnings,
      errors
    };
  }

  /** 单一来源：读取失败 → null 并登记 collab:<指标>，不影响其余来源 */
  private async collabSource<T>(errors: string[], metric: string, read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch {
      errors.push(`${COLLAB_SOURCE}:${metric}`);
      return null;
    }
  }

  /** chapter_changes 行数：进程启动至今 / 近 24h。一次查询两个计数，下界取两者更早者（走 created_at 索引） */
  private async saveCounts(startedAt: Date): Promise<{ since_start: number; last_window: number }> {
    const windowStart = new Date(Date.now() - WINDOW_HOURS * HOUR_MS);
    const rows: Array<{ since_start: number | string; last_window: number | string }> =
      await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE created_at >= $1)::int AS since_start,
                count(*) FILTER (WHERE created_at >= $2)::int AS last_window
           FROM chapter_changes
          WHERE created_at >= $3`,
        [
          startedAt.toISOString(),
          windowStart.toISOString(),
          (startedAt < windowStart ? startedAt : windowStart).toISOString()
        ]
      );
    return {
      since_start: Number(rows[0]?.since_start ?? 0),
      last_window: Number(rows[0]?.last_window ?? 0)
    };
  }

  /**
   * 近 7 个 UTC 日（含当日）的审计新增行数，缺的日子补零。
   * 「当日」取数据库时钟：JS 与库若跨日不一致，桶边界与分组会对不上。
   */
  private async auditDaily(): Promise<OpsCollabDayBucket[]> {
    const todayRows: Array<{ today: string }> = await this.dataSource.query(
      `SELECT to_char(date_trunc($1, now() AT TIME ZONE $2), $3) AS today`,
      ['day', 'UTC', 'YYYY-MM-DD']
    );
    const today = todayRows[0]?.today ?? utcDay(new Date());
    const firstDay = addUtcDays(today, -(AUDIT_DAILY_DAYS - 1));
    const days = Array.from({ length: AUDIT_DAILY_DAYS }, (_, index) => addUtcDays(firstDay, index));
    const rows: Array<{ day: string; count: number | string }> = await this.dataSource.query(
      `SELECT to_char(date_trunc($1, created_at AT TIME ZONE $2), $3) AS day, count(*)::int AS count
         FROM audit_logs
        WHERE created_at >= $4
        GROUP BY 1`,
      ['day', 'UTC', 'YYYY-MM-DD', `${firstDay}T00:00:00.000Z`]
    );
    const counted = new Map(rows.map((row) => [String(row.day), Number(row.count)]));
    return days.map((day) => ({ day, count: counted.get(day) ?? 0 }));
  }
}
