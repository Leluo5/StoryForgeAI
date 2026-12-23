import { describe, expect, it } from 'vitest';
import {
  RECOMMEND_DISPLAY_DEFAULT,
  RECOMMEND_EVENTS_MAX,
  RECOMMEND_EXTRAS_MAX,
  RECOMMEND_FEEDBACK_COOLDOWN_DAYS,
  RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD,
  RECOMMEND_FEEDBACK_REASONS,
  RECOMMEND_FEEDBACK_WEIGHTS,
  RECOMMEND_FEEDBACK_WINDOW_DAYS,
  RECOMMEND_GRAPH_NEIGHBOR_MAX,
  RECOMMEND_GRAPH_NEIGHBOR_MIN,
  RECOMMEND_GRAPH_SCENE_SELF,
  RECOMMEND_MIN_SCORE,
  RECOMMEND_ONE_HOP_PER_NODE,
  RECOMMEND_ONE_HOP_TOTAL,
  RECOMMEND_PANEL_STATES,
  RECOMMEND_POOL_SOFT_CAP,
  RECOMMEND_RETURN_MAX,
  RECOMMEND_SAME_TYPE_MAX,
  RECOMMEND_SURFACES,
  RECOMMEND_TOP_MIN_TYPES,
  RECOMMEND_TOP_WINDOW,
  RECOMMEND_WEIGHTS,
  emptyGenerationExtras,
  generationExtrasSchema,
  hasGenerationExtras,
  recommendContextSchema,
  recommendEventsRequestSchema,
  recommendFeedbackReasonSchema,
  recommendFeedbackRequestSchema,
  recommendFeedbackResponseSchema,
  recommendFeedbackStateSchema,
  recommendItemSchema,
  recommendPanelStateSchema,
  recommendResponseSchema,
  recommendSurfaceSchema
} from './recommendation';

const uuid = () => crypto.randomUUID();

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    kind: 'entry',
    type: 'setting',
    title: '青云宗',
    preview: '青云宗位于东境，门下弟子三千。',
    score: 0.72,
    reason: '与出场角色「沈青」相关',
    reason_detail: {
      primary: '与出场角色「沈青」相关',
      signals: [
        { key: 'graph', label: '一跳关联 · 盟友' },
        { key: 'tag', label: '标签「权谋」重叠' }
      ]
    },
    actions: ['cite', 'add_to_generation', 'open'],
    in_generation: false,
    ...overrides
  };
}

function response(overrides: Record<string, unknown> = {}) {
  return {
    req_id: 'req-1',
    items: [item()],
    pool_size: 12,
    degraded: false,
    reasons: [],
    empty_reason: null,
    ...overrides
  };
}

