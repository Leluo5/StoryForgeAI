/**
 * Candidate pool assembly for workbench recommendations (no DB — pure merge logic).
 * Spec: 01-产品与设计/工作台推荐候选集与面板状态机.md
 *
 * Callers supply already-fetched rows from work / global / scene queries;
 * this module merges, caps, and marks hard-recall items.
 */

import type { RecommendCandidate, RecommendContext } from './workbench-recommend-score';

export type CandidatePoolSource = 'scene' | 'work' | 'global' | 'hard';

export type CandidateWithSource = RecommendCandidate & {
  source: CandidatePoolSource;
  hard?: boolean;
};

export type PoolSlices = {
  /** scene characters + 1-hop links */
  scene?: RecommendCandidate[];
  /** referenced by work / work-scoped */
  work?: RecommendCandidate[];
  /** author global fill */
  global?: RecommendCandidate[];
  /** always include (scene ids, extras) */
  hard?: RecommendCandidate[];
};

export type FetchAssembleOptions = {
  maxCandidates?: number; // soft pool cap, default 80
  preferWorkRatio?: number; // default 0.7
};

const DEFAULT_MAX = 80;
const DEFAULT_WORK_RATIO = 0.7;

function dedupeAppend(
  into: Map<string, CandidateWithSource>,
  rows: RecommendCandidate[] | undefined,
  source: CandidatePoolSource,
  hard?: boolean,
): void {
  if (!rows) return;
  for (const row of rows) {
    if (!row?.id) continue;
    const prev = into.get(row.id);
    if (prev) {
      // upgrade hard flag; prefer scene/work over global in source label
      if (hard) prev.hard = true;
      if (source === 'scene' || (source === 'work' && prev.source === 'global')) {
        prev.source = source;
      }
      continue;
    }
    into.set(row.id, { ...row, source, hard: !!hard });
  }
}

/**
 * Merge pool slices with work-first soft cap + unlimited hard recall.
 */
export function assembleCandidates(
  pools: PoolSlices,
  options: FetchAssembleOptions = {},
): CandidateWithSource[] {
  const maxSoft = options.maxCandidates ?? DEFAULT_MAX;
  const workRatio = options.preferWorkRatio ?? DEFAULT_WORK_RATIO;
  const workQuota = Math.floor(maxSoft * workRatio);

  const map = new Map<string, CandidateWithSource>();

  // hard first
  dedupeAppend(map, pools.hard, 'hard', true);
  dedupeAppend(map, pools.scene, 'scene', true);

  const soft = new Map<string, CandidateWithSource>();
  dedupeAppend(soft, pools.work, 'work');
  dedupeAppend(soft, pools.global, 'global');

  // remove already hard-included from soft consideration for quota accounting
  for (const id of map.keys()) soft.delete(id);

  const workRows = [...soft.values()].filter((c) => c.source === 'work');
  const globalRows = [...soft.values()].filter((c) => c.source === 'global');

  let softCount = 0;
  for (const row of workRows) {
    if (softCount >= workQuota) break;
    map.set(row.id, row);
    softCount++;
  }
  for (const row of globalRows) {
    if (softCount >= maxSoft) break;
    if (map.has(row.id)) continue;
    map.set(row.id, row);
    softCount++;
  }
  // if work under-filled, already filled with global above up to maxSoft

  // if still room and work left
  if (softCount < maxSoft) {
    for (const row of workRows) {
      if (softCount >= maxSoft) break;
      if (map.has(row.id)) continue;
      map.set(row.id, row);
      softCount++;
    }
  }

  return [...map.values()];
}

/**
 * Tag-overlap filter helper for pre-trimming work/global queries in app layer.
 */
export function filterByTagOverlap(
  rows: RecommendCandidate[],
  tagSlugs: string[],
  limit: number,
): RecommendCandidate[] {
  if (!tagSlugs.length) return rows.slice(0, limit);
  const set = new Set(tagSlugs.map((t) => t.trim().toLowerCase()));
  const hit: RecommendCandidate[] = [];
  const rest: RecommendCandidate[] = [];
  for (const r of rows) {
    const tags = (r.tags ?? []).map((t) => t.toLowerCase());
    if (tags.some((t) => set.has(t))) hit.push(r);
    else rest.push(r);
  }
  return [...hit, ...rest].slice(0, limit);
}

export type AssembleMeta = {
  total: number;
  hard: number;
  work: number;
  global: number;
  scene: number;
};

export function summarizePool(rows: CandidateWithSource[]): AssembleMeta {
  const meta: AssembleMeta = { total: rows.length, hard: 0, work: 0, global: 0, scene: 0 };
  for (const r of rows) {
    if (r.hard || r.source === 'hard') meta.hard++;
    if (r.source === 'work') meta.work++;
    if (r.source === 'global') meta.global++;
    if (r.source === 'scene') meta.scene++;
  }
  return meta;
}

/** Build hard list from context ids + optional extras */
export function hardIdsFromContext(
  ctx: Pick<RecommendContext, 'sceneCharacterIds'>,
  extraEntryIds?: string[],
): string[] {
  return [...new Set([...(ctx.sceneCharacterIds ?? []), ...(extraEntryIds ?? [])])];
}
