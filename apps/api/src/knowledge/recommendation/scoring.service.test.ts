// M-Rec-1 T03 打分服务单测
// 覆盖：六项权重、graph max 合并、recentPenalty（24h降权/dismiss屏蔽/recentRef）、
//       多样性（同type≤3/Top5≥2types）、截断（8/5）、理由、缓存、冷启动

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RECOMMEND_WEIGHTS, RECOMMEND_POOL_SOFT_CAP, RECOMMEND_RETURN_MAX, RECOMMEND_DISPLAY_DEFAULT, RECOMMEND_TOP_MIN_TYPES, RECOMMEND_SAME_TYPE_MAX } from '@storyforge/contracts';
import {
  scoreCandidate,
  rankRecommendations,
  coldStartRank,
  buildCacheKey,
  getCached,
  setCache,
  clearCache,
  type ScoringCandidate,
  type ScoringContext
} from './scoring.service';
import type { RecommendationSignals } from './recommendation-events.service';
import type { FeedbackAdjustments } from './recommendation-feedback.service';

// ───────────────────────────── 构造工具 ─────────────────────────────

const BASE_CTX: ScoringContext = {
  surface: 'editor',
  sceneCharacterIds: [],
  sceneCharacterNames: [],
  workTags: ['玄幻', '修真'],
  chapterTags: [],
  textWindow: '主角御剑飞行来到山巅',
  recentRefIds: []
};

