// M-Rec-1 T03 六项权重打分、多样性、截断、理由、缓存
// 依据：docs/02-技术与架构/workbench-recommend-score.ts（MVP 参考实现）
//   + docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §2.4（graph max 合并）
//   + docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §三（打分公式）
// 六项权重：tag .30 / text .25 / character .20 / usage .10 / typeFit .10 / freshness .05
// graph 不新增权重，按 max(character, graph) 并入 character 通道（经验 100008169）
// recentPenalty：近 24h cite/add_gen ×0.25–0.4；dismiss 7 天屏蔽；recentRefIds ×0.3
// 排序：score 降序 → 同 type ≤3 → 前 5 至少 2 种 type → score <0.15 不展示

import { Injectable } from '@nestjs/common';
import {
  RECOMMEND_WEIGHTS,
  RECOMMEND_RETURN_MAX,
  RECOMMEND_DISPLAY_DEFAULT,
  RECOMMEND_SAME_TYPE_MAX,
  RECOMMEND_TOP_WINDOW,
  RECOMMEND_TOP_MIN_TYPES,
  RECOMMEND_MIN_SCORE,
  RECOMMEND_PENALTY_MIN,
  RECOMMEND_PENALTY_MAX,
  RECOMMEND_RECENT_REF_MULTIPLIER
} from '@storyforge/contracts';
import { mergeGraphSignal } from './graph-signal';
import type { RecommendationSignals } from './recommendation-events.service';
import type { FeedbackAdjustments } from './recommendation-feedback.service';

// ───────────────────────────── 类型定义 ─────────────────────────────

/** 打分输入候选（从各召回池合并后的统一格式） */
export interface ScoringCandidate {
  id: string;
  kind: 'entry' | 'character';
  type: string;
  title: string;
  preview?: string;
  tags?: string[];
  /** character entry id（kind=character 时） */
  characterId?: string;
  linkedNames?: string[];
  linkedIds?: string[];
  updatedAt?: string;
  referenced?: boolean;
  /** graph 一跳分量（T02 产出，0–1） */
  graph?: number;
  viaCharacterId?: string;
  viaCharacterName?: string;
  relationType?: string;
}

/** 打分上下文 */
export interface ScoringContext {
  surface: string;
  taskType?: string;
  textWindow?: string;
  sceneCharacterIds?: string[];
  sceneCharacterNames?: string[];
  workTags?: string[];
  chapterTags?: string[];
  windowTagHints?: string[];
  recentRefIds?: string[];
}

/** 六项信号分解 + graph 扩展 */
export interface ScoreBreakdown {
  tag: number;
  text: number;
  character: number;
  usage: number;
  typeFit: number;
  freshness: number;
  recentPenalty: number;
  /** M-Rec-1：图谱一跳分量（可选） */
  graph?: number;
  /** W20 T03：负反馈降权系数乘子（1 表示未降权；仅在 <1 时写入） */
  feedbackPenalty?: number;
}

/** 理由信号条目 */
export interface ReasonSignal {
  key: string;
  label: string;
  value: number;
}

/** 打分后的推荐项 */
export interface ScoredRecommendation {
  id: string;
  kind: string;
  type: string;
  title: string;
  preview: string;
  score: number;
  reason: string;
  reason_detail: {
    primary: string;
    signals: ReasonSignal[];
  };
  actions: string[];
  in_generation: boolean;
  /** W20 T03：因负反馈降权（卡片标注「因此前忽略已降权」） */
  downranked: boolean;
  breakdown: ScoreBreakdown;
}

/** 排序选项 */
export interface RankOptions {
  limit?: number;
  minScore?: number;
  excludeIds?: string[];
  maxPerType?: number;
  diversifyMinTypes?: number;
  topWindow?: number;
  topMinTypes?: number;
  /** W20 T03：负反馈降权状态（冷却类型在打分前过滤） */
  feedback?: FeedbackAdjustments;
}

// ───────────────────────────── 常量 ─────────────────────────────

const USAGE_BOOST = new Set(['可引用', '核心设定', 'keysetting', 'citable']);
const USAGE_PENALTY = new Set(['已归档', 'archived']);

