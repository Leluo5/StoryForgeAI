// W20 T06 · 待处理计数（右侧面板强化设计 §六；口径：复用 W21 /navigation 聚合 + 右栏客户端缓存）
// 只读：不新增计数接口，不重复统计；缓存 60 秒，切章/切作品自然失效。

import { workNavigationResponseSchema, type WorkNavigationResponse } from '@storyforge/contracts';
import { apiRequest } from '../api/client';

export const PENDING_COUNTS_TTL_MS = 60_000;

export interface PendingCounts {
  revisions: number;
  todos: number;
  comments: number;
  total: number;
  workRevisions: number;
  workTodos: number;
  workComments: number;
  workTotal: number;
}

export interface CacheStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): CacheStorage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

export function pendingCountsCacheKey(workId: string, chapterId: string): string {
  return `workbench.pending:${workId}:${chapterId || '-'}`;
}

/** 汇总当前章计数 + 全书计数；导航里找不到该章时当前章按 0 处理 */
export function summarizeNavigation(navigation: WorkNavigationResponse, chapterId: string): PendingCounts {
  const chapters = navigation.volumes.flatMap((volume) => volume.chapters);
  const current = chapters.find((chapter) => chapter.id === chapterId);
  const workRevisions = chapters.reduce((sum, chapter) => sum + chapter.pending.revisions, 0);
  const workTodos = chapters.reduce((sum, chapter) => sum + chapter.pending.todos, 0);
  const workComments = chapters.reduce((sum, chapter) => sum + chapter.pending.comments, 0);
  const revisions = current?.pending.revisions ?? 0;
  const todos = current?.pending.todos ?? 0;
  const comments = current?.pending.comments ?? 0;
  return {
    revisions, todos, comments, total: revisions + todos + comments,
    workRevisions, workTodos, workComments, workTotal: workRevisions + workTodos + workComments
  };
}

export function readCachedPendingCounts(
  workId: string,
  chapterId: string,
  storage?: CacheStorage,
  now = Date.now()
): PendingCounts | null {
  const store = storage ?? defaultStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(pendingCountsCacheKey(workId, chapterId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; counts?: Partial<PendingCounts> };
    if (typeof parsed.at !== 'number' || now - parsed.at > PENDING_COUNTS_TTL_MS) return null;
    const counts = parsed.counts;
    if (!counts || typeof counts.total !== 'number' || typeof counts.workTotal !== 'number') return null;
    return counts as PendingCounts;
  } catch {
    return null;
  }
}

export function writeCachedPendingCounts(
  workId: string,
  chapterId: string,
  counts: PendingCounts,
  storage?: CacheStorage,
  now = Date.now()
): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  try {
    store.setItem(pendingCountsCacheKey(workId, chapterId), JSON.stringify({ at: now, counts }));
  } catch {
    // 缓存写失败不影响面板
  }
}

export interface LoadPendingDeps {
  fetchNavigation?: (workId: string) => Promise<WorkNavigationResponse>;
  storage?: CacheStorage;
  now?: number;
}

/** 先读缓存（60s），未命中再拉 /navigation 并回写；请求失败返回 null，由面板显示「计数暂不可用」 */
export async function loadPendingCounts(
  workId: string,
  chapterId: string,
  deps: LoadPendingDeps = {}
): Promise<PendingCounts | null> {
  const cached = readCachedPendingCounts(workId, chapterId, deps.storage, deps.now ?? Date.now());
  if (cached) return cached;
  const fetchNavigation = deps.fetchNavigation ?? ((id: string) =>
    apiRequest(`/api/v1/works/${id}/navigation`, workNavigationResponseSchema, { method: 'GET' }));
  try {
    const navigation = await fetchNavigation(workId);
    const counts = summarizeNavigation(navigation, chapterId);
    writeCachedPendingCounts(workId, chapterId, counts, deps.storage, deps.now ?? Date.now());
    return counts;
  } catch {
    return null;
  }
}
