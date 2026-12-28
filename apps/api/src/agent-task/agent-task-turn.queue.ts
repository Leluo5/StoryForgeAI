import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { env } from '../config/env';

export const AGENT_TASK_TURN_QUEUE_NAME = 'agent-task-turn';
export const AGENT_TASK_TURN_QUEUE = Symbol('AGENT_TASK_TURN_QUEUE');

export interface AgentTaskTurnJobData {
  sessionId: string;
  turnNo: number;
}

/** 轮次入队端口（会话服务只依赖端口，便于单测替换） */
export interface AgentTaskTurnQueuePort {
  enqueue(data: AgentTaskTurnJobData): Promise<void>;
}

/**
 * 浮窗轮次独立队列（P1-5）。
 * - 与旧 ai-task 队列隔离；轮次入队后独立于客户端连接执行（关闭浮窗照常完成）；
 * - jobId = `${sessionId}:${turnNo}` 保证同轮幂等去重；
 * - 并发上限由消费者复用 env.AI_TASK_QUEUE_CONCURRENCY（见 AgentTaskTurnProcessor.createWorker）。
 */
@Injectable()
export class AgentTaskTurnQueue implements AgentTaskTurnQueuePort, OnModuleDestroy {
  private readonly queue: Queue;

  constructor() {
    this.queue = new Queue(AGENT_TASK_TURN_QUEUE_NAME, {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
      defaultJobOptions: {
        removeOnComplete: 1000,
        removeOnFail: 1000,
        // 执行器内部已将平台/模型错误落库为 failed；若进程异常中断则按退避重试，幂等跳过终态消息
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 }
      }
    });
  }

  async enqueue(data: AgentTaskTurnJobData): Promise<void> {
    await this.queue.add('turn', data, { jobId: `${data.sessionId}:${data.turnNo}` });
  }

  /** 暴露原始 Queue（供测试/调试/Worker 同实例复用） */
  get raw(): Queue {
    return this.queue;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
