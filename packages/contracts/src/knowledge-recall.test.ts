// 分层软召回 A–E 契约单测（卷 F §3.2 / §3.4）：
// 参数默认值与上限、分数模型（层基础分 / 标签命中 / 近 7 天）、去重（同 id 多层命中取最小档）、
// 配额裁剪（preferWorkRatio / includeGlobal / maxCandidates）与空结果。
import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_RECALL_DEFAULT_MAX_CANDIDATES,
  KNOWLEDGE_RECALL_GLOBAL_RECENT_DAYS,
  KNOWLEDGE_RECALL_INCLUDE_GLOBAL,
  KNOWLEDGE_RECALL_PREFER_WORK_RATIO,
  KNOWLEDGE_RECALL_REASON_LABELS,
  KNOWLEDGE_RECALL_REASONS,
  KNOWLEDGE_RECALL_TIER_BASE_SCORE,
  KNOWLEDGE_RECALL_TIER_LIMITS,
  KNOWLEDGE_RECALL_WORK_RECENT_DAYS,
  KNOWLEDGE_RECALL_WORK_TAG_LIMIT,
  mergeRecallRows,
  recallTierLimit,
  resolveKnowledgeRecallOptions,
  scoreRecallHit,
  selectRecallCandidates,
  summarizeRecallTiers,
  type KnowledgeRecallRow
} from './knowledge-recall';

