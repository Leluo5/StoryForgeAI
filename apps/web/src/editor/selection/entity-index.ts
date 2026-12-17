import type { Character, KnowledgeEntrySummary } from '@storyforge/contracts';
import type { EntityMatch } from '../types';
import { ENTITY_CONFIDENCE_THRESHOLD, MAX_ENTITY_CANDIDATES } from './selection-metadata';

// ───────────────────────────── 作品级实体索引（M3c-14 T03/T04） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §五（索引 / 匹配 / 纠正）。
// 边界：
// - 纯前端内存索引，数据来自既有 `GET /works/:workId/characters` 与 `GET /knowledge/entries`；
//   本切片不新增端点、不建表、无迁移（O1）；
// - 匹配为纯函数（NFKC + 小写归一），精确名 > 别名 > 前缀，置信度 <0.7 不展示动作；
// - 纠正表按作品存 localStorage（`selection.entityCorrections.<workId>`），不上传、不写库（O2）；
// - 作品级缓存 TTL 5 分钟，同一作品并发只发一次请求（在途 Promise 复用）；切作品重建（SEL-07）。

/** 索引条目（02 §5.1） */
export interface EntityIndexEntry {
  id: string;
  kind: 'character' | 'setting';
  name: string;
  aliases: readonly string[];
  /** 身份等副标题，用于「名字 · 身份」 */
  subtitle?: string;
}

/** 索引缓存有效期（02 §5.1：TTL 5 分钟） */
export const ENTITY_INDEX_TTL_MS = 5 * 60 * 1000;

/** 纠正表存储键前缀（02 §5.2） */
export const ENTITY_CORRECTION_PREFIX = 'selection.entityCorrections.';

/** 纠正表：归一化名字 → 被排除的实体 id */
export type EntityCorrections = Readonly<Record<string, readonly string[]>>;

/** 最小可本地存储（便于单测注入） */
export interface CorrectionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 归一化：NFKC（全角→半角）+ 小写 + 去首尾空白（02 §5.2） */
export function normalizeEntityText(text: string): string {
  return text.normalize('NFKC').trim().toLowerCase();
}

/** 从角色列表构建索引条目（裁剪字段：id/name/别名/身份） */
export function buildEntityIndex(input: {
  characters?: readonly Character[];
  entries?: readonly KnowledgeEntrySummary[];
}): EntityIndexEntry[] {
  const out: EntityIndexEntry[] = [];
  for (const character of input.characters ?? []) {
    out.push({
      id: character.id,
      kind: 'character',
      name: character.name,
      aliases: character.aliases,
      ...(character.identity ? { subtitle: character.identity } : {}),
    });
  }
  for (const entry of input.entries ?? []) {
    out.push({
      id: entry.id,
      kind: 'setting',
      name: entry.title,
      aliases: entry.tags,
      ...(entry.tags.length > 0 ? { subtitle: entry.tags[0] } : {}),
    });
  }
  return out;
}

/** 单条条目对选区的匹配强度：精确名 0.95 / 别名 0.85 / 前缀 0.75 */
function scoreEntry(entry: EntityIndexEntry, text: string): EntityMatch | null {
  const name = normalizeEntityText(entry.name);
  if (!name) return null;
  const base = {
    id: entry.id,
    kind: entry.kind,
    name: entry.name,
    ...(entry.subtitle !== undefined && { subtitle: entry.subtitle }),
  } as const;

  // 精确名：选区包含全名，或选区本身就是名字
  if (text.includes(name)) {
    return { ...base, confidence: 0.95, matchedBy: 'exact' };
  }
  for (const alias of entry.aliases) {
    const normalized = normalizeEntityText(alias);
    if (normalized.length >= 2 && text.includes(normalized)) {
      return { ...base, confidence: 0.85, matchedBy: 'alias' };
    }
  }
  // 前缀：选区以名字开头，或名字以选区开头（≥2 字，避免单字噪声）
  if (text.length >= 2 && name.length >= 2 && (text.startsWith(name) || name.startsWith(text))) {
    return { ...base, confidence: 0.75, matchedBy: 'prefix' };
  }
  return null;
}

/**
 * 实体匹配（纯函数）：
 * - 置信度 <0.7 不展示动作（SEL-05）；
 * - 纠正表命中的 id 直接排除（SEL-06）；
 * - 结果按置信度降序、同名按身份排序，最多返回 `limit` 条（默认 3）。
 */
