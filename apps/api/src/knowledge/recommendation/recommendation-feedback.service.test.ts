// W20 T03 推荐负反馈服务测试
// 覆盖：纯函数降权计算（最新反馈取系数、按类型连续 3 次冷却、UTC 自然日起算、7 天恢复、90 天窗口）
//   + 真实 PostgreSQL 下的 submit/revoke/reset/跨作品 404/权重生效。

import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RECOMMEND_FEEDBACK_COOLDOWN_DAYS,
  RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD,
  RECOMMEND_FEEDBACK_WEIGHTS,
  RECOMMEND_FEEDBACK_WINDOW_DAYS
} from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../../test/writing-fixture';
import { WorkService } from '../../writing/work.service';
import {
  computeFeedbackAdjustments,
  emptyFeedbackAdjustments,
  RecommendationFeedbackService,
  RECOMMEND_ENTRY_NOT_FOUND,
  RECOMMEND_FEEDBACK_NOT_FOUND,
  RECOMMEND_WORK_NOT_FOUND,
  type FeedbackRow
} from './recommendation-feedback.service';

const MS_PER_DAY = 86_400_000;

/** 纯函数固定「现在」：2026-12-17 12:00 UTC（与仓库文档日期一致） */
const NOW = new Date('2026-12-17T12:00:00.000Z');

function row(entryId: string, entryType: string, reason: string, iso: string): FeedbackRow {
  return { entry_id: entryId, entry_type: entryType, reason, created_at: new Date(iso) };
}

// ───────────────────────────── 纯函数 ─────────────────────────────

