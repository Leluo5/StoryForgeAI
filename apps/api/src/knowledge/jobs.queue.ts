// M3c-3 知识库 T12 作业队列（BullMQ `knowledge-jobs`）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §4.5、§2.2.7、§8.2
// 职责：BullMQ Queue 薄封装。幂等键去重与状态机在 processor/service（需查库），queue 只做投递。
import { Queue } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';

export const KNOWLEDGE_JOBS_QUEUE_NAME = 'knowledge-jobs';

// 队列投递抽象：processor/service 依赖此接口而非具体 BullMQ Queue，便于单测注入内存实现
export interface KnowledgeJobQueue {
  /**
   * 投递作业。authorId 为作者上下文快照（W28），可选：
   * 旧版本载荷不带该字段时 worker 回落到作业表 owner_id，再缺省则设置读取回落默认值。
   * options：退避重试配置（接口契约 §5.7.2「队列可重试（有界）」）；缺省沿用 M3c-3 行为。
   */
  add(jobId: string, authorId?: string, options?: KnowledgeJobQueueRetryOptions): Promise<void>;
  close(): Promise<void>;
}

/** 有界重试配置（仅 kb.* 库务 Job 使用；M3c-3 作业不传即保持原行为） */
export interface KnowledgeJobQueueRetryOptions {
  /** 总尝试次数（含首次） */
  attempts: number;
  /** 指数退避基数（毫秒） */
  backoffMs: number;
}

/**
 * 创建 BullMQ 作业队列。
 * @param connection BullMQ 连接参数（复用 ai-tasks 的 Redis 连接）
 */
export function createKnowledgeJobsQueue(connection: ConnectionOptions): KnowledgeJobQueue {
  const queue = new Queue(KNOWLEDGE_JOBS_QUEUE_NAME, { connection });
  return {
    async add(
      jobId: string,
      authorId?: string,
      options?: KnowledgeJobQueueRetryOptions
    ): Promise<void> {
      // 每个作业一条消息；jobId 作为 messageId 保证去重。
      // authorId 随载荷下发（老队列里没有该字段的消息仍可消费）。
      await queue.add(
        'knowledge-job',
        authorId ? { jobId, authorId } : { jobId },
        {
          jobId,
          removeOnComplete: 1000,
          removeOnFail: 1000,
          ...(options
            ? {
                attempts: options.attempts,
                backoff: { type: 'exponential', delay: options.backoffMs }
              }
            : {})
        }
      );
    },
    async close(): Promise<void> {
      await queue.close();
    }
  };
}
