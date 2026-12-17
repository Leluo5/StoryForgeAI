// W20 T03 推荐负反馈服务（右侧面板强化设计 §三）
// 职责：三档负反馈落库（submit）、撤销最新一条（revoke）、清空偏好（reset）、
//       读取 90 天窗口内的降权状态（loadAdjustments），供打分器乘入系数与过滤冷却类型。
// 边界：只降权不屏蔽、不删条目；写入失败 fail-open（degraded=true、weight=1），不阻断推荐主路径。
// 冷却口径：同一 entry_type（知识条目 type）连续 3 次负反馈 → 第 3 次当天 00:00（UTC+8）起算 7 天；
//           本表只存负反馈，故「连续条数」即该类型在窗口内的反馈条数（正反馈/引用事件不在此表）。
//           自然日按 UTC+8 切分（2026-12-17 修正）：与「第 3 次忽略当天起算」的产品口径对齐，
//           避免北京时间 00:00–08:00 的忽略被算到前一天。

import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import {
  RECOMMEND_FEEDBACK_COOLDOWN_DAYS,
  RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD,
  RECOMMEND_FEEDBACK_WEIGHTS,
  RECOMMEND_FEEDBACK_WINDOW_DAYS
} from '@storyforge/contracts';
import type { RecommendFeedbackReason, RecommendFeedbackResponse } from '@storyforge/contracts';

const MS_PER_DAY = 86_400_000;

/** 错误码（大写，与仓储其它模块一致） */
export const RECOMMEND_WORK_NOT_FOUND = 'RECOMMEND_WORK_NOT_FOUND';
export const RECOMMEND_ENTRY_NOT_FOUND = 'RECOMMEND_ENTRY_NOT_FOUND';
export const RECOMMEND_FEEDBACK_NOT_FOUND = 'RECOMMEND_FEEDBACK_NOT_FOUND';

/** 写入降级时无法读取条目类型，用哨兵值保证响应契约合法 */
const UNKNOWN_ENTRY_TYPE = 'unknown';

/** 反馈行（纯函数输入；created_at 允许 Date 或 ISO 字符串） */
export interface FeedbackRow {
  entry_id: string;
  entry_type: string;
  reason: string;
  created_at: Date | string;
}

/** 打分用的降权状态 */
export interface FeedbackAdjustments {
  /** entry_id → 生效系数（仅窗口内有反馈的条目） */
  weights: Map<string, number>;
  /** 进入冷却的 entry_type（打分前过滤） */
  cooldownTypes: Set<string>;
  /** entry_type → 冷却截止时间（UTC 自然日 00:00 + 7 天） */
  cooldownUntil: Map<string, Date>;
}

export function emptyFeedbackAdjustments(): FeedbackAdjustments {
  return { weights: new Map(), cooldownTypes: new Set(), cooldownUntil: new Map() };
}

/** 反馈原因 → 降权系数（未知原因按不降权处理，CHECK 约束下不会出现） */
function weightOf(reason: string): number {
  return RECOMMEND_FEEDBACK_WEIGHTS[reason as RecommendFeedbackReason] ?? 1;
}

/** 冷却自然日时区：UTC+8（产品口径「当天」按北京时间切分） */
const COOLDOWN_TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

/** UTC+8 自然日 00:00 的时间戳（冷却起算点） */
function utc8DayStart(timestamp: number): number {
  return Math.floor((timestamp + COOLDOWN_TZ_OFFSET_MS) / MS_PER_DAY) * MS_PER_DAY - COOLDOWN_TZ_OFFSET_MS;
}

