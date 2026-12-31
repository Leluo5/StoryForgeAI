import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env';
import { AiTaskSseService } from '../ai/ai-task.sse';
import { AI_TASK_QUEUE_NAME } from '../ai/ai-task.queue';
import { KNOWLEDGE_JOBS_QUEUE_NAME } from '../knowledge/jobs.queue';
import { COLLAB_ARCHIVE_QUEUE_NAME } from '../collab/collab-archive.queue';
import { AGENT_TASK_TURN_QUEUE_NAME } from '../agent-task/agent-task-turn.queue';

// M6 T05 · 上线观测四类指标的数据来源（设计 02 §三）；R-1 起另经 /ops/metrics/prometheus 以文本格式暴露
//   1. 队列积压   BullMQ getJobCounts（ai-task / agent-task-turn / knowledge-jobs / collab-archive）
//   2. 任务失败率 ai_tasks 近 24h failed / (succeeded + failed)
//   3. 生成 P95   ai_task_events 中 running→succeeded 的端到端耗时（近 24h）
//   4. SSE 断连   AiTaskSseService 进程内计数（并打 sse_disconnect 日志派生）
// 首版只保证「有来源、可查询」，不做面板（O7）；指标读取失败降级为 null，不阻断服务。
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
}

const WINDOW_HOURS = 24;
const OBSERVED_QUEUES = [
  AI_TASK_QUEUE_NAME,
  AGENT_TASK_TURN_QUEUE_NAME,
  KNOWLEDGE_JOBS_QUEUE_NAME,
  COLLAB_ARCHIVE_QUEUE_NAME
] as const;

@Injectable()
export class OpsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AiTaskSseService) private readonly sse: AiTaskSseService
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

  async metrics(): Promise<OpsMetrics> {
    const [queue, tasks] = await Promise.all([this.queueCounts(), this.taskStats()]);
    return {
      generated_at: new Date().toISOString(),
      queue,
      tasks,
      sse: this.sse.stats()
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
}
