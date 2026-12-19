import { useEffect, useState } from 'react';
import type { Character } from '@storyforge/contracts';
import { characterClient } from './character-client';

// W3 · 6c：按作品缓存角色目录（名称/别名/身份/阵营/状态）。
// 复用现有 GET /works/:workId/characters，不新增接口；失败时静默关闭悬停卡。

const cache = new Map<string, Promise<Character[]>>();

async function fetchAll(workId: string): Promise<Character[]> {
  const items: Character[] = [];
  let cursor: number | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await characterClient.listCharacters(workId, { limit: 200, ...(cursor ? { cursor } : {}) });
    items.push(...result.items);
    if (!result.next_cursor) break;
    cursor = Number(result.next_cursor);
  }
  return items;
}

export function loadCharacterDirectory(workId: string): Promise<Character[]> {
  const existing = cache.get(workId);
  if (existing) return existing;
  const request = fetchAll(workId).catch((cause) => {
    cache.delete(workId);
    throw cause;
  });
  cache.set(workId, request);
  return request;
}

export function useCharacterDirectory(workId: string, enabled: boolean): Character[] {
  const [characters, setCharacters] = useState<Character[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    loadCharacterDirectory(workId)
      .then((items) => { if (!cancelled) setCharacters(items); })
      .catch(() => { if (!cancelled) setCharacters([]); });
    return () => { cancelled = true; };
  }, [workId, enabled]);
  return characters;
}

export function resetCharacterDirectoryForTest(): void {
  cache.clear();
}
