import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { env } from '../config/env';

// 06 域批次 5（T5.3）· AI 任务保留清理（只出脚本 / 定时入口，不接入请求路径）
// 策略（D-9）：
//   - ai_task_events 按「任务已终态且事件早于保留期」分批删除（每批 BATCH，避免长事务）
//   - 终态已消费任务按创建时间分批删除（仅 succeeded/failed/cancelled，排除 queued/running）
//   - 删除上限 perRun 防单次占用过久；0 或负数 → 本轮不执行
// 入口：脚本 `apps/api/src/ai/retention.script.ts`；定时调度由部署者用 cron 包裹，不内置。
export interface AiRetentionConfig {
  /** 事件保留天数（按任务创建时间，非事件时间，避免事件时间回填干扰） */
  eventRetentionDays: number;
  /** 终态任务保留天数（按任务创建时间） */
  taskRetentionDays: number;
  /** 单批删除行数（分批游标） */
  batchSize: number;
  /** 单轮最多删除行数（含事件 + 任务），0 或负数 = 不执行 */
  perRunLimit: number;
}

export function resolveAiRetentionConfig(source: typeof env = env): AiRetentionConfig {
  return {
    eventRetentionDays: Number(source.AI_TASK_EVENTS_RETENTION_DAYS ?? 90),
    taskRetentionDays: Number(source.AI_TASK_RETENTION_DAYS ?? 180),
    batchSize: Number(source.AI_RETENTION_BATCH_SIZE ?? 5000),
    perRunLimit: Number(source.AI_RETENTION_PER_RUN_LIMIT ?? 100_000)
  };
}

export interface AiRetentionResult {
  eventsDeleted: number;
  tasksDeleted: number;
  totalDeleted: number;
}

@Injectable()
export class AiTaskRetentionService {
  constructor(
    @InjectRepository(AiTaskEventEntity) private readonly events: Repository<AiTaskEventEntity>,
    @InjectRepository(AiTaskEntity) private readonly tasks: Repository<AiTaskEntity>,
    @Optional() private readonly configProvider: (source: typeof env) => AiRetentionConfig = resolveAiRetentionConfig
  ) {}

  async run(): Promise<AiRetentionResult> {
    const config = this.configProvider(env);
    if (config.perRunLimit <= 0) {
      return { eventsDeleted: 0, tasksDeleted: 0, totalDeleted: 0 };
    }
    const now = new Date();
    const taskCutoff = new Date(now.getTime() - config.taskRetentionDays * 86_400_000);
    const eventCutoff = new Date(now.getTime() - config.eventRetentionDays * 86_400_000);
    let eventsDeleted = 0;
    let tasksDeleted = 0;

    // 分批：查终态任务 id → 删其事件（避免 FK 悬挂）→ 删任务本身；批次不足 batchSize 即收口
    const terminalStatuses = ['succeeded', 'failed', 'cancelled'];
    for (;;) {
      if (eventsDeleted + tasksDeleted >= config.perRunLimit) break;
      const ids = await this.tasks
        .createQueryBuilder('task')
        .select('task.id', 'id')
        .where('task.status IN (:...statuses)', { statuses: terminalStatuses })
        .andWhere('task.created_at <= :cutoff', { cutoff: taskCutoff })
        .limit(config.batchSize)
        .getRawMany<{ id: string }>();
      const batchIds = ids.map((row) => row.id);
      if (batchIds.length === 0) break;

      const eventResult = await this.events
        .createQueryBuilder()
        .delete()
        .where('task_id IN (:...ids)', { ids: batchIds })
        .andWhere('created_at <= :eventCutoff', { eventCutoff })
        .execute();
      eventsDeleted += eventResult.affected ?? 0;

      const taskResult = await this.tasks
        .createQueryBuilder()
        .delete()
        .where('id IN (:...ids)', { ids: batchIds })
        .andWhere('status IN (:...statuses)', { statuses: terminalStatuses })
        .execute();
      tasksDeleted += taskResult.affected ?? 0;

      if (batchIds.length < config.batchSize) break;
    }

    return { eventsDeleted, tasksDeleted, totalDeleted: eventsDeleted + tasksDeleted };
  }

  /** 幂等重跑友好：无状态、无锁，重复调用只会命中已删空的行（删除 0 行即退出） */
  async runIdempotent(): Promise<AiRetentionResult> {
    return this.run();
  }
}
