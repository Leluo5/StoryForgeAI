// M-Rec-1 T04 编排层单测
// 覆盖：召回池合并、打分截断、缓存命中、fail-open、空面板、冷启动

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RecommendationService } from './recommendation.service';
import { ScoringService, clearCache } from './scoring.service';

// ───────────────────────────── Mock 构造 ─────────────────────────────

function mockDataSource(queryImpl?: (sql: string, params: unknown[]) => Promise<unknown[]>) {
  return {
    query: queryImpl ?? vi.fn().mockResolvedValue([])
  } as unknown as import('typeorm').DataSource;
}

function mockOneHopRecall(overrides?: Partial<{ candidates: unknown[]; degraded: boolean; reasons: string[] }>) {
  return {
    recallOneHop: vi.fn().mockResolvedValue({
      candidates: overrides?.candidates ?? [],
      degraded: overrides?.degraded ?? false,
      reasons: overrides?.reasons ?? []
    })
  } as unknown as import('./one-hop-recall.service').OneHopRecallService;
}

function mockEvents(overrides?: Partial<{ recent_positive_ids: string[]; blocked_ids: string[]; degraded: boolean }>) {
  return {
    loadSignals: vi.fn().mockResolvedValue({
      recent_positive_ids: overrides?.recent_positive_ids ?? [],
      blocked_ids: overrides?.blocked_ids ?? [],
      degraded: overrides?.degraded ?? false
    })
  } as unknown as import('./recommendation-events.service').RecommendationEventsService;
}

/** 真实的 ScoringService（纯计算，不需要 mock） */
function realScoring() {
  return new ScoringService();
}

/** W20 T03 负反馈降权状态（默认无降权；具体规则由 recommendation-feedback.service.test.ts 覆盖） */
function mockFeedback(
  overrides?: Partial<{ weights: Map<string, number>; cooldownTypes: Set<string>; cooldownUntil: Map<string, Date> }>
) {
  return {
    loadAdjustments: vi.fn().mockResolvedValue({
      weights: overrides?.weights ?? new Map<string, number>(),
      cooldownTypes: overrides?.cooldownTypes ?? new Set<string>(),
      cooldownUntil: overrides?.cooldownUntil ?? new Map<string, Date>()
    })
  } as unknown as import('./recommendation-feedback.service').RecommendationFeedbackService;
}

const BASE_CTX = {
  chapter_id: undefined as string | undefined,
  text_window: '主角御剑飞行',
  scene_character_ids: [] as string[],
  scene_character_names: [] as string[],
  work_tags: ['玄幻'],
  chapter_tags: [] as string[],
  recent_ref_ids: [] as string[],
  exclude_ids: [] as string[],
  surface: 'editor' as const,
  limit: 8,
  req_id: 'req-1'
};

// ───────────────────────────── 单测 ─────────────────────────────

