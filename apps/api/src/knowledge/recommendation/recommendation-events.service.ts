// M-Rec-1 T01 推荐行为事件存储
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §三/§五、03-任务规划.md T01/G0
// 职责：批量落库 impress/cite/add_gen/open/dismiss；读取近 24h 正反馈与 7 天 dismiss 屏蔽。
// 边界：不校验作品归属（T04 控制器负责），不出路由；全部方法 fail-open，事件丢失不阻断引用主路径（D10）。

import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, MoreThanOrEqual } from 'typeorm';
import type { RecommendEvent } from '@storyforge/contracts';
import {
  RECOMMEND_DISMISS_WINDOW_DAYS,
  RECOMMEND_PENALTY_WINDOW_HOURS
} from '@storyforge/contracts';
import { RecommendationEventEntity } from '../../database/recommendation-event.entity';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** 事件落库结果：degraded=true 表示存储不可用、本批丢弃（HTTP 仍成功） */
export interface RecommendationEventOutcome {
  recorded: number;
  rejected: number;
  degraded: boolean;
}

/** 打分用行为信号：近 24h 正反馈强降权、dismiss 7 天内屏蔽 */
export interface RecommendationSignals {
  recent_positive_ids: string[];
  blocked_ids: string[];
  degraded: boolean;
}

export function emptyRecommendationSignals(): RecommendationSignals {
  return { recent_positive_ids: [], blocked_ids: [], degraded: false };
}

@Injectable()
export class RecommendationEventsService {
  private readonly logger = new Logger(RecommendationEventsService.name);

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 批量写入行为事件（append-only）。
   * 任一条失败即整批按可丢处理：不抛错、不影响引用与生成主路径（D10）。
   */
  async record(
    authorId: string,
    workId: string,
    events: RecommendEvent[],
    requestId?: string
  ): Promise<RecommendationEventOutcome> {
    if (events.length === 0) return { recorded: 0, rejected: 0, degraded: false };

    const rows = events.map((event) => ({
      // 迁移 DDL 主键无 DEFAULT，显式生成
      id: randomUUID(),
      author_id: authorId,
      work_id: workId,
      entry_id: event.entry_id,
      event_type: event.type,
      chapter_id: event.chapter_id ?? null,
      request_id: requestId ?? null,
      position: event.position ?? null
    }));

    try {
      await this.dataSource.getRepository(RecommendationEventEntity).insert(rows);
      return { recorded: rows.length, rejected: 0, degraded: false };
    } catch (error) {
      this.logger.warn(
        `[recommendation-events] 事件写入失败，按可丢处理：${error instanceof Error ? error.message : String(error)}`
      );
      return { recorded: 0, rejected: rows.length, degraded: true };
    }
  }

  /**
   * 读取本作品行为信号（fail-open）。
   * - recent_positive_ids：近 24h cite/add_gen 的 entry，打分时强降权（×0.25–0.4）
   * - blocked_ids：近 7 天 dismiss 的 entry，直接不进候选
   * 行为库不可用时返回空信号 + degraded=true，推荐主路径继续（D02/D10）。
   */
  async loadSignals(
    authorId: string,
    workId: string,
    now: Date = new Date()
  ): Promise<RecommendationSignals> {
    const recentSince = new Date(
      now.getTime() - RECOMMEND_PENALTY_WINDOW_HOURS * MS_PER_HOUR
    );
    const dismissSince = new Date(
      now.getTime() - RECOMMEND_DISMISS_WINDOW_DAYS * MS_PER_DAY
    );

    try {
      const rows = await this.dataSource.getRepository(RecommendationEventEntity).find({
        where: {
          author_id: authorId,
          work_id: workId,
          created_at: MoreThanOrEqual(dismissSince)
        },
        select: { entry_id: true, event_type: true, created_at: true }
      });

      const recentPositive = new Set<string>();
      const blocked = new Set<string>();
      for (const row of rows) {
        if (row.event_type === 'dismiss') {
          blocked.add(row.entry_id);
          continue;
        }
        if (
          (row.event_type === 'cite' || row.event_type === 'add_gen') &&
          row.created_at.getTime() >= recentSince.getTime()
        ) {
          recentPositive.add(row.entry_id);
        }
      }

      return {
        recent_positive_ids: [...recentPositive],
        blocked_ids: [...blocked],
        degraded: false
      };
    } catch (error) {
      this.logger.warn(
        `[recommendation-events] 行为信号读取失败，按空信号继续：${error instanceof Error ? error.message : String(error)}`
      );
      return { ...emptyRecommendationSignals(), degraded: true };
    }
  }
}
