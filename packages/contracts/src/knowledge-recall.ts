// 知识检索分层软召回 A–E（产品口径：docs/01-产品与设计/知识库-卷F-工作台智能推荐.md §四·三）
//
// 定位：把「候选池按层取数」的规则收敛成前后端可共用的常量与纯函数，检索服务
// （apps/api/src/knowledge/knowledge-recall.service.ts）只负责 IO，本文件不读 process.env、
// 不依赖 apps/*，因此可直接在单测里验证阈值、去重与配额。
//
// 五档（卷 F §3.2）：
//   A Work pool 中 tags 与上下文标签有交      上限 40（`workTagLimit`）
//   B Work pool 近 30 天更新                  上限 20
//   C Work pool 带「可引用」「核心设定」        上限 15
//   D Global：tags 有交                       上限 20
//   E Global：近 14 天更新                     上限 10
// 去重按 id（先命中先赢，档位取最小字母），层内排序 updated_at DESC，最终按分数降序。
import { z } from 'zod';

export const KNOWLEDGE_RECALL_TIERS = ['A', 'B', 'C', 'D', 'E'] as const;
export const knowledgeRecallTierSchema = z.enum(KNOWLEDGE_RECALL_TIERS);
export type KnowledgeRecallTier = z.infer<typeof knowledgeRecallTierSchema>;

/** 池归属：A/B/C 来自 Work pool，D/E 来自 Global pool */
export const KNOWLEDGE_RECALL_POOLS = ['work', 'global'] as const;
export type KnowledgeRecallPool = (typeof KNOWLEDGE_RECALL_POOLS)[number];

/** 每层命中原因码（写入日志 / 结果对象；不新增 HTTP 契约字段） */
export const KNOWLEDGE_RECALL_REASONS = {
  A: 'work_tag_overlap',
  B: 'work_recent_update',
  C: 'work_citable',
  D: 'global_tag_overlap',
  E: 'global_recent_update'
} as const;
export type KnowledgeRecallReason =
  (typeof KNOWLEDGE_RECALL_REASONS)[keyof typeof KNOWLEDGE_RECALL_REASONS];

/** 原因的可读文案（日志 / 调试面板；不进 Prompt） */
export const KNOWLEDGE_RECALL_REASON_LABELS: Record<KnowledgeRecallReason, string> = {
  work_tag_overlap: '作品库标签命中',
  work_recent_update: '作品库近 30 天更新',
  work_citable: '作品库标记可引用/核心设定',
  global_tag_overlap: '全局库标签命中',
  global_recent_update: '全局库近 14 天更新'
};

/** 每层取数上限（卷 F §3.2「建议条数上限」）；A 可由 `workTagLimit` 覆盖 */
export const KNOWLEDGE_RECALL_TIER_LIMITS: Record<KnowledgeRecallTier, number> = {
  A: 40,
  B: 20,
  C: 15,
  D: 20,
  E: 10
};

/** 软召回候选总量上限（卷 F §四·一「单次候选上限 80」） */
export const KNOWLEDGE_RECALL_DEFAULT_MAX_CANDIDATES = 80;
/** A 层（work tag 交集）上限（卷 F §3.4 `workTagLimit`） */
export const KNOWLEDGE_RECALL_WORK_TAG_LIMIT = 40;
/** 至少 70% 名额尝试来自 work+scene（卷 F §3.4 `preferWorkRatio`） */
export const KNOWLEDGE_RECALL_PREFER_WORK_RATIO = 0.7;
/** 默认补全局库（卷 F §3.4 `includeGlobal`） */
export const KNOWLEDGE_RECALL_INCLUDE_GLOBAL = true;
/** B 层「近 30 天更新」窗口（天） */
export const KNOWLEDGE_RECALL_WORK_RECENT_DAYS = 30;
/** E 层「近 14 天更新」窗口（天） */
export const KNOWLEDGE_RECALL_GLOBAL_RECENT_DAYS = 14;

