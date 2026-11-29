/**
 * Workbench intelligent recommendation — rule-based scoring (MVP, no LLM).
 * Spec: 01-产品与设计/工作台智能推荐优化方案.md
 */

export type RecommendSurface = 'editor' | 'plot' | 'role_map' | 'roleplay';

export type RecommendContext = {
  workId: string;
  chapterId?: string;
  textWindow?: string;
  sceneCharacterIds?: string[];
  sceneCharacterNames?: string[];
  workTags?: string[];
  chapterTags?: string[];
  /** slug[] derived from text window (optional, precomputed) */
  windowTagHints?: string[];
  recentRefIds?: string[];
  surface: RecommendSurface;
  taskType?: 'scene_write' | 'roleplay' | 'plot_derive' | 'duet';
};

export type RecommendCandidate = {
  id: string;
  kind: 'knowledge' | 'character' | 'relation' | 'technique' | 'plot_beat';
  type: string;
  title: string;
  preview?: string;
  tags?: string[];
  /** character entry id if kind=character */
  characterId?: string;
  /** names mentioned in structured (e.g. novel characters) */
  linkedNames?: string[];
  linkedIds?: string[];
  updatedAt?: string; // ISO
  referenced?: boolean;
};

export type ScoreBreakdown = {
  tag: number;
  text: number;
  character: number;
  usage: number;
  typeFit: number;
  freshness: number;
  recentPenalty: number; // multiplier 0–1
};

export type ScoredItem = {
  id: string;
  kind: RecommendCandidate['kind'];
  type: string;
  title: string;
  preview?: string;
  tags?: string[];
  score: number;
  reason: string;
  breakdown: ScoreBreakdown;
  actions: Array<'cite' | 'add_to_generation' | 'open'>;
};

export const DEFAULT_WEIGHTS = {
  tag: 0.3,
  text: 0.25,
  character: 0.2,
  usage: 0.1,
  typeFit: 0.1,
  freshness: 0.05,
} as const;

const USAGE_BOOST = new Set(['可引用', '核心设定', 'keysetting', 'citable']);
const USAGE_PENALTY = new Set(['已归档', 'archived']);

