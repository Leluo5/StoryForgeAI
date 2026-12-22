import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { characterMapTaskSummarySchema, type CharacterMapTask, type CharacterMapTaskSummary } from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { AiTaskService } from '../ai/ai-task.service';

/** AI 建图工具标识（ai_tools 权威注册；建图仅基于已入库角色生成关系边） */
export const CHARACTER_MAP_TOOL = 'character_map_generate';

/** CHARACTER_MAP 开关关闭时两端点的错误码（控制器门禁抛出，404 不泄露能力细节） */
export const CHARACTER_MAP_DISABLED = 'CHARACTER_MAP_DISABLED';

/** 在途任务状态：同一作品同一时刻只允许一个（重复发起返回既有任务） */
const IN_FLIGHT_STATUSES = ['queued', 'running'] as const;

/**
 * M4-T8 AI 建图服务。
 * 职责：作者归属校验 → 创建 ai-task（scope='character_map'）→ 入队；
 * 建图进度经 ai-task SSE / getTask 查询获取。
 * 落点：character_relation（origin='ai'），不新建角色（缺失对端角色跳过该边）。
 * 幂等：同一作品同一时刻仅一个在途任务（键 `character_map:generate:{workId}:{attempt}`）；
 *       任务收尾（succeeded / failed / cancelled）后再次发起会新建任务并投递，支持「重新建图」。
 */
@Injectable()
export class CharacterMapService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AiTaskService) private readonly aiTaskService: AiTaskService
  ) {}

  /** 发起一次 AI 建图，返回 aiTaskId（在途任务复用，已完成/失败任务后再次发起为新任务）。 */
  async generate(authorId: string, workId: string): Promise<{ aiTaskId: string }> {
    await this.assertOwnedWork(authorId, workId);
    const inFlight = await this.findInFlightTask(workId);
    if (inFlight) return { aiTaskId: inFlight.id };

    const { task } = await this.aiTaskService.createCharacterMapTask(authorId, workId, {
      tool: CHARACTER_MAP_TOOL,
      inputSummary: { work_id: workId },
      idempotencyKey: await this.nextIdempotencyKey(workId)
    });
    return { aiTaskId: task.id };
  }

  /**
   * 查询建图任务状态（作品归属校验）。
   * 额外返回最近一次 succeeded 事件的统计（summary），进行中 / 失败 / 取消为 null，
   * 让轮询端不必依赖 SSE 也能拿到 relations_created / skipped。
   */
  async getTask(authorId: string, workId: string, taskId: string): Promise<CharacterMapTask> {
    await this.assertOwnedWork(authorId, workId);
    const { task } = await this.aiTaskService.getTask(authorId, workId, taskId);
    return { ...task, summary: await this.readSucceededSummary(taskId) };
  }

  /** 在途任务（queued / running）；同一作品只保留一个，避免并发重复建图 */
  private async findInFlightTask(workId: string): Promise<AiTaskEntity | null> {
    return this.dataSource.getRepository(AiTaskEntity).findOne({
      where: { work_id: workId, scope: 'character_map', status: In([...IN_FLIGHT_STATUSES]) },
      order: { created_at: 'DESC' }
    });
  }

  /**
   * 幂等键：`character_map:generate:{workId}:{attempt}`。
   * attempt = 该作品历史建图任务数，保证「收尾后再次发起」得到新键；
   * 在途重复发起已在 generate 前置拦截，因此不会因键变化产生并发任务。
   */
  private async nextIdempotencyKey(workId: string): Promise<string> {
    const attempt = await this.dataSource
      .getRepository(AiTaskEntity)
      .count({ where: { work_id: workId, scope: 'character_map' } });
    return `character_map:generate:${workId}:${attempt}`;
  }

  /** 最近一次 succeeded 事件 → 建图统计；事件缺失或结构不符时返回 null（不阻塞状态查询） */
  private async readSucceededSummary(taskId: string): Promise<CharacterMapTaskSummary | null> {
    const event = await this.dataSource.getRepository(AiTaskEventEntity).findOne({
      where: { task_id: taskId, type: 'succeeded' },
      order: { event_seq: 'DESC' }
    });
    if (!event) return null;
    // 事件 payload 含 tool 等公共字段，只取统计口径的六个键；
    // 批次 5 T5.1 的两个可选字段仅在 payload 里真实存在时透传（旧事件解析行为不变）
    const payload = event.payload ?? {};
    const parsed = characterMapTaskSummarySchema.safeParse({
      relations_considered: payload.relations_considered,
      relations_created: payload.relations_created,
      relations_skipped_missing_char: payload.relations_skipped_missing_char,
      relations_skipped_self: payload.relations_skipped_self,
      relations_skipped_dup: payload.relations_skipped_dup,
      relations_skipped_unknown_type: payload.relations_skipped_unknown_type,
      ...(payload.type_fallbacks !== undefined ? { type_fallbacks: payload.type_fallbacks } : {}),
      ...(typeof payload.input_truncated === 'boolean' ? { input_truncated: payload.input_truncated } : {})
    });
    return parsed.success ? parsed.data : null;
  }

  private async assertOwnedWork(authorId: string, workId: string): Promise<void> {
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }
}