/**
 * C 层「可引用 / 核心设定」判定词表：usage 标签名或 slug 命中即算。
 * 与 recommendation/scoring.service.ts 的 USAGE_BOOST 同源（可引用 / 核心设定 / keysetting / citable）。
 */
export const KNOWLEDGE_RECALL_CITABLE_TAGS = ['可引用', '核心设定', 'citable', 'keysetting'] as const;

/** 各层基础分（0–1，仅用于层间排序；最终入选仍受 ContextPort 预算约束） */
export const KNOWLEDGE_RECALL_TIER_BASE_SCORE: Record<KnowledgeRecallTier, number> = {
  A: 0.8,
  B: 0.5,
  C: 0.65,
  D: 0.4,
  E: 0.25
};
/** 每多命中 1 个上下文标签的加分（A/D 层有效），最多计 3 个 */
export const KNOWLEDGE_RECALL_TAG_HIT_BONUS = 0.05;
export const KNOWLEDGE_RECALL_TAG_HIT_COUNT_MAX = 3;
/** 近 7 天更新的加分（各层通用） */
export const KNOWLEDGE_RECALL_FRESH_BONUS = 0.05;
export const KNOWLEDGE_RECALL_FRESH_DAYS = 7;

const TIER_ORDER: Record<KnowledgeRecallTier, number> = { A: 0, B: 1, C: 2, D: 3, E: 4 };
const WORK_TIERS: ReadonlySet<KnowledgeRecallTier> = new Set(['A', 'B', 'C']);

/** 归一化后的取数参数（全部有默认值，越界即夹紧） */
export interface KnowledgeRecallOptions {
  maxCandidates?: number;
  workTagLimit?: number;
  includeGlobal?: boolean;
  preferWorkRatio?: number;
  /** 注入当前时间（毫秒），测试用；缺省 Date.now() */
  now?: number;
}