const TYPE_FIT: Record<string, Record<string, number>> = {
  editor: {
    technique: 1, setting: 0.95, inspiration: 0.9, article: 0.7,
    character: 0.75, novel: 0.6, plot_template: 0.65
  },
  plot: {
    plot_template: 1, novel: 0.85, character: 0.8, setting: 0.7, technique: 0.6
  },
  role_map: { character: 1, novel: 0.7, setting: 0.55 },
  roleplay: { character: 1, setting: 0.8, technique: 0.7, novel: 0.5 }
};

// ───────────────────────────── 工具函数 ─────────────────────────────

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, '');
}

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const t = text.toLowerCase();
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

function contextTagSet(ctx: ScoringContext): Set<string> {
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

function textSim(c: ScoringCandidate, window?: string): number {
  if (!window?.trim()) return 0;
  const doc = `${c.title} ${c.preview ?? ''}`;
  return jaccard(tokenize(window), tokenize(doc));
}

/** character 信号：scene 角色档案/关联（旧逻辑保持，graph 在外层 max 合并） */
function characterSignal(c: ScoringCandidate, ctx: ScoringContext): number {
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
  if (!tags?.length) return 0.4;
  let s = 0.5;
  for (const t of tags) {
    const n = norm(t);
    if ([...USAGE_BOOST].some((u) => norm(u) === n || n.includes(norm(u)))) s = Math.max(s, 1);
    if ([...USAGE_PENALTY].some((u) => norm(u) === n)) s = Math.min(s, 0.15);
  }
  return s;
}

function typeFit(surface: string, type: string): number {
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

// ───────────────────────────── 理由生成 ─────────────────────────────

/** 主理由 + 信号列表（最多 3 条） */
function buildReason(
  b: ScoreBreakdown,
  c: ScoringCandidate,
  ctx: ScoringContext
): { reason: string; detail: ScoredRecommendation['reason_detail'] } {
  const ctxTags = contextTagSet(ctx);
  const tagHit = (c.tags ?? []).find((t) => ctxTags.has(norm(t)));

  // graph 优先：graph ≥ character 且 graph 有一定强度时，用 graph 模板（详细设计 §2.5）
  const graphDominant = b.graph != null && b.graph >= b.character && b.graph >= 0.5;

  const parts: Array<{ v: number; text: string; key: string }> = [
    {
      v: graphDominant ? (b.graph ?? 0) : b.character,
      text: graphDominant
        ? `与出场角色「${c.viaCharacterName ?? c.title}」相关${c.relationType ? `（${c.relationType}）` : ''}`
        : `出场角色「${ctx.sceneCharacterNames?.[0] ?? c.title}」的档案/相关设定`,
      key: graphDominant ? 'graph' : 'character'
    },
    {
      v: b.tag,
      text: tagHit ? `与本章标签「${tagHit}」相关` : '与作品标签相关',
      key: 'tag'
    },
    { v: b.text, text: '与当前段落内容相关', key: 'text' },
    { v: b.usage, text: '标记为可引用素材', key: 'usage' },
    {
      v: b.typeFit,
      text: ({
        editor: '适合当前写作场景', plot: '适合当前情节场景',
        role_map: '适合角色版图场景', roleplay: '适合角色对话场景'
      } as Record<string, string>)[ctx.surface] ?? '适合当前场景',
      key: 'typeFit'
    },
    { v: b.freshness, text: '最近更新的素材', key: 'freshness' }
  ];

  parts.sort((a, b) => b.v - a.v);

  const signals: ReasonSignal[] = parts
    .filter((p) => p.v >= 0.15)
    .slice(0, 3)
    .map((p) => ({ key: p.key, label: p.text, value: Math.round(p.v * 100) / 100 }));

  // graph dominant 时强制用 graph 模板，不被其他高 v 信号（如 freshness）压过
  const graphPart = parts.find((p) => p.key === 'graph');
  const primary = graphDominant && graphPart
    ? graphPart.text
    : ((parts[0]?.v ?? 0) >= 0.15 ? parts[0]!.text : '最近更新的素材');

  return {
    reason: primary,
    detail: { primary, signals }
  };
}

// ───────────────────────────── 打分核心 ─────────────────────────────

/** 对单个候选打分 */
export function scoreCandidate(
  c: ScoringCandidate,
  ctx: ScoringContext,
  signals?: RecommendationSignals,
  feedback?: FeedbackAdjustments
): ScoredRecommendation {
  const ctxTags = contextTagSet(ctx);

  // character 信号：旧逻辑 + graph max 合并（经验 100008169 就地 guard）
  const rawCharacter = characterSignal(c, ctx);
  const character = mergeGraphSignal(rawCharacter, c.graph);

  const breakdown: ScoreBreakdown = {
    tag: tagOverlap(c.tags, ctxTags),
    text: textSim(c, ctx.textWindow),
    character,
    usage: usageSignal(c.tags),
    typeFit: typeFit(ctx.surface, c.type),
    freshness: freshness(c.updatedAt),
    recentPenalty: 1
  };
  if (c.graph != null) {
    breakdown.graph = c.graph;
  }

  // recentPenalty 乘子
  if (signals?.blocked_ids.includes(c.id)) {
    // dismiss 7 天屏蔽 → 0 分
    breakdown.recentPenalty = 0;
  } else if (signals?.recent_positive_ids.includes(c.id)) {
    // 近 24h cite/add_gen → 强降权
    breakdown.recentPenalty = RECOMMEND_PENALTY_MIN;
  } else if ((ctx.recentRefIds ?? []).includes(c.id)) {
    breakdown.recentPenalty = RECOMMEND_RECENT_REF_MULTIPLIER;
  }

  let score =
    RECOMMEND_WEIGHTS.tag * breakdown.tag +
    RECOMMEND_WEIGHTS.text * breakdown.text +
    RECOMMEND_WEIGHTS.character * breakdown.character +
    RECOMMEND_WEIGHTS.usage * breakdown.usage +
    RECOMMEND_WEIGHTS.typeFit * breakdown.typeFit +
    RECOMMEND_WEIGHTS.freshness * breakdown.freshness;

  score *= breakdown.recentPenalty;

  // W20 T03 负反馈降权：per-entry 系数乘进最终 score（只降权不屏蔽）
  const feedbackWeight = feedback?.weights.get(c.id) ?? 1;
  if (feedbackWeight < 1) {
    breakdown.feedbackPenalty = feedbackWeight;
    score *= feedbackWeight;
  }

  score = Math.max(0, Math.min(1, score)); // clamp [0, 1]
  score = Math.round(score * 1000) / 1000;

  const { reason, detail } = buildReason(breakdown, c, ctx);

  const actions: string[] = ['open'];
  if (c.kind === 'entry' || c.type !== 'relation') {
    actions.unshift('cite');
  }
  actions.splice(1, 0, 'add_to_generation');

  return {
    id: c.id,
    kind: c.kind,
    type: c.type,
    title: c.title,
    preview: c.preview ?? '',
    score,
    reason,
    reason_detail: detail,
    actions: [...new Set(actions)],
    in_generation: false,
    downranked: feedbackWeight < 1,
    breakdown
  };
}

/** 排序 + 多样性 + 截断 */
export function rankRecommendations(
  candidates: ScoringCandidate[],
  ctx: ScoringContext,
  signals?: RecommendationSignals,
  options?: RankOptions
): ScoredRecommendation[] {
  const limit = options?.limit ?? RECOMMEND_RETURN_MAX;
  const minScore = options?.minScore ?? RECOMMEND_MIN_SCORE;
  const exclude = new Set(options?.excludeIds ?? []);
  const maxPerType = options?.maxPerType ?? RECOMMEND_SAME_TYPE_MAX;
  const diversifyMinTypes = options?.diversifyMinTypes ?? RECOMMEND_TOP_MIN_TYPES;
  const topWindow = options?.topWindow ?? RECOMMEND_TOP_WINDOW;
  const topMinTypes = options?.topMinTypes ?? RECOMMEND_TOP_MIN_TYPES;
  const feedback = options?.feedback;
  // W20 T03：冷却中的 entry_type 在打分前整类过滤（只降权不屏蔽的例外——冷却期不推荐该类型）
  const cooldownTypes = feedback?.cooldownTypes ?? new Set<string>();

  const scored = candidates
    .filter((c) => !exclude.has(c.id))
    .filter((c) => !cooldownTypes.has(c.type))
    .map((c) => scoreCandidate(c, ctx, signals, feedback))
    .filter((s) => s.score >= minScore)
    .sort((a, b) => b.score - a.score);

  const typeCount = new Map<string, number>();
  const picked: ScoredRecommendation[] = [];
  const deferred: ScoredRecommendation[] = [];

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

  // Top-N 多样性保障：前 topWindow 至少 topMinTypes 种 type
  const topSlice = picked.slice(0, topWindow);
  const topTypes = new Set(topSlice.map((p) => p.type));
  if (topTypes.size < topMinTypes && picked.length < limit) {
    for (const d of deferred) {
      if (topTypes.has(d.type)) continue;
      picked.push(d);
      topTypes.add(d.type);
      if (picked.length >= limit || topTypes.size >= topMinTypes) break;
    }
  }

  // fill remaining from deferred（仍受 maxPerType 约束，避免同类型溢出）
  for (const d of deferred) {
    if (picked.length >= limit) break;
    if (picked.some((p) => p.id === d.id)) continue;
    const n = typeCount.get(d.type) ?? 0;
    if (n >= maxPerType) continue;
    typeCount.set(d.type, n + 1);
    picked.push(d);
  }

  return picked.slice(0, limit).sort((a, b) => b.score - a.score);
}

/** 冷启动：忽略 minScore，优先近更新 + 可引用；dismiss 屏蔽与负反馈冷却仍生效 */
export function coldStartRank(
  candidates: ScoringCandidate[],
  ctx: ScoringContext,
  limit = RECOMMEND_DISPLAY_DEFAULT,
  signals?: RecommendationSignals,
  feedback?: FeedbackAdjustments
): ScoredRecommendation[] {
  const ctx2: ScoringContext = { ...ctx, recentRefIds: [] };
  const cooldownTypes = feedback?.cooldownTypes ?? new Set<string>();
  return candidates
    .filter((c) => !cooldownTypes.has(c.type))
    .map((c) => scoreCandidate(c, ctx2, signals, feedback))
    .filter((s) => s.score > 0) // dismiss 屏蔽 score=0 被排除
    .sort((a, b) => {
      const ua = USAGE_BOOST.has(norm((a.breakdown as ScoreBreakdown & { tags?: string[] }).tags?.[0] ?? '')) ? 1 : 0;
      const ub = USAGE_BOOST.has(norm((b.breakdown as ScoreBreakdown & { tags?: string[] }).tags?.[0] ?? '')) ? 1 : 0;
      if (ub !== ua) return ub - ua;
      return b.breakdown.freshness - a.breakdown.freshness || b.score - a.score;
    })
    .slice(0, limit)
    .map((x) => ({ ...x, reason: '最近更新的素材' }));
}

// ───────────────────────────── 缓存 ─────────────────────────────

interface CacheEntry {
  items: ScoredRecommendation[];
  expiresAt: number;
}

const cacheStore = new Map<string, CacheEntry>();

/** 生成缓存 key（feedbackSignature 非空时进入 key，避免负反馈状态变化后命中旧结果） */
export function buildCacheKey(
  workId: string,
  chapterId: string | undefined,
  sceneIds: string[],
  tagSet: string[],
  surface: string,
  feedbackSignature = ''
): string {
  const parts = [
    workId,
    chapterId ?? '',
    sceneIds.sort().join(','),
    tagSet.sort().join(','),
    surface
  ];
  if (feedbackSignature) parts.push(feedbackSignature);
  return parts.join('|');
}

/** 读缓存（过期返回 null） */
export function getCached(key: string): ScoredRecommendation[] | null {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cacheStore.delete(key);
    return null;
  }
  return entry.items;
}

/** 写缓存 */
export function setCache(key: string, items: ScoredRecommendation[], ttlSeconds: number): void {
  cacheStore.set(key, { items, expiresAt: Date.now() + ttlSeconds * 1000 });
}

/** 清空缓存（测试用） */
export function clearCache(): void {
  cacheStore.clear();
}

// ───────────────────────────── NestJS 服务 ─────────────────────────────

@Injectable()
export class ScoringService {
  /** 打分并排序截断 */
  rank(
    candidates: ScoringCandidate[],
    ctx: ScoringContext,
    signals?: RecommendationSignals,
    options?: RankOptions
  ): ScoredRecommendation[] {
    return rankRecommendations(candidates, ctx, signals, options);
  }

  /** 冷启动推荐 */
  coldStart(
    candidates: ScoringCandidate[],
    ctx: ScoringContext,
    limit?: number,
    signals?: RecommendationSignals,
    feedback?: FeedbackAdjustments
  ): ScoredRecommendation[] {
    return coldStartRank(candidates, ctx, limit, signals, feedback);
  }

  /** 单个候选打分 */
  score(
    candidate: ScoringCandidate,
    ctx: ScoringContext,
    signals?: RecommendationSignals
  ): ScoredRecommendation {
    return scoreCandidate(candidate, ctx, signals);
  }
}