function toTime(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function toIso(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

/**
 * 纯函数：由反馈行计算降权状态（可单测，不依赖 DB）。
 * - weights：同一 entry 取**最新**一条反馈的系数
 * - cooldownTypes / cooldownUntil：同一 entry_type 按 created_at 倒序，条数 ≥3 时取第 3 近一条
 *   当天 00:00（UTC）+ 7 天；该时刻仍 > now 才进入冷却（到期自动恢复）
 * - 只统计 RECOMMEND_FEEDBACK_WINDOW_DAYS（90 天）窗口内记录
 */
export function computeFeedbackAdjustments(
  rows: FeedbackRow[],
  now: Date = new Date()
): FeedbackAdjustments {
  const adjustments = emptyFeedbackAdjustments();
  const nowMs = now.getTime();
  const since = nowMs - RECOMMEND_FEEDBACK_WINDOW_DAYS * MS_PER_DAY;

  // 升序排序（同时间戳按输入顺序稳定），方便「最新一条」与「第 N 近一条」取值
  const inWindow = rows
    .map((row, index) => ({ row, index, at: toTime(row.created_at) }))
    .filter((item) => Number.isFinite(item.at) && item.at >= since)
    .sort((a, b) => a.at - b.at || a.index - b.index);

  const latestByEntry = new Map<string, FeedbackRow>();
  const byType = new Map<string, FeedbackRow[]>();
  for (const { row } of inWindow) {
    latestByEntry.set(row.entry_id, row);
    const list = byType.get(row.entry_type);
    if (list) {
      list.push(row);
    } else {
      byType.set(row.entry_type, [row]);
    }
  }

  for (const [entryId, row] of latestByEntry) {
    adjustments.weights.set(entryId, weightOf(row.reason));
  }

  for (const [type, list] of byType) {
    if (list.length < RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD) continue;
    // 「第 3 次忽略」即触发阈值的最近一条：倒序数到第 3 条时，触发动作就是其中最新那条（list 末位）。
    // 冷却期内继续忽略同类型会以更近的一条重新起算（滚动 7 天），符合「第 3 次当天起算」口径。
    // 注：若按「倒序列表下标 2」取锚点，会锚到窗口内最旧那条，导致刚忽略 3 次却立刻不在冷却，故不采用。
    const anchor = list[list.length - 1]!;
    const until = utc8DayStart(toTime(anchor.created_at)) + RECOMMEND_FEEDBACK_COOLDOWN_DAYS * MS_PER_DAY;
    if (until > nowMs) {
      adjustments.cooldownTypes.add(type);
      adjustments.cooldownUntil.set(type, new Date(until));
    }
  }

  return adjustments;
}

@Injectable()
export class RecommendationFeedbackService {
  private readonly logger = new Logger(RecommendationFeedbackService.name);

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 提交负反馈：事务内校验作品归属与条目归属（跨作品/条目不存在 → 404），插入反馈行，
   * 返回该 entry 当前生效系数与该 entry_type 的冷却截止时间。
   * 写入失败不阻断推荐主路径：degraded=true、weight=1（fail-open）。
   */
  async submit(
    authorId: string,
    workId: string,
    entryId: string,
    reason: RecommendFeedbackReason
  ): Promise<RecommendFeedbackResponse> {
    let entryType: string = UNKNOWN_ENTRY_TYPE;
    try {
      return await this.dataSource.transaction(async (manager) => {
        entryType = await this.assertEntryInWork(manager, authorId, workId, entryId);
        await manager.query(
          `INSERT INTO recommendation_feedback (id, author_id, work_id, entry_id, entry_type, reason)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), authorId, workId, entryId, entryType, reason]
        );
        const adjustments = await this.readAdjustments(manager, authorId, workId);
        return {
          entry_id: entryId,
          entry_type: entryType,
          reason,
          weight: adjustments.weights.get(entryId) ?? weightOf(reason),
          cooldown_until: toIso(adjustments.cooldownUntil.get(entryType)),
          degraded: false
        };
      });
    } catch (error) {
      // 归属校验失败是业务 404，必须原样抛出，不能按降级吞掉
      if (error instanceof NotFoundException) throw error;
      this.logger.warn(
        `[recommendation-feedback] 反馈写入失败，按降级处理：${error instanceof Error ? error.message : String(error)}`
      );
      return {
        entry_id: entryId,
        entry_type: entryType,
        reason,
        weight: 1,
        cooldown_until: null,
        degraded: true
      };
    }
  }

  /**
   * 撤销该 entry 最新一条反馈，返回撤销后生效状态。
   * reason 回传被撤销的原因（无剩余反馈时 weight=1 表示已无降权）；无记录 → 404。
   */
  async revoke(
    authorId: string,
    workId: string,
    entryId: string
  ): Promise<RecommendFeedbackResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertWork(manager, authorId, workId);
      // 注意：TypeORM pg 驱动对 DELETE/UPDATE 返回 [rows, affected]（不是裸 rows），必须解构
      const [removed] = (await manager.query(
        `DELETE FROM recommendation_feedback
         WHERE id = (
           SELECT id FROM recommendation_feedback
           WHERE author_id = $1 AND work_id = $2 AND entry_id = $3
           ORDER BY created_at DESC, id DESC
           LIMIT 1
         )
         RETURNING entry_type, reason`,
        [authorId, workId, entryId]
      )) as [Array<{ entry_type: string; reason: string }>, number];
      const row = removed[0];
      if (!row) {
        throw new NotFoundException({
          code: RECOMMEND_FEEDBACK_NOT_FOUND,
          message: '没有可撤销的反馈'
        });
      }

      const adjustments = await this.readAdjustments(manager, authorId, workId);
      return {
        entry_id: entryId,
        entry_type: row.entry_type,
        reason: row.reason as RecommendFeedbackReason,
        weight: adjustments.weights.get(entryId) ?? 1,
        cooldown_until: toIso(adjustments.cooldownUntil.get(row.entry_type)),
        degraded: false
      };
    });
  }

  /** 恢复默认偏好：删除该作者该作品全部反馈，返回删除条数 */
  async reset(authorId: string, workId: string): Promise<{ removed: number }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertWork(manager, authorId, workId);
      // DELETE/UPDATE 返回 [rows, affected]，条数取 affected
      const [, affected] = (await manager.query(
        `DELETE FROM recommendation_feedback WHERE author_id = $1 AND work_id = $2`,
        [authorId, workId]
      )) as [unknown[], number];
      return { removed: Number(affected) || 0 };
    });
  }

  /**
   * 读取本作品 90 天窗口内的降权状态（打分路径调用）。
   * 反馈表不可用时返回空状态（fail-open：推荐主路径继续，不做降权）。
   */
  async loadAdjustments(
    authorId: string,
    workId: string,
    now: Date = new Date()
  ): Promise<FeedbackAdjustments> {
    try {
      return await this.readAdjustments(this.dataSource.manager, authorId, workId, now);
    } catch (error) {
      this.logger.warn(
        `[recommendation-feedback] 降权状态读取失败，按无降权继续：${error instanceof Error ? error.message : String(error)}`
      );
      return emptyFeedbackAdjustments();
    }
  }

  /** 查询窗口内反馈并计算（失败直接抛，由调用方决定 fail-open 还是报错） */
  private async readAdjustments(
    manager: EntityManager,
    authorId: string,
    workId: string,
    now: Date = new Date()
  ): Promise<FeedbackAdjustments> {
    const since = new Date(now.getTime() - RECOMMEND_FEEDBACK_WINDOW_DAYS * MS_PER_DAY);
    const rows: FeedbackRow[] = await manager.query(
      `SELECT entry_id, entry_type, reason, created_at
       FROM recommendation_feedback
       WHERE author_id = $1 AND work_id = $2 AND created_at >= $3
       ORDER BY created_at ASC`,
      [authorId, workId, since]
    );
    return computeFeedbackAdjustments(Array.isArray(rows) ? rows : [], now);
  }

  /** 作品归属校验：不属于当前作者或无此作品 → 404 */
  private async assertWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const works: unknown[] = await manager.query(
      `SELECT id FROM works WHERE id = $1 AND author_id = $2 LIMIT 1`,
      [workId, authorId]
    );
    if (!Array.isArray(works) || works.length === 0) {
      throw new NotFoundException({
        code: RECOMMEND_WORK_NOT_FOUND,
        message: '作品不存在'
      });
    }
  }

  /**
   * 条目校验并返回其 entry_type：
   * 只接受「本作品的作品级条目」或「该作者的全局条目」（与召回池口径一致），
   * 跨作品或条目不存在一律 404，不泄露存在性。
   */
  private async assertEntryInWork(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entryId: string
  ): Promise<string> {
    await this.assertWork(manager, authorId, workId);
    const rows: Array<{ entry_type: string }> = await manager.query(
      `SELECT entry_type FROM knowledge_entries
       WHERE id = $1 AND deleted_at IS NULL AND owner_id = $2
         AND (work_id = $3 OR library_scope = 'global')
       LIMIT 1`,
      [entryId, authorId, workId]
    );
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({
        code: RECOMMEND_ENTRY_NOT_FOUND,
        message: '推荐条目不存在'
      });
    }
    return row.entry_type;
  }
}