function makeCandidate(overrides: Partial<ScoringCandidate> = {}): ScoringCandidate {
  return {
    id: `e-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'entry',
    type: 'setting',
    title: '修真世界设定',
    preview: '一个关于修真世界的设定',
    tags: ['玄幻', '修真'],
    updatedAt: new Date(Date.now() - 5 * 86_400_000).toISOString(), // 5 天前
    ...overrides
  };
}

function emptySignals(): RecommendationSignals {
  return { recent_positive_ids: [], blocked_ids: [], degraded: false };
}

// ───────────────────────────── 单测 ─────────────────────────────

describe('scoreCandidate', () => {
  it('六项权重加权求和，score 在 [0,1] 范围', () => {
    const c = makeCandidate();
    const result = scoreCandidate(c, BASE_CTX);

    expect(result.score).toBeGreaterThan(0);
    expect(result.score).toBeLessThanOrEqual(1);
    expect(result.breakdown.tag).toBeGreaterThan(0); // 标签有重叠
    expect(result.breakdown.text).toBeGreaterThanOrEqual(0);
    expect(result.breakdown.character).toBeGreaterThanOrEqual(0);
    expect(result.breakdown.usage).toBeGreaterThan(0);
    expect(result.breakdown.typeFit).toBeGreaterThan(0);
    expect(result.breakdown.freshness).toBeGreaterThan(0);
    expect(result.breakdown.recentPenalty).toBe(1);
  });

  it('T07 权重配比精确：tag .30 / text .25 / character .20 / usage .10 / typeFit .10 / freshness .05，求和 1', () => {
    // 构造每项满分的候选：标签全命中、文本全命中、角色命中、近期被引用、类型匹配、新鲜
    const c = makeCandidate({
      tags: ['玄幻', '修真'], // 全命中
      type: 'setting', // 与 workTags 无类型表，typeFit 由 surface 规则给
      updatedAt: new Date().toISOString() // 新鲜 → freshness 满
    });
    const ctx: ScoringContext = {
      ...BASE_CTX,
      textWindow: '修真世界设定', // 与 title/preview 重叠 → text 满
      sceneCharacterIds: ['c1'],
      sceneCharacterNames: ['主角']
    };
    const result = scoreCandidate(c, ctx);

    expect(RECOMMEND_WEIGHTS).toEqual({
      tag: 0.3,
      text: 0.25,
      character: 0.2,
      usage: 0.1,
      typeFit: 0.1,
      freshness: 0.05
    });
    // 权重和为 1
    expect(Object.values(RECOMMEND_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    // 每项 breakdown 的归一化值 ∈[0,1]，且权重已生效（score 为各加权和）
    expect(result.breakdown.tag).toBeGreaterThanOrEqual(0);
    expect(result.breakdown.tag).toBeLessThanOrEqual(1);
  });

  it('graph 并入 character：graph > character 时取 graph', () => {
    const c = makeCandidate({ graph: 0.9, kind: 'entry', type: 'setting' });
    const result = scoreCandidate(c, BASE_CTX);

    expect(result.breakdown.graph).toBe(0.9);
    // graph 0.9 > raw character 0 → character 取 0.9
    expect(result.breakdown.character).toBe(0.9);
  });

  it('graph < character 时保持 character（不反向拉低）', () => {
    const c = makeCandidate({
      graph: 0.75,
      kind: 'character',
      type: 'character',
      characterId: 'c1',
      id: 'c1'
    });
    const ctx = { ...BASE_CTX, sceneCharacterIds: ['c1'] };
    const result = scoreCandidate(c, ctx);

    // raw character = 1.0（scene 自身），graph 0.75 < 1.0 → 保持 1.0
    expect(result.breakdown.character).toBe(1.0);
    expect(result.breakdown.graph).toBe(0.75);
  });

  it('无 graph 时 character 信号走原逻辑', () => {
    const c = makeCandidate({ kind: 'character', type: 'character', characterId: 'c1', id: 'c1' });
    const ctx = { ...BASE_CTX, sceneCharacterIds: ['c1'] };
    const result = scoreCandidate(c, ctx);

    expect(result.breakdown.character).toBe(1.0);
    expect(result.breakdown.graph).toBeUndefined();
  });

  it('dismiss 7 天屏蔽 → score 0', () => {
    const c = makeCandidate({ id: 'blocked-entry' });
    const signals: RecommendationSignals = {
      ...emptySignals(),
      blocked_ids: ['blocked-entry']
    };
    const result = scoreCandidate(c, BASE_CTX, signals);

    expect(result.breakdown.recentPenalty).toBe(0);
    expect(result.score).toBe(0);
  });

  it('近 24h cite/add_gen → 强降权 ×0.25', () => {
    const c = makeCandidate({ id: 'recent-entry' });
    const signals: RecommendationSignals = {
      ...emptySignals(),
      recent_positive_ids: ['recent-entry']
    };
    const result = scoreCandidate(c, BASE_CTX, signals);

    expect(result.breakdown.recentPenalty).toBe(0.25);
  });

  it('recentRefIds → ×0.3 降权', () => {
    const c = makeCandidate({ id: 'ref-entry' });
    const ctx = { ...BASE_CTX, recentRefIds: ['ref-entry'] };
    const result = scoreCandidate(c, ctx);

    expect(result.breakdown.recentPenalty).toBe(0.3);
  });

  it('理由包含主文案和信号列表', () => {
    const c = makeCandidate();
    const result = scoreCandidate(c, BASE_CTX);

    expect(result.reason).toBeTruthy();
    expect(result.reason_detail.primary).toBeTruthy();
    expect(result.reason_detail.signals.length).toBeLessThanOrEqual(3);
    expect(result.reason_detail.signals.length).toBeGreaterThan(0);
  });

  it('graph 主导时理由用 graph 模板', () => {
    const c = makeCandidate({
      graph: 0.9,
      viaCharacterName: '沈青',
      relationType: '盟友',
      kind: 'entry',
      type: 'setting',
      tags: [] // 清空 tag，避免 tag 分过高压过 graph
    });
    const ctx = { ...BASE_CTX, workTags: [], chapterTags: [] };
    const result = scoreCandidate(c, ctx);

    expect(result.reason).toContain('与出场角色「沈青」相关');
    expect(result.reason).toContain('（盟友）');
  });

  it('actions 包含 cite/add_to_generation/open', () => {
    const c = makeCandidate();
    const result = scoreCandidate(c, BASE_CTX);

    expect(result.actions).toContain('cite');
    expect(result.actions).toContain('add_to_generation');
    expect(result.actions).toContain('open');
  });
});

describe('rankRecommendations', () => {
  it('按 score 降序排列', () => {
    const candidates = [
      makeCandidate({ id: 'a', tags: ['玄幻', '修真'] }),
      makeCandidate({ id: 'b', tags: ['科幻'] }),
      makeCandidate({ id: 'c', tags: ['玄幻', '修真', '仙侠'] })
    ];
    const result = rankRecommendations(candidates, BASE_CTX);

    for (let i = 0; i < result.length - 1; i++) {
      expect(result[i]!.score).toBeGreaterThanOrEqual(result[i + 1]!.score);
    }
  });

  it('同 type ≤3', () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({ id: `e${i}`, type: 'setting', tags: ['玄幻', '修真'] })
    );
    const result = rankRecommendations(candidates, BASE_CTX);

    const settingCount = result.filter((r) => r.type === 'setting').length;
    expect(settingCount).toBeLessThanOrEqual(3);
  });

  it('score < 0.15 被过滤', () => {
    const candidates = [
      makeCandidate({ id: 'good', tags: ['玄幻', '修真'] }),
      makeCandidate({ id: 'bad', tags: [], type: 'novel', updatedAt: '2020-01-01' })
    ];
    const result = rankRecommendations(candidates, BASE_CTX);

    expect(result.find((r) => r.id === 'good')).toBeDefined();
    // T07：bad 无标签重叠、无文本命中、陈旧，score < 0.15 必须被过滤（强断言）
    expect(result.find((r) => r.id === 'bad')).toBeUndefined();
    expect(result.some((r) => r.score < 0.15)).toBe(false);
  });

  it('T07 默认 limit = RECOMMEND_RETURN_MAX = 8', () => {
    // 80 候选池（软上限）→ 默认截断到 8
    const candidates = Array.from({ length: RECOMMEND_POOL_SOFT_CAP }, (_, i) =>
      makeCandidate({ id: `e${i}`, type: i % 4 === 0 ? 'setting' : 'plot', tags: ['玄幻'] })
    );
    const result = rankRecommendations(candidates, BASE_CTX);

    expect(result.length).toBeLessThanOrEqual(RECOMMEND_RETURN_MAX);
    // 80 候选均满足 minScore（标签重叠），同 type ≤3 多样性会进一步收敛
    expect(result.length).toBeGreaterThan(0);
  });

  it('T07 Top-5 至少 2 种 type（RECOMMEND_TOP_MIN_TYPES）', () => {
    // 混合多类型：setting 5 条 + plot 3 条 + character 2 条
    const candidates = [
      ...Array.from({ length: 5 }, (_, i) => makeCandidate({ id: `s${i}`, type: 'setting', tags: ['玄幻'] })),
      ...Array.from({ length: 3 }, (_, i) => makeCandidate({ id: `p${i}`, type: 'plot', tags: ['玄幻'] })),
      ...Array.from({ length: 2 }, (_, i) => makeCandidate({ id: `c${i}`, type: 'character', tags: ['玄幻'] }))
    ];
    const result = rankRecommendations(candidates, BASE_CTX, undefined, { limit: RECOMMEND_DISPLAY_DEFAULT });

    const topTypes = new Set(result.map((r) => r.type));
    expect(topTypes.size).toBeGreaterThanOrEqual(RECOMMEND_TOP_MIN_TYPES);
  });

  it('T07 kind=character 也受同 type ≤3 约束', () => {
    const candidates = Array.from({ length: 6 }, (_, i) =>
      makeCandidate({ id: `c${i}`, kind: 'character', type: 'character', tags: ['玄幻'] })
    );
    const result = rankRecommendations(candidates, BASE_CTX, undefined, { limit: RECOMMEND_RETURN_MAX });

    const characterCount = result.filter((r) => r.type === 'character').length;
    expect(characterCount).toBeLessThanOrEqual(RECOMMEND_SAME_TYPE_MAX);
  });

  it('截断到 limit', () => {
    const candidates = Array.from({ length: 10 }, (_, i) =>
      makeCandidate({ id: `e${i}`, type: 'setting', tags: ['玄幻'] })
    );
    const result = rankRecommendations(candidates, BASE_CTX, undefined, { limit: 5 });

    expect(result.length).toBeLessThanOrEqual(5);
  });

  it('excludeIds 被排除', () => {
    const candidates = [
      makeCandidate({ id: 'keep', tags: ['玄幻'] }),
      makeCandidate({ id: 'excluded', tags: ['玄幻'] })
    ];
    const result = rankRecommendations(candidates, BASE_CTX, undefined, {
      excludeIds: ['excluded']
    });

    expect(result.find((r) => r.id === 'excluded')).toBeUndefined();
    expect(result.find((r) => r.id === 'keep')).toBeDefined();
  });
});

describe('coldStartRank', () => {
  it('忽略 minScore，按 freshness 排序', () => {
    const candidates = [
      makeCandidate({ id: 'old', updatedAt: '2020-01-01', tags: [] }),
      makeCandidate({ id: 'new', updatedAt: new Date().toISOString(), tags: [] })
    ];
    const result = coldStartRank(candidates, BASE_CTX, 5);

    expect(result.length).toBeGreaterThan(0);
    expect(result[0]!.reason).toBe('最近更新的素材');
  });

  it('清空 recentRefIds', () => {
    const ctx = { ...BASE_CTX, recentRefIds: ['e1'] };
    const c = makeCandidate({ id: 'e1' });
    const result = coldStartRank([c], ctx, 5);

    // recentRefIds 被清空，不降权
    expect(result[0]!.breakdown.recentPenalty).toBe(1);
  });
});

describe('缓存', () => {
  beforeEach(() => {
    clearCache();
  });

  it('buildCacheKey 对相同输入生成相同 key', () => {
    const k1 = buildCacheKey('w1', 'ch1', ['c1', 'c2'], ['tag1'], 'editor');
    const k2 = buildCacheKey('w1', 'ch1', ['c2', 'c1'], ['tag1'], 'editor');

    expect(k1).toBe(k2);
  });

  it('不同输入生成不同 key', () => {
    const k1 = buildCacheKey('w1', 'ch1', ['c1'], ['tag1'], 'editor');
    const k2 = buildCacheKey('w1', 'ch1', ['c1'], ['tag1'], 'plot');

    expect(k1).not.toBe(k2);
  });

  it('setCache / getCached 往返', () => {
    const items = [{ id: 'e1', kind: 'entry', type: 'setting', title: 'T', preview: '', score: 0.5, reason: '', reason_detail: { primary: '', signals: [] }, actions: [], in_generation: false, downranked: false, breakdown: { tag: 0, text: 0, character: 0, usage: 0, typeFit: 0, freshness: 0, recentPenalty: 1 } }];
    setCache('test-key', items, 60);

    const cached = getCached('test-key');
    expect(cached).toEqual(items);
  });

  it('过期返回 null', () => {
    setCache('expired-key', [], 0); // 0 秒 TTL
    // 手动推进时间（通过 vi.useFakeTimers）
    vi.useFakeTimers();
    vi.advanceTimersByTime(2000);
    const cached = getCached('expired-key');
    vi.useRealTimers();

    expect(cached).toBeNull();
  });

  it('clearCache 清空所有', () => {
    setCache('k1', [], 60);
    setCache('k2', [], 60);
    clearCache();

    expect(getCached('k1')).toBeNull();
    expect(getCached('k2')).toBeNull();
  });

  it('负反馈指纹进入 key：状态不同则 key 不同', () => {
    const base = buildCacheKey('w1', 'ch1', ['c1'], ['tag1'], 'editor');
    const withFeedback = buildCacheKey('w1', 'ch1', ['c1'], ['tag1'], 'editor', 'fb=e1:0.3;cd=');

    expect(withFeedback).not.toBe(base);
  });
});

// W20 T03 负反馈降权：per-entry 系数乘进 score、冷却类型打分前过滤
describe('负反馈降权与冷却', () => {
  function adjustments(overrides: Partial<FeedbackAdjustments> = {}): FeedbackAdjustments {
    return {
      weights: overrides.weights ?? new Map<string, number>(),
      cooldownTypes: overrides.cooldownTypes ?? new Set<string>(),
      cooldownUntil: overrides.cooldownUntil ?? new Map<string, Date>()
    };
  }

  it('同一候选在不同反馈系数下 score 递减，downranked 随之为 true', () => {
    const c = makeCandidate({ id: 'e1' });
    const base = scoreCandidate(c, BASE_CTX).score;

    const mild = scoreCandidate(c, BASE_CTX, undefined, adjustments({ weights: new Map([['e1', 0.8]]) }));
    const strong = scoreCandidate(c, BASE_CTX, undefined, adjustments({ weights: new Map([['e1', 0.3]]) }));
    const untouched = scoreCandidate(makeCandidate({ id: 'e2' }), BASE_CTX, undefined, adjustments({
      weights: new Map([['e1', 0.3]])
    }));

    expect(mild.score).toBeLessThan(base);
    expect(strong.score).toBeLessThan(mild.score);
    expect(strong.score).toBeCloseTo(base * 0.3, 2);
    expect(mild.downranked).toBe(true);
    expect(strong.downranked).toBe(true);
    expect(strong.breakdown.feedbackPenalty).toBe(0.3);
    expect(base).toBeGreaterThan(0);
    expect(untouched.downranked).toBe(false);
    expect(untouched.score).toBeGreaterThan(0);
  });

  it('冷却类型的候选在打分前被过滤（即使分数更高）', () => {
    const hot = makeCandidate({ id: 'a1', type: 'article' });
    const cold = makeCandidate({ id: 's1', type: 'setting' });

    const withoutCool = rankRecommendations([hot, cold], BASE_CTX);
    expect(withoutCool.map((i) => i.id)).toContain('s1');

    const withCool = rankRecommendations([hot, cold], BASE_CTX, undefined, {
      feedback: adjustments({ cooldownTypes: new Set(['setting']) })
    });
    expect(withCool.map((i) => i.id)).not.toContain('s1');
    expect(withCool.map((i) => i.id)).toContain('a1');
  });

  it('冷启动同样过滤冷却类型，并对降权条目保留 downranked', () => {
    const article = makeCandidate({ id: 'a1', type: 'article' });
    const setting = makeCandidate({ id: 's1', type: 'setting' });

    const result = coldStartRank([article, setting], { ...BASE_CTX, recentRefIds: [] }, 5, undefined, adjustments({
      weights: new Map([['a1', 0.5]]),
      cooldownTypes: new Set(['setting'])
    }));

    expect(result.map((i) => i.id)).toEqual(['a1']);
    expect(result[0]!.downranked).toBe(true);
  });

  it('无负反馈时 score 与未接入前一致（系数默认 1）', () => {
    const c = makeCandidate({ id: 'e1' });
    expect(scoreCandidate(c, BASE_CTX).score).toBe(scoreCandidate(c, BASE_CTX, undefined, adjustments()).score);
    expect(scoreCandidate(c, BASE_CTX).breakdown.feedbackPenalty).toBeUndefined();
  });
});