describe('RecommendationService', () => {
  beforeEach(() => {
    clearCache();
  });

  it('正常流程：召回 → 打分 → 截断 → 响应', async () => {
    const workEntries = [
      { id: 'e1', type: 'setting', title: '修真世界', preview: '修真设定', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] },
      { id: 'e2', type: 'technique', title: '剑法入门', preview: '剑法技巧', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['修真'] }
    ];

    const ds = mockDataSource(vi.fn().mockResolvedValue(workEntries));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    expect(result.items.length).toBeGreaterThan(0);
    expect(result.pool_size).toBeGreaterThan(0);
    expect(result.degraded).toBe(false);
    expect(result.reasons).toEqual([]);
    expect(result.req_id).toBe('req-1');
    expect(result.empty_reason).toBeNull();
  });

  it('一跳候选合并进打分', async () => {
    const oneHopCandidates = [
      { id: 'hop1', kind: 'entry' as const, graph: 0.9, via_character_id: 'c1', via_character_name: '沈青', relation_type: '盟友', title: '沈青档案', type: 'character', preview: '沈青设定', updated_at: new Date().toISOString() }
    ];

    const ds = mockDataSource(vi.fn().mockResolvedValue([]));
    const oneHop = mockOneHopRecall({ candidates: oneHopCandidates });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items[0]!.id).toBe('hop1');
    expect(result.items[0]!.reason).toContain('沈青');
  });

  it('缓存命中：相同上下文直接返回缓存', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([
      { id: 'e1', type: 'setting', title: 'T', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ]));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());

    // 第一次请求
    const r1 = await service.recommend('author1', 'work1', BASE_CTX);
    expect(r1.items.length).toBeGreaterThan(0);

    // 第二次请求（相同上下文）
    const r2 = await service.recommend('author1', 'work1', BASE_CTX);
    expect(r2.items.length).toBe(r1.items.length);
    expect(r2.items[0]!.id).toBe(r1.items[0]!.id);
  });

  it('一跳失败 fail-open：degraded=true + one_hop_failed', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([]));
    const oneHop = mockOneHopRecall({ degraded: true, reasons: ['one_hop_failed'] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    expect(result.degraded).toBe(true);
    expect(result.reasons).toContain('one_hop_failed');
  });

  it('一跳抛异常 fail-open：不阻断推荐', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([
      { id: 'e1', type: 'setting', title: 'T', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ]));
    const oneHop = { recallOneHop: vi.fn().mockRejectedValue(new Error('PG down')) } as unknown as import('./one-hop-recall.service').OneHopRecallService;
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    expect(result.degraded).toBe(true);
    expect(result.reasons).toContain('one_hop_failed');
    expect(result.items.length).toBeGreaterThan(0); // 仍返回 pool 候选
  });

  it('空面板：无候选时返回 empty_reason=cold_start', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([]));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const ctx = { ...BASE_CTX, text_window: '', scene_character_ids: [] as string[] };
    const result = await service.recommend('author1', 'work1', ctx);

    expect(result.items).toEqual([]);
    expect(result.empty_reason).toBe('cold_start');
  });

  it('空面板：有上下文但无命中返回 empty_reason=no_hint', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([]));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    // 有 scene_character_ids 但无候选
    const ctx = { ...BASE_CTX, scene_character_ids: ['c1'] };
    const result = await service.recommend('author1', 'work1', ctx);

    expect(result.items).toEqual([]);
    expect(result.empty_reason).toBe('no_hint');
  });

  it('exclude_ids 排除指定候选', async () => {
    const workEntries = [
      { id: 'e1', type: 'setting', title: 'T1', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] },
      { id: 'e2', type: 'setting', title: 'T2', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ];
    const ds = mockDataSource(vi.fn().mockResolvedValue(workEntries));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const ctx = { ...BASE_CTX, exclude_ids: ['e1'] };
    const result = await service.recommend('author1', 'work1', ctx);

    expect(result.items.find((i) => i.id === 'e1')).toBeUndefined();
    expect(result.items.find((i) => i.id === 'e2')).toBeDefined();
  });

  it('dismiss 屏蔽的候选被过滤', async () => {
    const workEntries = [
      { id: 'e1', type: 'setting', title: 'T1', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ];
    const ds = mockDataSource(vi.fn().mockResolvedValue(workEntries));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents({ blocked_ids: ['e1'] });
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    // dismiss 屏蔽 → score=0 → 被 minScore 过滤
    expect(result.items.find((i) => i.id === 'e1')).toBeUndefined();
  });

  it('响应 items 符合契约结构', async () => {
    const ds = mockDataSource(vi.fn().mockResolvedValue([
      { id: 'e1', type: 'setting', title: 'T', preview: 'P', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ]));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    const item = result.items[0]!;
    expect(item.id).toBe('e1');
    expect(item.kind).toBe('entry');
    expect(item.type).toBe('setting');
    expect(item.title).toBe('T');
    expect(item.score).toBeGreaterThan(0);
    expect(item.score).toBeLessThanOrEqual(1);
    expect(item.reason).toBeTruthy();
    expect(item.reason_detail.primary).toBeTruthy();
    expect(item.reason_detail.signals.length).toBeLessThanOrEqual(3);
    expect(item.actions).toContain('cite');
    expect(item.actions).toContain('add_to_generation');
    expect(item.actions).toContain('open');
    expect(item.in_generation).toBe(false);
  });

  it('T07 池拆分：work 查询 LIMIT 56（80×70%）、global 查询 LIMIT 24（80-56）', async () => {
    // 按 SQL 内容区分 work/global 两个查询，断言各自 LIMIT 参数（池软上限 80、work 占比 70%）
    const ds = mockDataSource(vi.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes("e.library_scope = 'work'")) {
        expect(params[1]).toBe(56); // Math.floor(80 * 0.7)
        return [];
      }
      if (sql.includes("e.library_scope = 'global'")) {
        expect(params[1]).toBe(24); // 80 - 56
        return [];
      }
      return [];
    }));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    expect(result.pool_size).toBe(0);
    expect(result.items).toEqual([]);
  });

  it('T07 work 与 global 候选合并后参与打分（去重后 pool_size 正确）', async () => {
    const workEntry = { id: 'w1', type: 'setting', title: 'W', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] };
    const globalEntry = { id: 'g1', type: 'plot', title: 'G', preview: '', updated_at: new Date().toISOString(), library_scope: 'global', tags: ['玄幻'] };
    const ds = mockDataSource(vi.fn(async (sql: string) => {
      if (sql.includes("e.library_scope = 'work'")) return [workEntry];
      if (sql.includes("e.library_scope = 'global'")) return [globalEntry];
      return [];
    }));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const service = new RecommendationService(ds, oneHop, scoring, events, mockFeedback());
    const result = await service.recommend('author1', 'work1', BASE_CTX);

    // 两池候选合并：pool_size 含 work + global（去重后 2）
    expect(result.pool_size).toBe(2);
    const ids = result.items.map((i) => i.id);
    expect(ids).toContain('w1');
    expect(ids).toContain('g1');
  });

  // W20 T03 负反馈接入：系数乘进 score、冷却类型过滤、缓存键随负反馈状态变化
  it('负反馈降权：同一候选 score 按系数下降且标 downranked', async () => {
    const entries = [
      { id: 'e1', type: 'setting', title: '修真世界', preview: '修真设定', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] },
      { id: 'e2', type: 'setting', title: '剑法入门', preview: '剑法技巧', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ];
    const ds = mockDataSource(vi.fn().mockResolvedValue(entries));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const baseline = await new RecommendationService(ds, oneHop, scoring, events, mockFeedback())
      .recommend('author1', 'work1', BASE_CTX);
    const baseScore = baseline.items.find((i) => i.id === 'e1')!.score;

    const downranked = await new RecommendationService(ds, oneHop, scoring, events, mockFeedback({
      weights: new Map([['e1', 0.5]])
    })).recommend('author1', 'work1', BASE_CTX);
    const item = downranked.items.find((i) => i.id === 'e1')!;

    expect(item.downranked).toBe(true);
    expect(item.score).toBeLessThan(baseScore);
    expect(downranked.items.find((i) => i.id === 'e2')!.downranked).toBe(false);
  });

  it('负反馈冷却：冷却类型候选被过滤，且不进入冷启动兜底', async () => {
    const entries = [
      { id: 'e1', type: 'article', title: '影评', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] },
      { id: 'e2', type: 'setting', title: '修真世界', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ];
    const ds = mockDataSource(vi.fn(async (sql: string) => (sql.includes('knowledge_entries e') ? entries : [])));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const result = await new RecommendationService(ds, oneHop, scoring, events, mockFeedback({
      cooldownTypes: new Set(['setting']),
      cooldownUntil: new Map([['setting', new Date(Date.now() + 86_400_000)]])
    })).recommend('author1', 'work1', BASE_CTX);

    const ids = result.items.map((i) => i.id);
    expect(ids).toContain('e1');
    expect(ids).not.toContain('e2');
  });

  it('缓存键含负反馈指纹：反馈状态变化后不会命中旧结果', async () => {
    const entries = [
      { id: 'e1', type: 'setting', title: '修真世界', preview: '', updated_at: new Date().toISOString(), library_scope: 'work', tags: ['玄幻'] }
    ];
    const ds = mockDataSource(vi.fn().mockResolvedValue(entries));
    const oneHop = mockOneHopRecall({ candidates: [] });
    const events = mockEvents();
    const scoring = realScoring();

    const before = await new RecommendationService(ds, oneHop, scoring, events, mockFeedback())
      .recommend('author1', 'work1', BASE_CTX);
    const after = await new RecommendationService(ds, oneHop, scoring, events, mockFeedback({
      weights: new Map([['e1', 0.5]])
    })).recommend('author1', 'work1', BASE_CTX);

    // 若缓存键未包含负反馈状态，第二次会命中旧条目（downranked=false）
    expect(before.items[0]!.downranked).toBe(false);
    expect(after.items[0]!.downranked).toBe(true);
    expect(after.items[0]!.score).toBeLessThan(before.items[0]!.score);
  });
});