describe('recommendation contracts', () => {
  it('固定 80 池 / 返回 8 / 默认展示 5 / 同型 3 / 前 5 至少 2 类 / 0.15 阈值', () => {
    expect(RECOMMEND_POOL_SOFT_CAP).toBe(80);
    expect(RECOMMEND_RETURN_MAX).toBe(8);
    expect(RECOMMEND_DISPLAY_DEFAULT).toBe(5);
    expect(RECOMMEND_SAME_TYPE_MAX).toBe(3);
    expect(RECOMMEND_TOP_WINDOW).toBe(5);
    expect(RECOMMEND_TOP_MIN_TYPES).toBe(2);
    expect(RECOMMEND_MIN_SCORE).toBe(0.15);
    expect(RECOMMEND_ONE_HOP_PER_NODE).toBe(10);
    expect(RECOMMEND_ONE_HOP_TOTAL).toBe(30);
    expect(RECOMMEND_GRAPH_SCENE_SELF).toBe(1);
    expect(RECOMMEND_GRAPH_NEIGHBOR_MIN).toBe(0.75);
    expect(RECOMMEND_GRAPH_NEIGHBOR_MAX).toBe(0.9);
  });

  it('六项权重合计 1，且不含独立 graph 通道', () => {
    expect(RECOMMEND_WEIGHTS).toEqual({
      tag: 0.3,
      text: 0.25,
      character: 0.2,
      usage: 0.1,
      typeFit: 0.1,
      freshness: 0.05
    });
    const sum = Object.values(RECOMMEND_WEIGHTS).reduce((acc, value) => acc + value, 0);
    expect(sum).toBeCloseTo(1, 10);
    expect('graph' in RECOMMEND_WEIGHTS).toBe(false);
  });

  it('上下文默认空数组、surface=editor、limit=8，并拒绝未知字段', () => {
    const parsed = recommendContextSchema.parse({});
    expect(parsed).toEqual({
      text_window: '',
      scene_character_ids: [],
      scene_character_names: [],
      work_tags: [],
      chapter_tags: [],
      recent_ref_ids: [],
      exclude_ids: [],
      surface: 'editor',
      limit: RECOMMEND_RETURN_MAX
    });
    expect(recommendContextSchema.safeParse({ surface: 'sidebar' }).success).toBe(false);
    expect(recommendContextSchema.safeParse({ extra: true }).success).toBe(false);
  });

  it('上下文上限：文本窗口 400、limit 5–8、排除项 80', () => {
    expect(recommendContextSchema.safeParse({ text_window: 'a'.repeat(400) }).success).toBe(true);
    expect(recommendContextSchema.safeParse({ text_window: 'a'.repeat(401) }).success).toBe(false);
    expect(recommendContextSchema.safeParse({ limit: 5 }).success).toBe(true);
    expect(recommendContextSchema.safeParse({ limit: 4 }).success).toBe(false);
    expect(recommendContextSchema.safeParse({ limit: 9 }).success).toBe(false);
    const ids = Array.from({ length: 81 }, uuid);
    expect(recommendContextSchema.safeParse({ exclude_ids: ids.slice(0, 80) }).success).toBe(true);
    expect(recommendContextSchema.safeParse({ exclude_ids: ids }).success).toBe(false);
  });

  it('候选条目：分数 0–1、理由次要信号最多 3 条、动作受枚举约束', () => {
    expect(recommendItemSchema.safeParse(item()).success).toBe(true);
    expect(recommendItemSchema.safeParse(item({ score: 1.2 })).success).toBe(false);
    expect(recommendItemSchema.safeParse(item({ actions: ['share'] })).success).toBe(false);
    const tooMany = {
      key: 'tag',
      label: '标签重叠'
    };
    const signals = [tooMany, tooMany, tooMany, tooMany];
    expect(
      recommendItemSchema.safeParse(
        item({ reason_detail: { primary: '与出场角色相关', signals } })
      ).success
    ).toBe(false);
    expect(
      recommendItemSchema.safeParse(
        item({ reason_detail: { primary: '与出场角色相关', signals: signals.slice(0, 3) } })
      ).success
    ).toBe(true);
  });

  it('响应 items 最多 8 条，空列表必须给出 empty_reason', () => {
    const items = Array.from({ length: 8 }, () => item());
    expect(recommendResponseSchema.safeParse(response({ items })).success).toBe(true);
    expect(recommendResponseSchema.safeParse(response({ items: [...items, item()] })).success).toBe(false);
    expect(
      recommendResponseSchema.safeParse(
        response({ items: [], pool_size: 0, empty_reason: 'cold_start' })
      ).success
    ).toBe(true);
    expect(recommendResponseSchema.safeParse(response({ reasons: ['one_hop_failed'] })).success).toBe(true);
    expect(recommendResponseSchema.safeParse(response({ reasons: ['unknown'] })).success).toBe(false);
  });

  it('行为事件：五种类型、单批最多 50 条、拒绝未知类型', () => {
    const events = [{ type: 'cite', entry_id: uuid(), chapter_id: uuid(), ts: 1_732_000_000_000 }];
    expect(recommendEventsRequestSchema.safeParse({ events }).success).toBe(true);
    expect(recommendEventsRequestSchema.safeParse({ events: [] }).success).toBe(false);
    expect(recommendEventsRequestSchema.safeParse({ events: [{ type: 'click', entry_id: uuid() }] }).success).toBe(false);
    const batch = Array.from({ length: RECOMMEND_EVENTS_MAX + 1 }, () => ({
      type: 'impress',
      entry_id: uuid(),
      position: 0
    }));
    expect(recommendEventsRequestSchema.safeParse({ events: batch.slice(0, RECOMMEND_EVENTS_MAX) }).success).toBe(true);
    expect(recommendEventsRequestSchema.safeParse({ events: batch }).success).toBe(false);
  });

  it('GenerationExtras：默认空对象，两个 id 列表各限 3 条', () => {
    const parsed = generationExtrasSchema.parse({});
    expect(parsed).toEqual({ extra_focus_ids: [], extra_entry_ids: [], extra_context_tags: [], labels: {} });
    expect(emptyGenerationExtras()).toEqual(parsed);
    expect(hasGenerationExtras(parsed)).toBe(false);
    expect(
      hasGenerationExtras({ ...parsed, extra_entry_ids: [uuid()] })
    ).toBe(true);

    const four = Array.from({ length: RECOMMEND_EXTRAS_MAX + 1 }, uuid);
    expect(generationExtrasSchema.safeParse({ extra_entry_ids: four.slice(0, RECOMMEND_EXTRAS_MAX) }).success).toBe(true);
    expect(generationExtrasSchema.safeParse({ extra_entry_ids: four }).success).toBe(false);
    expect(generationExtrasSchema.safeParse({ extra_focus_ids: four }).success).toBe(false);
    expect(
      generationExtrasSchema.safeParse({ labels: { [uuid()]: '青云宗' } }).success
    ).toBe(true);
  });

  it('面板八态固定，未定义状态被拒绝', () => {
    expect(RECOMMEND_PANEL_STATES).toEqual([
      'collapsed',
      'opening',
      'loading',
      'ready',
      'stale',
      'error',
      'empty_cold',
      'empty_hint'
    ]);
    for (const state of RECOMMEND_PANEL_STATES) {
      expect(recommendPanelStateSchema.safeParse(state).success).toBe(true);
    }
    expect(recommendPanelStateSchema.safeParse('partial').success).toBe(false);
  });

  it('surface 枚举向后兼容：四个既有值固定，新增只能追加', () => {
    // T3.3 契约校验：既有 surface 值不可删除、不可改名，新增（如后续抽屉）只能追加到末尾。
    // T3.2：`drawer` 追加在末尾，前四位及其顺序保持 v1 口径不变。
    expect(RECOMMEND_SURFACES).toEqual(['editor', 'plot', 'role_map', 'roleplay', 'drawer']);
    expect(RECOMMEND_SURFACES.slice(0, 4)).toEqual(['editor', 'plot', 'role_map', 'roleplay']);
    expect(recommendSurfaceSchema.options).toEqual([...RECOMMEND_SURFACES]);
    // 新增值可取，旧值语义不变（解析结果与输入一致，不被改写或回落）
    expect(recommendSurfaceSchema.parse('drawer')).toBe('drawer');
    for (const legacy of ['editor', 'plot', 'role_map', 'roleplay']) {
      expect(recommendSurfaceSchema.parse(legacy)).toBe(legacy);
    }
  });

  it('surface 枚举全部可被上下文接受，且原值透传不回落', () => {
    for (const surface of RECOMMEND_SURFACES) {
      expect(recommendSurfaceSchema.safeParse(surface).success).toBe(true);
      expect(recommendContextSchema.parse({ surface }).surface).toBe(surface);
    }
  });

  it('surface 省略回落 editor，枚举外取值被拒绝', () => {
    expect(recommendContextSchema.parse({}).surface).toBe('editor');
    for (const unknown of ['sidebar', 'Editor', 'ROLE_MAP', 'editor ']) {
      expect(recommendContextSchema.safeParse({ surface: unknown }).success).toBe(false);
    }
  });
});