export function matchEntities(
  text: string,
  entries: readonly EntityIndexEntry[],
  options: { corrections?: EntityCorrections; limit?: number } = {}
): EntityMatch[] {
  const normalized = normalizeEntityText(text);
  if (!normalized) return [];
  const corrections = options.corrections ?? {};
  const limit = options.limit ?? MAX_ENTITY_CANDIDATES;

  const matches: EntityMatch[] = [];
  for (const entry of entries) {
    const match = scoreEntry(entry, normalized);
    if (!match || match.confidence < ENTITY_CONFIDENCE_THRESHOLD) continue;
    const excluded = corrections[normalizeEntityText(entry.name)];
    if (excluded?.includes(entry.id)) continue;
    matches.push(match);
  }

  matches.sort((left, right) => {
    if (right.confidence !== left.confidence) return right.confidence - left.confidence;
    const leftKey = `${left.subtitle ?? ''}${left.name}`;
    const rightKey = `${right.subtitle ?? ''}${right.name}`;
    return leftKey.localeCompare(rightKey, 'zh-Hans-CN');
  });
  return matches.slice(0, limit);
}

/** 读纠正表（损坏数据回退空表） */
export function readEntityCorrections(
  workId: string,
  storage?: CorrectionStorage
): EntityCorrections {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return {};
  try {
    const raw = store.getItem(`${ENTITY_CORRECTION_PREFIX}${workId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [name, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(ids)) out[name] = ids.filter((id): id is string => typeof id === 'string');
    }
    return out;
  } catch {
    return {};
  }
}

/** 追加一条纠正（同名同 id 幂等）；返回写入后的纠正表 */
export function addEntityCorrection(
  workId: string,
  name: string,
  id: string,
  storage?: CorrectionStorage
): EntityCorrections {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const current = readEntityCorrections(workId, store);
  const key = normalizeEntityText(name);
  const ids = current[key] ?? [];
  const next: EntityCorrections = { ...current, [key]: ids.includes(id) ? ids : [...ids, id] };
  if (store) {
    try {
      store.setItem(`${ENTITY_CORRECTION_PREFIX}${workId}`, JSON.stringify(next));
    } catch {
      // 存储不可用（隐私模式 / 配额满）时仅本次内存生效，不阻塞菜单
    }
  }
  return next;
}

interface CacheEntry {
  entries: readonly EntityIndexEntry[];
  builtAt: number;
}

/**
 * 作品级索引缓存（SEL-07）：
 * - 同一作品 TTL 内命中缓存；过期重取；
 * - 在途请求复用同一 Promise（并发只发一次）；
 * - 切作品不共享缓存，`invalidate` 供实体增删后主动失效。
 */
export class EntityIndexStore {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<readonly EntityIndexEntry[]>>();

  /** 同步读取缓存（未命中返回 undefined），供菜单打开时直接匹配 */
  peek(workId: string, now: number = Date.now()): readonly EntityIndexEntry[] | undefined {
    const cached = this.cache.get(workId);
    if (!cached) return undefined;
    if (now - cached.builtAt > ENTITY_INDEX_TTL_MS) {
      this.cache.delete(workId);
      return undefined;
    }
    return cached.entries;
  }

  /** 读取索引（未命中则用 loader 构建并缓存） */
  async get(
    workId: string,
    loader: () => Promise<readonly EntityIndexEntry[]>,
    now: number = Date.now()
  ): Promise<readonly EntityIndexEntry[]> {
    const cached = this.peek(workId, now);
    if (cached) return cached;
    const pending = this.inflight.get(workId);
    if (pending) return pending;
    const request = loader()
      .then((entries) => {
        this.cache.set(workId, { entries, builtAt: now });
        return entries;
      })
      .finally(() => {
        this.inflight.delete(workId);
      });
    this.inflight.set(workId, request);
    return request;
  }

  /** 失效（切作品 / 角色或知识条目变更时调用） */
  invalidate(workId?: string): void {
    if (workId === undefined) this.cache.clear();
    else this.cache.delete(workId);
  }
}

/** 工作台共享的实体索引缓存（与右栏角色卡同源，SEL-07） */
export const entityIndexStore = new EntityIndexStore();

/** 用索引条目 + 纠正表构造菜单匹配器（工作台注入 EditorMenuHostDeps） */
export function createEntityMatcher(
  entries: readonly EntityIndexEntry[],
  corrections: EntityCorrections
): (text: string) => readonly EntityMatch[] {
  return (text) => matchEntities(text, entries, { corrections });
}