export interface ResolvedKnowledgeRecallOptions {
  maxCandidates: number;
  workTagLimit: number;
  includeGlobal: boolean;
  preferWorkRatio: number;
  now: number;
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** 参数解析：缺省取卷 F §3.4 默认值，越界夹紧（0 ≤ ratio ≤ 1） */
export function resolveKnowledgeRecallOptions(
  input: KnowledgeRecallOptions = {}
): ResolvedKnowledgeRecallOptions {
  const ratio = input.preferWorkRatio;
  return {
    maxCandidates: clampInt(input.maxCandidates, 1, 200, KNOWLEDGE_RECALL_DEFAULT_MAX_CANDIDATES),
    workTagLimit: clampInt(input.workTagLimit, 1, 80, KNOWLEDGE_RECALL_WORK_TAG_LIMIT),
    includeGlobal: input.includeGlobal ?? KNOWLEDGE_RECALL_INCLUDE_GLOBAL,
    preferWorkRatio:
      ratio === undefined || !Number.isFinite(ratio)
        ? KNOWLEDGE_RECALL_PREFER_WORK_RATIO
        : Math.min(1, Math.max(0, ratio)),
    now: input.now ?? Date.now()
  };
}

/** 每层生效取数上限（A 由 workTagLimit 覆盖，其余沿用建议上限） */
export function recallTierLimit(
  tier: KnowledgeRecallTier,
  options: Pick<ResolvedKnowledgeRecallOptions, 'workTagLimit'>
): number {
  return tier === 'A' ? options.workTagLimit : KNOWLEDGE_RECALL_TIER_LIMITS[tier];
}

/**
 * 单次召回结果行（DB 返回的最小字段集）。
 * 同一 id 可能在多层命中，由 `mergeRecallRows` 去重。
 */
export interface KnowledgeRecallRow {
  id: string;
  tier: KnowledgeRecallTier;
  title: string;
  entry_type: string;
  original_text: string;
  updated_at: Date | string;
  pinned: boolean;
  tag_hits: number;
  /** 可选：候选元信息（推荐候选池复用召回时需要 tags / search_text 供打分） */
  tags?: string[] | null;
  search_text?: string | null;
}

/** 归一化后的候选（带层、原因、分数，供 ContextPort 组装 reference_blocks） */
export interface KnowledgeRecallHit {
  id: string;
  /** 主档位（最小字母）：决定 reason 与基础分 */
  tier: KnowledgeRecallTier;
  /** 全部命中的档位（升序），用于解释「为什么进池」 */
  tiers: KnowledgeRecallTier[];
  reason: KnowledgeRecallReason;
  reason_label: string;
  reasons: KnowledgeRecallReason[];
  pool: KnowledgeRecallPool;
  score: number;
  tag_hits: number;
  updated_at: string;
  title: string;
  entry_type: string;
  original_text: string;
  pinned: boolean;
  /** 可选：候选标签 slug（`include_meta=true` 时由 SQL 一次聚合返回） */
  tags?: string[];
  /** 可选：全文检索文本（推荐候选池 preview 用） */
  search_text?: string;
}

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function toMs(value: Date | string): number {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}

/**
 * 命中分：层基础分 + 标签命中加分（最多 3 个）+ 近 7 天加分，夹在 0–1。
 * 纯函数，便于对阈值边界做单测。
 */
export function scoreRecallHit(params: {
  tier: KnowledgeRecallTier;
  tagHits: number;
  updatedAt: Date | string;
  now?: number;
}): number {
  const now = params.now ?? Date.now();
  const tagHits = Math.min(
    KNOWLEDGE_RECALL_TAG_HIT_COUNT_MAX,
    Math.max(0, Math.trunc(params.tagHits) || 0)
  );
  const ageDays = (now - toMs(params.updatedAt)) / 86_400_000;
  const fresh = ageDays >= 0 && ageDays <= KNOWLEDGE_RECALL_FRESH_DAYS ? KNOWLEDGE_RECALL_FRESH_BONUS : 0;
  const raw =
    KNOWLEDGE_RECALL_TIER_BASE_SCORE[params.tier] + tagHits * KNOWLEDGE_RECALL_TAG_HIT_BONUS + fresh;
  return Math.round(Math.min(1, Math.max(0, raw)) * 10_000) / 10_000;
}

/** 排序比较器：分数降序 → updated_at 降序 → id 升序（全序，避免同分抖动） */
export function compareRecallHits(left: KnowledgeRecallHit, right: KnowledgeRecallHit): number {
  if (right.score !== left.score) return right.score - left.score;
  const time = toMs(right.updated_at) - toMs(left.updated_at);
  if (time !== 0) return time;
  return left.id.localeCompare(right.id);
}

/**
 * 合并多层结果：按 id 去重，主档位取最小字母，标签命中取各层最大值，
 * updated_at 取最新一次；输出按 `compareRecallHits` 排序。
 */
export function mergeRecallRows(
  rows: KnowledgeRecallRow[],
  options: { now?: number } = {}
): KnowledgeRecallHit[] {
  const merged = new Map<
    string,
    {
      row: KnowledgeRecallRow;
      tiers: Set<KnowledgeRecallTier>;
      tagHits: number;
      updatedMs: number;
      updatedIso: string;
      tags?: string[];
      searchText?: string;
    }
  >();

  for (const row of rows) {
    if (!row?.id) continue;
    const existing = merged.get(row.id);
    if (!existing) {
      merged.set(row.id, {
        row,
        tiers: new Set([row.tier]),
        tagHits: Math.max(0, Math.trunc(row.tag_hits) || 0),
        updatedMs: toMs(row.updated_at),
        updatedIso: toIso(row.updated_at),
        ...(Array.isArray(row.tags) ? { tags: row.tags } : {}),
        ...(typeof row.search_text === 'string' ? { searchText: row.search_text } : {})
      });
      continue;
    }
    existing.tiers.add(row.tier);
    existing.tagHits = Math.max(existing.tagHits, Math.max(0, Math.trunc(row.tag_hits) || 0));
    if (!existing.tags && Array.isArray(row.tags)) existing.tags = row.tags;
    if (existing.searchText === undefined && typeof row.search_text === 'string') existing.searchText = row.search_text;
    const ms = toMs(row.updated_at);
    if (ms > existing.updatedMs) {
      existing.updatedMs = ms;
      existing.updatedIso = toIso(row.updated_at);
      existing.row = row;
    }
  }

  const hits: KnowledgeRecallHit[] = [];
  for (const entry of merged.values()) {
    const tiers = [...entry.tiers].sort((left, right) => TIER_ORDER[left] - TIER_ORDER[right]);
    const primary = tiers[0] ?? entry.row.tier;
    const reason = KNOWLEDGE_RECALL_REASONS[primary];
    hits.push({
      id: entry.row.id,
      tier: primary,
      tiers,
      reason,
      reason_label: KNOWLEDGE_RECALL_REASON_LABELS[reason],
      reasons: tiers.map((tier) => KNOWLEDGE_RECALL_REASONS[tier]),
      pool: WORK_TIERS.has(primary) ? 'work' : 'global',
      score: scoreRecallHit({
        tier: primary,
        tagHits: entry.tagHits,
        updatedAt: entry.updatedIso,
        ...(options.now !== undefined ? { now: options.now } : {})
      }),
      tag_hits: entry.tagHits,
      updated_at: entry.updatedIso,
      title: entry.row.title,
      entry_type: entry.row.entry_type,
      original_text: entry.row.original_text,
      pinned: Boolean(entry.row.pinned),
      ...(entry.tags ? { tags: entry.tags } : {}),
      ...(entry.searchText !== undefined ? { search_text: entry.searchText } : {})
    });
  }

  return hits.sort(compareRecallHits);
}

export interface KnowledgeRecallSelection {
  hits: KnowledgeRecallHit[];
  /** 因 maxCandidates / includeGlobal 被裁掉的条数 */
  dropped: number;
  truncated: boolean;
  workQuota: number;
}

/**
 * 配额裁剪（卷 F §3.4 `preferWorkRatio`）：先按 work 配额取 work 层，再补 global，
 * work 不足时用剩余 work 填满 global 放弃的名额。入参与出参都按分数降序。
 */
export function selectRecallCandidates(
  hits: KnowledgeRecallHit[],
  options: KnowledgeRecallOptions = {}
): KnowledgeRecallSelection {
  const resolved = resolveKnowledgeRecallOptions(options);
  const eligible = resolved.includeGlobal ? hits : hits.filter((hit) => hit.pool === 'work');
  const work = eligible.filter((hit) => hit.pool === 'work');
  const global = eligible.filter((hit) => hit.pool === 'global');
  const workQuota = Math.min(resolved.maxCandidates, Math.floor(resolved.maxCandidates * resolved.preferWorkRatio));

  const picked: KnowledgeRecallHit[] = [];
  const pickedIds = new Set<string>();
  const take = (hit: KnowledgeRecallHit): void => {
    if (picked.length >= resolved.maxCandidates || pickedIds.has(hit.id)) return;
    picked.push(hit);
    pickedIds.add(hit.id);
  };

  for (const hit of work.slice(0, workQuota)) take(hit);
  for (const hit of global) take(hit);
  for (const hit of work) take(hit);

  picked.sort(compareRecallHits);
  const dropped = eligible.length - picked.length;
  return { hits: picked, dropped, truncated: dropped > 0, workQuota };
}

/** 各层命中数（全 0 也返回五档，便于日志断言） */
export function summarizeRecallTiers(
  hits: readonly KnowledgeRecallHit[]
): Record<KnowledgeRecallTier, number> {
  const summary: Record<KnowledgeRecallTier, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  for (const hit of hits) summary[hit.tier] += 1;
  return summary;
}
