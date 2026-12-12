import { describe, expect, it } from 'vitest';
import {
  RECOMMEND_DISPLAY_DEFAULT,
  RECOMMEND_EVENTS_MAX,
  RECOMMEND_EXTRAS_MAX,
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
  RECOMMEND_TOP_MIN_TYPES,
  RECOMMEND_TOP_WINDOW,
  RECOMMEND_WEIGHTS,
  emptyGenerationExtras,
  generationExtrasSchema,
  hasGenerationExtras,
  recommendContextSchema,
  recommendEventsRequestSchema,
  recommendItemSchema,
  recommendPanelStateSchema,
  recommendResponseSchema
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
});
