// ============================================================================
// 知识库最近搜索（T1.3）：本机 localStorage 持久化，不落服务端、不改契约。
//
// 口径：
//   - 只存用户输入原文（含 `tag:` / `type:` 前缀），最多 10 条；
//   - 同一条重复检索时前移去重；清空后不再出现；
//   - 存储键沿用 feature-flags / 知识库本机偏好的 `kb.` 前缀。
// 纯函数 + 可注入 storage，便于测试与隐私模式降级。
// ============================================================================

export const KNOWLEDGE_RECENT_SEARCH_KEY = 'kb.search.recent';
export const KNOWLEDGE_RECENT_SEARCH_LIMIT = 10;

export interface RecentSearchStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function resolveStorage(storage?: RecentSearchStorage): RecentSearchStorage | undefined {
  if (storage !== undefined) return storage;
  return typeof localStorage !== 'undefined' ? localStorage : undefined;
}

function normalize(raw: string): string {
  return raw.trim();
}

/** 读取最近搜索：非法 JSON / 非字符串项 / 空串一律过滤，保持去重后的顺序 */
export function readRecentSearches(storage?: RecentSearchStorage): string[] {
  const store = resolveStorage(storage);
  if (store === undefined) return [];
  let parsed: unknown;
  try {
    const raw = store.getItem(KNOWLEDGE_RECENT_SEARCH_KEY);
    if (raw === null) return [];
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const result: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const value = normalize(item);
    if (value.length === 0 || result.includes(value)) continue;
    result.push(value);
    if (result.length >= KNOWLEDGE_RECENT_SEARCH_LIMIT) break;
  }
  return result;
}

function write(list: readonly string[], storage?: RecentSearchStorage): void {
  const store = resolveStorage(storage);
  if (store === undefined) return;
  try {
    store.setItem(KNOWLEDGE_RECENT_SEARCH_KEY, JSON.stringify(list));
  } catch {
    // 隐私模式 / 配额异常：写入失败不影响本次检索
  }
}

/** 写入一条最近搜索（去重前移、上限 10 条），返回更新后的列表 */
export function addRecentSearch(raw: string, storage?: RecentSearchStorage): string[] {
  const value = normalize(raw);
  const current = readRecentSearches(storage);
  if (value.length === 0) return current;
  const next = [value, ...current.filter((item) => item !== value)].slice(0, KNOWLEDGE_RECENT_SEARCH_LIMIT);
  write(next, storage);
  return next;
}

/** 清空最近搜索 */
export function clearRecentSearches(storage?: RecentSearchStorage): void {
  const store = resolveStorage(storage);
  if (store === undefined) return;
  try {
    if (store.removeItem !== undefined) store.removeItem(KNOWLEDGE_RECENT_SEARCH_KEY);
    else store.setItem(KNOWLEDGE_RECENT_SEARCH_KEY, '[]');
  } catch {
    // 同上：清空失败不抛出，避免阻断检索
  }
}