describe('computeFeedbackAdjustments（纯函数）', () => {
  it('同一 entry 取最新一条反馈的系数', () => {
    const rows = [
      row('e1', 'setting', 'already_known', '2026-12-10T00:00:00.000Z'),
      row('e1', 'setting', 'not_interested', '2026-12-16T00:00:00.000Z'),
      row('e2', 'article', 'irrelevant', '2026-12-16T00:00:00.000Z')
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(adj.weights.get('e1')).toBe(RECOMMEND_FEEDBACK_WEIGHTS.not_interested);
    expect(adj.weights.get('e2')).toBe(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant);
    expect(adj.weights.size).toBe(2);
    // 输入顺序不影响结果（内部按时间排序）
    expect(computeFeedbackAdjustments([...rows].reverse(), NOW).weights.get('e1')).toBe(
      RECOMMEND_FEEDBACK_WEIGHTS.not_interested
    );
  });

  it(`连续 ${RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD} 次按类型隔离：未达阈值的类型不冷却`, () => {
    const rows = [
      row('a1', 'setting', 'irrelevant', '2026-12-15T01:00:00.000Z'),
      row('a2', 'setting', 'irrelevant', '2026-12-16T01:00:00.000Z'),
      row('b1', 'article', 'irrelevant', '2026-12-16T02:00:00.000Z')
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD).toBe(3);
    expect(adj.cooldownTypes.size).toBe(0);
    expect(adj.cooldownUntil.size).toBe(0);
    expect(adj.weights.size).toBe(3);
  });

  it('第 3 次忽略当天 00:00（UTC+8）起算 7 天冷却', () => {
    const rows = [
      row('a1', 'setting', 'irrelevant', '2026-12-15T10:00:00.000Z'),
      row('a2', 'setting', 'not_interested', '2026-12-16T10:00:00.000Z'),
      // 2026-12-17T09:30Z = 北京时间 12-17 17:30 → 起算点 12-16T16:00Z
      row('a3', 'setting', 'already_known', '2026-12-17T09:30:00.000Z')
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(RECOMMEND_FEEDBACK_COOLDOWN_DAYS).toBe(7);
    expect(adj.cooldownTypes.has('setting')).toBe(true);
    expect(adj.cooldownUntil.get('setting')!.toISOString()).toBe('2026-12-23T16:00:00.000Z');

    // 冷却内仍生效；到期时刻（until === now）不再冷却
    expect(computeFeedbackAdjustments(rows, new Date('2026-12-23T15:59:59.999Z')).cooldownTypes.has('setting')).toBe(true);
    expect(computeFeedbackAdjustments(rows, new Date('2026-12-23T16:00:00.000Z')).cooldownTypes.has('setting')).toBe(false);
  });

  it('UTC+8 自然日切分：北京时间 00:00–08:00 的忽略算当天，不落到前一天', () => {
    // 2026-12-17T01:00Z = 北京时间 12-17 09:00；2026-12-16T15:59Z = 北京时间 12-16 23:59
    const sameBeijingDay = [
      row('a1', 'setting', 'irrelevant', '2026-12-15T10:00:00.000Z'),
      row('a2', 'setting', 'irrelevant', '2026-12-16T10:00:00.000Z'),
      row('a3', 'setting', 'irrelevant', '2026-12-17T01:00:00.000Z')
    ];
    expect(computeFeedbackAdjustments(sameBeijingDay, NOW).cooldownUntil.get('setting')!.toISOString()).toBe(
      '2026-12-23T16:00:00.000Z'
    );

    const previousBeijingDay = [
      row('b1', 'article', 'irrelevant', '2026-12-15T10:00:00.000Z'),
      row('b2', 'article', 'irrelevant', '2026-12-16T10:00:00.000Z'),
      row('b3', 'article', 'irrelevant', '2026-12-16T15:59:00.000Z')
    ];
    // 北京时间 12-16 23:59 → 起算点 12-15T16:00Z + 7 天 = 12-22T16:00Z
    expect(computeFeedbackAdjustments(previousBeijingDay, NOW).cooldownUntil.get('article')!.toISOString()).toBe(
      '2026-12-22T16:00:00.000Z'
    );
  });

  it('冷却期内继续忽略同类型：按最近一次重新起算（滚动 7 天）', () => {
    const rows = [
      row('a1', 'setting', 'irrelevant', '2026-12-10T10:00:00.000Z'),
      row('a2', 'setting', 'irrelevant', '2026-12-11T10:00:00.000Z'),
      row('a3', 'setting', 'irrelevant', '2026-12-12T10:00:00.000Z'),
      row('a4', 'setting', 'irrelevant', '2026-12-17T08:00:00.000Z')
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(adj.cooldownUntil.get('setting')!.toISOString()).toBe('2026-12-23T16:00:00.000Z');
  });

  it('超过 7 天后自动恢复：不再冷却，但 90 天内降权系数仍生效', () => {
    const rows = [
      row('a1', 'setting', 'irrelevant', '2026-12-01T10:00:00.000Z'),
      row('a2', 'setting', 'irrelevant', '2026-12-02T10:00:00.000Z'),
      row('a3', 'setting', 'irrelevant', '2026-12-03T10:00:00.000Z')
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    // 冷却截止 2026-12-10T00:00:00Z，已过期
    expect(adj.cooldownTypes.has('setting')).toBe(false);
    expect(adj.cooldownUntil.size).toBe(0);
    expect(adj.weights.get('a3')).toBe(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant);
  });

  it(`${RECOMMEND_FEEDBACK_WINDOW_DAYS} 天窗口外记录被忽略（不降权、不冷却）`, () => {
    const old = new Date(NOW.getTime() - (RECOMMEND_FEEDBACK_WINDOW_DAYS + 1) * MS_PER_DAY).toISOString();
    const rows = [
      row('a1', 'setting', 'not_interested', old),
      row('a2', 'setting', 'not_interested', old),
      row('a3', 'setting', 'not_interested', old)
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(adj.weights.size).toBe(0);
    expect(adj.cooldownTypes.size).toBe(0);
  });

  it('窗口外旧反馈不覆盖窗口内新反馈的系数', () => {
    const old = new Date(NOW.getTime() - (RECOMMEND_FEEDBACK_WINDOW_DAYS + 1) * MS_PER_DAY).toISOString();
    const rows = [
      row('e1', 'setting', 'already_known', '2026-12-01T00:00:00.000Z'),
      row('e1', 'setting', 'not_interested', old) // 更早且已出窗
    ];
    const adj = computeFeedbackAdjustments(rows, NOW);

    expect(adj.weights.get('e1')).toBe(RECOMMEND_FEEDBACK_WEIGHTS.already_known);
  });

  it('空输入返回空状态', () => {
    const adj = computeFeedbackAdjustments([], NOW);
    expect(adj.weights.size).toBe(0);
    expect(adj.cooldownTypes.size).toBe(0);
    expect(adj.cooldownUntil.size).toBe(0);
    expect(emptyFeedbackAdjustments()).toEqual({ weights: new Map(), cooldownTypes: new Set(), cooldownUntil: new Map() });
  });
});

// ───────────────────────────── 真实库 ─────────────────────────────

describe('RecommendationFeedbackService（真实 PostgreSQL）', () => {
  let fixture: WritingFixture;
  let service: RecommendationFeedbackService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    service = new RecommendationFeedbackService(fixture.dataSource);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  async function createEntry(
    type: string,
    title: string,
    scope: 'work' | 'global' = 'work',
    workId = fixture.workId
  ): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entries
        (id, owner_id, library_scope, work_id, entry_type, type_source, title, title_key,
         original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, $3, $4, $5, 'manual', $6, $7, $8, $9, $8, 'ready')`,
      [
        id,
        fixture.authorId,
        scope,
        scope === 'work' ? workId : null,
        type,
        title,
        title.toLowerCase(),
        title,
        randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)
      ]
    );
    return id;
  }

  it('submit 返回生效系数，revoke 撤销后恢复为 1', async () => {
    const entryId = await createEntry('setting', '修真世界');

    const submitted = await service.submit(fixture.authorId, fixture.workId, entryId, 'not_interested');
    expect(submitted).toEqual({
      entry_id: entryId,
      entry_type: 'setting',
      reason: 'not_interested',
      weight: RECOMMEND_FEEDBACK_WEIGHTS.not_interested,
      cooldown_until: null,
      degraded: false
    });

    const rows = await fixture.dataSource.query(
      `SELECT entry_type, reason FROM recommendation_feedback WHERE entry_id = $1`,
      [entryId]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].entry_type).toBe('setting');

    const revoked = await service.revoke(fixture.authorId, fixture.workId, entryId);
    expect(revoked.weight).toBe(1);
    expect(revoked.cooldown_until).toBeNull();
    expect(revoked.reason).toBe('not_interested');

    const left = await fixture.dataSource.query(
      `SELECT COUNT(*)::int AS n FROM recommendation_feedback WHERE entry_id = $1`,
      [entryId]
    );
    expect(left[0].n).toBe(0);
  });

  it('同类型连续 3 次进入 7 天冷却，第 3 次返回 cooldown_until', async () => {
    const first = await createEntry('setting', '修真世界');
    const second = await createEntry('setting', '剑法入门');
    const third = await createEntry('setting', '宗门体系');
    const other = await createEntry('article', '影评');

    expect((await service.submit(fixture.authorId, fixture.workId, first, 'irrelevant')).cooldown_until).toBeNull();
    expect((await service.submit(fixture.authorId, fixture.workId, second, 'irrelevant')).cooldown_until).toBeNull();
    const thirdResult = await service.submit(fixture.authorId, fixture.workId, third, 'irrelevant');

    expect(thirdResult.cooldown_until).not.toBeNull();
    const until = new Date(thirdResult.cooldown_until!);
    expect(until.getTime()).toBeGreaterThan(Date.now());
    expect(until.getUTCMilliseconds()).toBe(0);
    expect(until.getUTCSeconds()).toBe(0);
    expect(until.getUTCMinutes()).toBe(0);
    // UTC+8 自然日 00:00 = UTC 前一日 16:00
    expect(until.getUTCHours()).toBe(16);

    // 类型隔离：article 未达阈值，不冷却
    const otherResult = await service.submit(fixture.authorId, fixture.workId, other, 'irrelevant');
    expect(otherResult.cooldown_until).toBeNull();

    const adj = await service.loadAdjustments(fixture.authorId, fixture.workId);
    expect(adj.cooldownTypes.has('setting')).toBe(true);
    expect(adj.cooldownTypes.has('article')).toBe(false);
    expect(adj.weights.get(third)).toBe(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant);
  });

  it('撤销最新一条后冷却解除（剩余不足 3 条）', async () => {
    const first = await createEntry('setting', '修真世界');
    const second = await createEntry('setting', '剑法入门');
    const third = await createEntry('setting', '宗门体系');

    await service.submit(fixture.authorId, fixture.workId, first, 'irrelevant');
    await service.submit(fixture.authorId, fixture.workId, second, 'irrelevant');
    await service.submit(fixture.authorId, fixture.workId, third, 'irrelevant');

    const revoked = await service.revoke(fixture.authorId, fixture.workId, third);
    expect(revoked.cooldown_until).toBeNull();
    expect(revoked.weight).toBe(1);

    const adj = await service.loadAdjustments(fixture.authorId, fixture.workId);
    expect(adj.cooldownTypes.has('setting')).toBe(false);
    expect(adj.weights.get(third)).toBeUndefined();
    expect(adj.weights.get(first)).toBe(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant);
  });

  it('跨作品 / 条目不存在 → 404（不泄露存在性）', async () => {
    const entryId = await createEntry('setting', '修真世界');
    const otherWork = await new WorkService(fixture.dataSource).create(fixture.authorId, {
      title: '另一作品',
      description: ''
    });

    await expect(
      service.submit(fixture.authorId, otherWork.work.id, entryId, 'irrelevant')
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.submit(fixture.authorId, fixture.workId, randomUUID(), 'irrelevant')
    ).rejects.toBeInstanceOf(NotFoundException);

    const crossWork = await service
      .submit(fixture.authorId, fixture.workId, randomUUID(), 'irrelevant')
      .catch((error: NotFoundException) => error.getResponse() as { code: string });
    expect(crossWork).toMatchObject({ code: RECOMMEND_ENTRY_NOT_FOUND });

    // 他人作品 → 作品级 404
    const foreignWork = await service
      .submit(fixture.otherAuthorId, fixture.workId, entryId, 'irrelevant')
      .catch((error: NotFoundException) => error.getResponse() as { code: string });
    expect(foreignWork).toMatchObject({ code: RECOMMEND_WORK_NOT_FOUND });

    // 撤销无记录 → 404
    const noFeedback = await service
      .revoke(fixture.authorId, fixture.workId, entryId)
      .catch((error: NotFoundException) => error.getResponse() as { code: string });
    expect(noFeedback).toMatchObject({ code: RECOMMEND_FEEDBACK_NOT_FOUND });
  });

  it('作者的全局条目可反馈（与召回池口径一致）', async () => {
    const globalEntry = await createEntry('article', '全局素材', 'global');
    const result = await service.submit(fixture.authorId, fixture.workId, globalEntry, 'already_known');
    expect(result.entry_type).toBe('article');
    expect(result.weight).toBe(RECOMMEND_FEEDBACK_WEIGHTS.already_known);
  });

  it('reset 清空该作者该作品全部反馈并返回删除条数', async () => {
    const first = await createEntry('setting', '修真世界');
    const second = await createEntry('article', '影评');
    await service.submit(fixture.authorId, fixture.workId, first, 'irrelevant');
    await service.submit(fixture.authorId, fixture.workId, second, 'not_interested');

    const result = await service.reset(fixture.authorId, fixture.workId);
    expect(result.removed).toBe(2);

    const adj = await service.loadAdjustments(fixture.authorId, fixture.workId);
    expect(adj.weights.size).toBe(0);
    expect(adj.cooldownTypes.size).toBe(0);

    // 幂等：再清一次返回 0
    expect(await service.reset(fixture.authorId, fixture.workId)).toEqual({ removed: 0 });
  });

  it('loadAdjustments 只读 90 天窗口内记录', async () => {
    const entryId = await createEntry('setting', '修真世界');
    const oldCreatedAt = new Date(Date.now() - (RECOMMEND_FEEDBACK_WINDOW_DAYS + 5) * MS_PER_DAY);
    await fixture.dataSource.query(
      `INSERT INTO recommendation_feedback (id, author_id, work_id, entry_id, entry_type, reason, created_at)
       VALUES ($1, $2, $3, $4, 'setting', 'not_interested', $5)`,
      [randomUUID(), fixture.authorId, fixture.workId, entryId, oldCreatedAt]
    );

    const adj = await service.loadAdjustments(fixture.authorId, fixture.workId);
    expect(adj.weights.size).toBe(0);
    expect(adj.cooldownTypes.size).toBe(0);
  });
});
