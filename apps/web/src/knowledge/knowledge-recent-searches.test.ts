import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_RECENT_SEARCH_KEY,
  KNOWLEDGE_RECENT_SEARCH_LIMIT,
  addRecentSearch,
  clearRecentSearches,
  readRecentSearches,
  type RecentSearchStorage
} from './knowledge-recent-searches';

/** 内存 Storage：与浏览器 Storage 同契约，便于断言写入内容 */
function memoryStorage(seed?: Record<string, string>): RecentSearchStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(seed ?? {}));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    }
  };
}

describe('最近搜索（本机持久化）', () => {
  it('写入原文并前移去重', () => {
    const storage = memoryStorage();
    addRecentSearch('tag:世界观 雪夜', storage);
    addRecentSearch('  剑来  ', storage);
    addRecentSearch('tag:世界观 雪夜', storage);

    expect(readRecentSearches(storage)).toEqual(['tag:世界观 雪夜', '剑来']);
    expect(storage.data.get(KNOWLEDGE_RECENT_SEARCH_KEY)).toBe(JSON.stringify(['tag:世界观 雪夜', '剑来']));
  });

  it('上限 10 条，超出后丢弃最旧一条', () => {
    const storage = memoryStorage();
    for (let i = 0; i < KNOWLEDGE_RECENT_SEARCH_LIMIT + 2; i += 1) {
      addRecentSearch(`关键词 ${i}`, storage);
    }
    const list = readRecentSearches(storage);
    expect(list).toHaveLength(KNOWLEDGE_RECENT_SEARCH_LIMIT);
    expect(list[0]).toBe(`关键词 ${KNOWLEDGE_RECENT_SEARCH_LIMIT + 1}`);
    expect(list).not.toContain('关键词 0');
  });

  it('空串不写入', () => {
    const storage = memoryStorage();
    addRecentSearch('   ', storage);
    expect(readRecentSearches(storage)).toEqual([]);
    expect(storage.data.has(KNOWLEDGE_RECENT_SEARCH_KEY)).toBe(false);
  });

  it('清空后不再出现', () => {
    const storage = memoryStorage();
    addRecentSearch('剑来', storage);
    clearRecentSearches(storage);
    expect(readRecentSearches(storage)).toEqual([]);
    expect(storage.data.has(KNOWLEDGE_RECENT_SEARCH_KEY)).toBe(false);
  });

  it('非法 JSON / 非数组内容按空列表处理', () => {
    expect(readRecentSearches(memoryStorage({ [KNOWLEDGE_RECENT_SEARCH_KEY]: '{oops' }))).toEqual([]);
    expect(readRecentSearches(memoryStorage({ [KNOWLEDGE_RECENT_SEARCH_KEY]: '{"a":1}' }))).toEqual([]);
    expect(
      readRecentSearches(memoryStorage({ [KNOWLEDGE_RECENT_SEARCH_KEY]: '["剑来", 2, "", "剑来", "雪夜"]' }))
    ).toEqual(['剑来', '雪夜']);
  });
});