const TYPE_FIT: Record<RecommendSurface, Record<string, number>> = {
  editor: {
    technique: 1,
    setting: 0.95,
    inspiration: 0.9,
    article: 0.7,
    character: 0.75,
    novel: 0.6,
    plot_template: 0.65,
  },
  plot: {
    plot_template: 1,
    novel: 0.85,
    character: 0.8,
    setting: 0.7,
    technique: 0.6,
  },
  role_map: {
    character: 1,
    novel: 0.7,
    setting: 0.55,
  },
  roleplay: {
    character: 1,
    setting: 0.8,
    technique: 0.7,
    novel: 0.5,
  },
};

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, '');
}

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const t = text.toLowerCase();
  // CJK bigrams + latin words
  const latin = t.match(/[a-z0-9_]{2,}/g) ?? [];
  for (const w of latin) out.add(w);
  const cjk = t.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i < cjk.length - 1; i++) {
    out.add(cjk.slice(i, i + 2));
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

function contextTagSet(ctx: RecommendContext): Set<string> {
  const s = new Set<string>();
  for (const x of ctx.workTags ?? []) s.add(norm(x));
  for (const x of ctx.chapterTags ?? []) s.add(norm(x));
  for (const x of ctx.windowTagHints ?? []) s.add(norm(x));
  return s;
}

function tagOverlap(entryTags: string[] | undefined, ctxTags: Set<string>): number {
  if (!entryTags?.length || !ctxTags.size) return 0;
  let hit = 0;
  for (const t of entryTags) {
    if (ctxTags.has(norm(t))) hit++;
  }
  return Math.min(1, hit / Math.max(1, Math.min(entryTags.length, ctxTags.size)));
}

function textSim(c: RecommendCandidate, window?: string): number {
  if (!window?.trim()) return 0;
  const doc = `${c.title} ${c.preview ?? ''}`;
  return jaccard(tokenize(window), tokenize(doc));
}

function characterSignal(c: RecommendCandidate, ctx: RecommendContext): number {
  const ids = new Set(ctx.sceneCharacterIds ?? []);
  const names = new Set((ctx.sceneCharacterNames ?? []).map(norm));

  if (c.kind === 'character' || c.type === 'character') {
    if (c.characterId && ids.has(c.characterId)) return 1;
    if (c.id && ids.has(c.id)) return 1;
    if (names.has(norm(c.title))) return 0.95;
  }

  let best = 0;
  for (const id of c.linkedIds ?? []) {
    if (ids.has(id)) best = Math.max(best, 0.85);
  }
  for (const n of c.linkedNames ?? []) {
    if (names.has(norm(n))) best = Math.max(best, 0.8);
  }
  return best;
}

function usageSignal(tags?: string[]): number {
  if (!tags?.length) return 0.4; // neutral-low
  let s = 0.5;
  for (const t of tags) {
    const n = norm(t);
    if ([...USAGE_BOOST].some((u) => norm(u) === n || n.includes(norm(u)))) s = Math.max(s, 1);
    if ([...USAGE_PENALTY].some((u) => norm(u) === n)) s = Math.min(s, 0.15);
  }
  return s;
}

function typeFit(surface: RecommendSurface, type: string): number {
  const m = TYPE_FIT[surface] ?? {};
  return m[type] ?? 0.5;
}

function freshness(updatedAt?: string): number {
  if (!updatedAt) return 0.4;
  const t = Date.parse(updatedAt);
  if (Number.isNaN(t)) return 0.4;
  const days = (Date.now() - t) / 86_400_000;
  if (days <= 7) return 1;
  if (days <= 30) return 0.7;
  if (days <= 90) return 0.45;
  return 0.25;
}

function primaryReason(
  b: ScoreBreakdown,
  c: RecommendCandidate,
  ctx: RecommendContext,
): string {
  const ctxTags = contextTagSet(ctx);
  const tagHit = (c.tags ?? []).find((t) => ctxTags.has(norm(t)));
  const parts: Array<{ v: number; text: string }> = [
    {
      v: b.character,
      text: `出场角色「${ctx.sceneCharacterNames?.[0] ?? c.title}」相关`,
    },
    {
      v: b.tag,
      text: tagHit ? `与本章标签「${tagHit}」相关` : '与作品标签相关',
    },
    { v: b.text, text: '与当前段落内容相关' },
    { v: b.usage, text: '标记为可引用素材' },
    {
      v: b.typeFit,
      text: (
        {
          editor: '适合当前写作场景',
          plot: '适合当前情节场景',
          role_map: '适合角色版图场景',
          roleplay: '适合角色对话场景',
        } as const
      )[ctx.surface],
    },
    { v: b.freshness, text: '最近更新的素材' },
  ];
  parts.sort((a, b) => b.v - a.v);
  if (parts[0] && parts[0].v >= 0.15) return parts[0].text;
  return '最近更新的素材';
}

export function scoreCandidate(
  c: RecommendCandidate,
  ctx: RecommendContext,
  weights: typeof DEFAULT_WEIGHTS = DEFAULT_WEIGHTS,
): ScoredItem {
  const ctxTags = contextTagSet(ctx);
  const breakdown: ScoreBreakdown = {
    tag: tagOverlap(c.tags, ctxTags),
    text: textSim(c, ctx.textWindow),
    character: characterSignal(c, ctx),
    usage: usageSignal(c.tags),
    typeFit: typeFit(ctx.surface, c.type),
    freshness: freshness(c.updatedAt),
    recentPenalty: 1,
  };

  if ((ctx.recentRefIds ?? []).includes(c.id)) {
    breakdown.recentPenalty = 0.3;
  }

  let score =
    weights.tag * breakdown.tag +
    weights.text * breakdown.text +
    weights.character * breakdown.character +
    weights.usage * breakdown.usage +
    weights.typeFit * breakdown.typeFit +
    weights.freshness * breakdown.freshness;

  score *= breakdown.recentPenalty;
  score = Math.round(score * 1000) / 1000;

  const actions: ScoredItem['actions'] = ['open'];
  if (c.kind === 'knowledge' || c.kind === 'technique' || c.type !== 'relation') {
    actions.unshift('cite');
  }
  actions.splice(1, 0, 'add_to_generation');

  return {
    id: c.id,
    kind: c.kind,
    type: c.type,
    title: c.title,
    preview: c.preview,
    tags: c.tags,
    score,
    reason: primaryReason(breakdown, c, ctx),
    breakdown,
    actions: [...new Set(actions)],
  };
}

export type RankOptions = {
  limit?: number;
  minScore?: number;
  excludeIds?: string[];
  maxPerType?: number;
  diversifyMinTypes?: number;
};

/**
 * Score, filter, diversify, truncate.
 */
export function rankRecommendations(
  candidates: RecommendCandidate[],
  ctx: RecommendContext,
  options: RankOptions = {},
): ScoredItem[] {
  const limit = options.limit ?? 8;
  const minScore = options.minScore ?? 0.15;
  const exclude = new Set(options.excludeIds ?? []);
  const maxPerType = options.maxPerType ?? 3;
  const diversifyMinTypes = options.diversifyMinTypes ?? 2;

  const scored = candidates
    .filter((c) => !exclude.has(c.id))
    .map((c) => scoreCandidate(c, ctx))
    .filter((s) => s.score >= minScore)
    .sort((a, b) => b.score - a.score);

  const typeCount = new Map<string, number>();
  const picked: ScoredItem[] = [];
  const deferred: ScoredItem[] = [];

  for (const item of scored) {
    const n = typeCount.get(item.type) ?? 0;
    if (n >= maxPerType) {
      deferred.push(item);
      continue;
    }
    typeCount.set(item.type, n + 1);
    picked.push(item);
    if (picked.length >= limit) break;
  }

  // diversify: if too few types and room, pull from deferred other types
  const types = new Set(picked.map((p) => p.type));
  if (types.size < diversifyMinTypes && picked.length < limit) {
    for (const d of deferred) {
      if (types.has(d.type)) continue;
      picked.push(d);
      types.add(d.type);
      if (picked.length >= limit || types.size >= diversifyMinTypes) break;
    }
  }

  // fill remaining from deferred
  for (const d of deferred) {
    if (picked.length >= limit) break;
    if (picked.some((p) => p.id === d.id)) continue;
    picked.push(d);
  }

  return picked.slice(0, limit).sort((a, b) => b.score - a.score);
}

/** Cold-start: ignore minScore, prefer recent + citable */
export function coldStartRank(
  candidates: RecommendCandidate[],
  ctx: RecommendContext,
  limit = 5,
): ScoredItem[] {
  const ctx2: RecommendContext = { ...ctx, recentRefIds: [] };
  const items = candidates
    .map((c) => scoreCandidate(c, ctx2))
    .sort((a, b) => {
      const ua = USAGE_BOOST.has(norm((a.tags ?? [])[0] ?? '')) ? 1 : 0;
      const ub = USAGE_BOOST.has(norm((b.tags ?? [])[0] ?? '')) ? 1 : 0;
      if (ub !== ua) return ub - ua;
      return b.breakdown.freshness - a.breakdown.freshness || b.score - a.score;
    })
    .slice(0, limit)
    .map((x) => ({ ...x, reason: '最近更新的素材' }));
  return items;
}