// W20 T03 推荐负反馈（右侧面板强化设计 §三）：三档降权系数、请求/响应/状态形状
describe('recommendation feedback contracts', () => {
  function feedbackResponse(overrides: Record<string, unknown> = {}) {
    return {
      entry_id: uuid(),
      entry_type: 'setting',
      reason: 'not_interested',
      weight: 0.3,
      cooldown_until: null as string | null,
      degraded: false,
      ...overrides
    };
  }

  function feedbackState(overrides: Record<string, unknown> = {}) {
    return {
      entry_id: uuid(),
      entry_type: 'setting',
      reason: 'irrelevant',
      weight: 0.5,
      created_at: new Date('2026-12-17T03:00:00.000Z').toISOString(),
      ...overrides
    };
  }

  it('三档原因与降权系数：数值越小降得越狠（not_interested 0.3 最强）', () => {
    expect(RECOMMEND_FEEDBACK_REASONS).toEqual(['not_interested', 'irrelevant', 'already_known']);
    expect(RECOMMEND_FEEDBACK_WEIGHTS).toEqual({
      not_interested: 0.3,
      irrelevant: 0.5,
      already_known: 0.8
    });
    expect(RECOMMEND_FEEDBACK_WEIGHTS.not_interested).toBeLessThan(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant);
    expect(RECOMMEND_FEEDBACK_WEIGHTS.irrelevant).toBeLessThan(RECOMMEND_FEEDBACK_WEIGHTS.already_known);
    expect(RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD).toBe(3);
    expect(RECOMMEND_FEEDBACK_COOLDOWN_DAYS).toBe(7);
    expect(RECOMMEND_FEEDBACK_WINDOW_DAYS).toBe(90);

    for (const reason of RECOMMEND_FEEDBACK_REASONS) {
      expect(recommendFeedbackReasonSchema.safeParse(reason).success).toBe(true);
    }
    expect(recommendFeedbackReasonSchema.safeParse('boring').success).toBe(false);
  });

  it('请求体只接受 reason 且拒绝未知字段', () => {
    expect(recommendFeedbackRequestSchema.safeParse({ reason: 'already_known' }).success).toBe(true);
    expect(recommendFeedbackRequestSchema.safeParse({}).success).toBe(false);
    expect(recommendFeedbackRequestSchema.safeParse({ reason: 'boring' }).success).toBe(false);
    expect(recommendFeedbackRequestSchema.safeParse({ reason: 'irrelevant', weight: 0.1 }).success).toBe(false);
  });

  it('响应：cooldown_until 可空，weight ∈[0,1]，degraded 必填', () => {
    expect(recommendFeedbackResponseSchema.safeParse(feedbackResponse()).success).toBe(true);
    expect(
      recommendFeedbackResponseSchema.safeParse(
        feedbackResponse({ cooldown_until: '2026-12-24T00:00:00.000Z' })
      ).success
    ).toBe(true);
    expect(recommendFeedbackResponseSchema.safeParse(feedbackResponse({ weight: 1.2 })).success).toBe(false);
    expect(recommendFeedbackResponseSchema.safeParse(feedbackResponse({ reason: 'boring' })).success).toBe(false);
    expect(
      recommendFeedbackResponseSchema.safeParse(feedbackResponse({ cooldown_until: '2026-12-24' })).success
    ).toBe(false);
    const missing: Record<string, unknown> = { ...feedbackResponse() };
    delete missing.degraded;
    expect(recommendFeedbackResponseSchema.safeParse(missing).success).toBe(false);
    expect(recommendFeedbackResponseSchema.safeParse(feedbackResponse({ entry_type: '' })).success).toBe(false);
    expect(recommendFeedbackResponseSchema.safeParse(feedbackResponse({ extra: true })).success).toBe(false);
  });

  it('状态结构：created_at 必须是 ISO datetime，未知字段被拒绝', () => {
    expect(recommendFeedbackStateSchema.safeParse(feedbackState()).success).toBe(true);
    expect(recommendFeedbackStateSchema.safeParse(feedbackState({ created_at: '2026-12-17' })).success).toBe(false);
    expect(recommendFeedbackStateSchema.safeParse(feedbackState({ extra: true })).success).toBe(false);
  });

  it('候选条目 downranked 默认 false，可显式 true，类型错误被拒绝', () => {
    expect(recommendItemSchema.parse(item()).downranked).toBe(false);
    expect(recommendItemSchema.parse(item({ downranked: true })).downranked).toBe(true);
    expect(recommendItemSchema.safeParse(item({ downranked: 'yes' })).success).toBe(false);
  });
});