const NOW = Date.parse('2026-12-22T00:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number): string => new Date(NOW - days * DAY).toISOString();

function row(overrides: Partial<KnowledgeRecallRow> & { id: string; tier: KnowledgeRecallRow['tier'] }): KnowledgeRecallRow {
  return {
    title: `条目-${overrides.id}`,
    entry_type: 'setting',
    original_text: `正文-${overrides.id}`,
    updated_at: daysAgo(1),
    pinned: false,
    tag_hits: 0,
    ...overrides
  } as KnowledgeRecallRow;
}

describe('分层软召回 A–E 参数（卷 F §3.2 / §3.4）', () => {
  it('五档取数上限与文档一致：A40 / B20 / C15 / D20 / E10', () => {
    expect(KNOWLEDGE_RECALL_TIER_LIMITS).toEqual({ A: 40, B: 20, C: 15, D: 20, E: 10 });
  });

  it('默认参数与文档一致：maxCandidates 80 / workTagLimit 40 / preferWorkRatio 0.7 / includeGlobal true', () => {
    expect(KNOWLEDGE_RECALL_DEFAULT_MAX_CANDIDATES).toBe(80);
    expect(KNOWLEDGE_RECALL_WORK_TAG_LIMIT).toBe(40);
    expect(KNOWLEDGE_RECALL_PREFER_WORK_RATIO).toBe(0.7);
    expect(KNOWLEDGE_RECALL_INCLUDE_GLOBAL).toBe(true);
    expect(KNOWLEDGE_RECALL_WORK_RECENT_DAYS).toBe(30);
    expect(KNOWLEDGE_RECALL_GLOBAL_RECENT_DAYS).toBe(14);
    expect(resolveKnowledgeRecallOptions({})).toMatchObject({
      maxCandidates: 80,
      workTagLimit: 40,
      preferWorkRatio: 0.7,
      includeGlobal: true
    });
  });

  it('参数越界夹紧：maxCandidates 1–200、workTagLimit 1–80、ratio 0–1', () => {
    expect(resolveKnowledgeRecallOptions({ maxCandidates: 0, workTagLimit: 999, preferWorkRatio: 3 })).toMatchObject({
      maxCandidates: 1,
      workTagLimit: 80,
      preferWorkRatio: 1
    });
    expect(resolveKnowledgeRecallOptions({ maxCandidates: 1000, workTagLimit: -5, preferWorkRatio: -1 })).toMatchObject({
      maxCandidates: 200,
      workTagLimit: 1,
      preferWorkRatio: 0
    });
    expect(recallTierLimit('A', { workTagLimit: 12 })).toBe(12);
    expect(recallTierLimit('E', { workTagLimit: 12 })).toBe(KNOWLEDGE_RECALL_TIER_LIMITS.E);
  });

  it('原因码与可读文案一一对应（五档）', () => {
    expect(Object.keys(KNOWLEDGE_RECALL_REASONS).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    for (const code of Object.values(KNOWLEDGE_RECALL_REASONS)) {
      expect(KNOWLEDGE_RECALL_REASON_LABELS[code]?.length ?? 0).toBeGreaterThan(0);
    }
  });
});

describe('scoreRecallHit：层基础分 + 标签命中 + 近 7 天', () => {
  it('无标签、超 7 天：等于层基础分', () => {
    for (const tier of ['A', 'B', 'C', 'D', 'E'] as const) {
      expect(scoreRecallHit({ tier, tagHits: 0, updatedAt: daysAgo(10), now: NOW })).toBe(
        KNOWLEDGE_RECALL_TIER_BASE_SCORE[tier]
      );
    }
  });

  it('A 层高于 B/C/D/E（层间排序依据）', () => {
    expect(KNOWLEDGE_RECALL_TIER_BASE_SCORE.A).toBeGreaterThan(KNOWLEDGE_RECALL_TIER_BASE_SCORE.C);
    expect(KNOWLEDGE_RECALL_TIER_BASE_SCORE.C).toBeGreaterThan(KNOWLEDGE_RECALL_TIER_BASE_SCORE.B);
    expect(KNOWLEDGE_RECALL_TIER_BASE_SCORE.B).toBeGreaterThan(KNOWLEDGE_RECALL_TIER_BASE_SCORE.D);
    expect(KNOWLEDGE_RECALL_TIER_BASE_SCORE.D).toBeGreaterThan(KNOWLEDGE_RECALL_TIER_BASE_SCORE.E);
  });

  it('标签命中每 1 个 +0.05、最多计 3 个；近 7 天 +0.05；结果夹在 0–1', () => {
    expect(scoreRecallHit({ tier: 'A', tagHits: 1, updatedAt: daysAgo(10), now: NOW })).toBeCloseTo(0.85, 4);
    expect(scoreRecallHit({ tier: 'A', tagHits: 3, updatedAt: daysAgo(10), now: NOW })).toBeCloseTo(0.95, 4);
    // 超过 3 个不再加分
    expect(scoreRecallHit({ tier: 'E', tagHits: 9, updatedAt: daysAgo(10), now: NOW })).toBeCloseTo(0.4, 4);
    // 7 天边界内加分、边界外不加
    expect(scoreRecallHit({ tier: 'B', tagHits: 0, updatedAt: daysAgo(7), now: NOW })).toBeCloseTo(0.55, 4);
    expect(scoreRecallHit({ tier: 'B', tagHits: 0, updatedAt: daysAgo(7.01), now: NOW })).toBeCloseTo(0.5, 4);
    // 上限 1
    expect(scoreRecallHit({ tier: 'A', tagHits: 3, updatedAt: daysAgo(0), now: NOW })).toBe(1);
  });
});

describe('mergeRecallRows：按 id 去重，主档位取最小字母', () => {
  it('同一 id 在 A、B 两层命中 → 主档 A，tiers 升序，分数按 A 计算', () => {
    const hits = mergeRecallRows(
      [
        row({ id: 'e1', tier: 'B', tag_hits: 0, updated_at: daysAgo(2) }),
        row({ id: 'e1', tier: 'A', tag_hits: 2, updated_at: daysAgo(2) })
      ],
      { now: NOW }
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      id: 'e1',
      tier: 'A',
      tiers: ['A', 'B'],
      pool: 'work',
      tag_hits: 2,
      reason: 'work_tag_overlap',
      reason_label: '作品库标签命中',
      reasons: ['work_tag_overlap', 'work_recent_update']
    });
    // 0.80（A 基础分）+ 2×0.05（标签命中）+ 0.05（2 天前更新）
    expect(hits[0]!.score).toBeCloseTo(0.95, 4);
  });

  it('D 层命中计入 global 池；多层命中取最新 updated_at', () => {
    const hits = mergeRecallRows(
      [
        row({ id: 'g1', tier: 'E', updated_at: daysAgo(3) }),
        row({ id: 'g1', tier: 'D', updated_at: daysAgo(9), tag_hits: 1 })
      ],
      { now: NOW }
    );
    expect(hits[0]).toMatchObject({ pool: 'global', tier: 'D', tiers: ['D', 'E'] });
    expect(hits[0]!.updated_at).toBe(daysAgo(3));
  });

  it('按分数降序、同分按 updated_at 降序、再按 id 升序（全序稳定）', () => {
    const hits = mergeRecallRows(
      [
        row({ id: 'b', tier: 'B', tag_hits: 0, updated_at: daysAgo(3) }),
        row({ id: 'a', tier: 'B', tag_hits: 0, updated_at: daysAgo(3) }),
        row({ id: 'z', tier: 'A', tag_hits: 0, updated_at: daysAgo(20) })
      ],
      { now: NOW }
    );
    expect(hits.map((hit) => hit.id)).toEqual(['z', 'a', 'b']);
  });

  it('空结果 → 空数组；缺 id 的行忽略', () => {
    expect(mergeRecallRows([], { now: NOW })).toEqual([]);
    expect(mergeRecallRows([row({ id: '', tier: 'A' })], { now: NOW })).toEqual([]);
  });
});

describe('selectRecallCandidates：配额裁剪', () => {
  const rows: KnowledgeRecallRow[] = [
    ...Array.from({ length: 100 }, (_, index) => row({ id: `w${String(index).padStart(3, '0')}`, tier: 'A', tag_hits: 1 })),
    ...Array.from({ length: 100 }, (_, index) => row({ id: `g${String(index).padStart(3, '0')}`, tier: 'D', tag_hits: 1 }))
  ];

  it('work 充足：先取 work 配额（80×0.7=56），global 补到 80', () => {
    const hits = mergeRecallRows(rows, { now: NOW });
    const selection = selectRecallCandidates(hits, { now: NOW });
    expect(selection.hits).toHaveLength(80);
    expect(selection.workQuota).toBe(56);
    expect(selection.hits.filter((hit) => hit.pool === 'work')).toHaveLength(56);
    expect(selection.hits.filter((hit) => hit.pool === 'global')).toHaveLength(24);
    expect(selection.truncated).toBe(true);
    expect(selection.dropped).toBe(120);
  });

  it('work 不足：global 补位，总长仍不超过 maxCandidates', () => {
    const small = mergeRecallRows(
      [
        ...Array.from({ length: 5 }, (_, index) => row({ id: `w${index}`, tier: 'B' })),
        ...Array.from({ length: 100 }, (_, index) => row({ id: `g${index}`, tier: 'E' }))
      ],
      { now: NOW }
    );
    const selection = selectRecallCandidates(small, { now: NOW, maxCandidates: 20 });
    expect(selection.hits).toHaveLength(20);
    expect(selection.hits.filter((hit) => hit.pool === 'work')).toHaveLength(5);
    expect(selection.hits.filter((hit) => hit.pool === 'global')).toHaveLength(15);
  });

  it('includeGlobal=false：global 层一条不进', () => {
    const hits = mergeRecallRows(rows, { now: NOW });
    const selection = selectRecallCandidates(hits, { now: NOW, includeGlobal: false });
    expect(selection.hits.every((hit) => hit.pool === 'work')).toBe(true);
    expect(selection.hits).toHaveLength(80);
  });

  it('总数未超上限 → truncated=false', () => {
    const hits = mergeRecallRows([row({ id: 'x', tier: 'A' })], { now: NOW });
    const selection = selectRecallCandidates(hits, { now: NOW });
    expect(selection).toMatchObject({ truncated: false, dropped: 0 });
  });

  it('summarizeRecallTiers：五档全量输出（含 0）', () => {
    const hits = mergeRecallRows([row({ id: 'x', tier: 'A' }), row({ id: 'y', tier: 'E' })], { now: NOW });
    expect(summarizeRecallTiers(hits)).toEqual({ A: 1, B: 0, C: 0, D: 0, E: 1 });
    expect(summarizeRecallTiers([])).toEqual({ A: 0, B: 0, C: 0, D: 0, E: 0 });
  });
});
