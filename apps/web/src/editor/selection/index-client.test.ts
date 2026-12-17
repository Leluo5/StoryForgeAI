import { describe, expect, it, vi } from 'vitest';
import type { SelectionCharacterIndexResponse, SelectionKnowledgeIndexResponse } from '@storyforge/contracts';
import {
  clearCachedSelectionIndex,
  loadSelectionIndex,
  readCachedSelectionIndex,
  selectionIndexCacheKey,
  writeCachedSelectionIndex,
  type SelectionIndexClient,
  type SelectionIndexStorage
} from './index-client';

const workId = crypto.randomUUID();

function memoryStorage(): SelectionIndexStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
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

const characterIndex: SelectionCharacterIndexResponse = {
  work_id: workId,
  version: '100',
  thresholds: { semantic: 0.6, name: 0.7 },
  characters: [
    {
      id: crypto.randomUUID(),
      name: '林晚',
      identity: '主角',
      aliases: ['晚晚'],
      last_appearance: null
    }
  ]
};

const knowledgeIndex: SelectionKnowledgeIndexResponse = {
  work_id: workId,
  version: '100',
  thresholds: { semantic: 0.6, name: 0.7 },
  entries: [
    {
      id: crypto.randomUUID(),
      title: '灵力体系',
      entry_type: 'setting',
      tags: ['世界观'],
      library_scope: 'work'
    }
  ]
};

function client(overrides: Partial<SelectionIndexClient> = {}): SelectionIndexClient {
  return {
    characters: vi.fn().mockResolvedValue(characterIndex),
    knowledge: vi.fn().mockResolvedValue(knowledgeIndex),
    ...overrides
  };
}

describe('W22 实体索引缓存（服务端为主、前端持久化兜底）', () => {
  it('服务端成功时覆盖本地缓存，阈值随服务端下发', async () => {
    const storage = memoryStorage();
    const snapshot = await loadSelectionIndex(workId, { client: client(), storage });

    expect(snapshot.stale).toBe(false);
    expect(snapshot.characters).toHaveLength(1);
    expect(snapshot.knowledge[0]!.entry_type).toBe('setting');
    expect(snapshot.thresholds).toEqual({ semantic: 0.6, name: 0.7 });

    const cached = readCachedSelectionIndex(workId, storage);
    expect(cached?.characters?.characters[0]!.name).toBe('林晚');
    expect(cached?.knowledge?.entries[0]!.title).toBe('灵力体系');
  });

  it('服务端失败时回落本地缓存并标记 stale', async () => {
    const storage = memoryStorage();
    writeCachedSelectionIndex(
      workId,
      { characters: characterIndex, knowledge: knowledgeIndex },
      storage
    );
    const failing: SelectionIndexClient = {
      characters: vi.fn().mockRejectedValue(new Error('offline')),
      knowledge: vi.fn().mockRejectedValue(new Error('offline'))
    };

    const snapshot = await loadSelectionIndex(workId, { client: failing, storage });
    expect(snapshot.stale).toBe(true);
    expect(snapshot.error).toBe('offline');
    expect(snapshot.characters[0]!.name).toBe('林晚');
    expect(snapshot.knowledge[0]!.title).toBe('灵力体系');
  });

  it('单侧失败只回落该侧，另一侧仍用服务端最新值', async () => {
    const storage = memoryStorage();
    writeCachedSelectionIndex(workId, { characters: characterIndex }, storage);
    const partial: SelectionIndexClient = {
      characters: vi.fn().mockRejectedValue(new Error('offline')),
      knowledge: vi.fn().mockResolvedValue({ ...knowledgeIndex, version: '200' })
    };

    const snapshot = await loadSelectionIndex(workId, { client: partial, storage });
    expect(snapshot.stale).toBe(true);
    expect(snapshot.characters[0]!.name).toBe('林晚');
    expect(snapshot.knowledge[0]!.title).toBe('灵力体系');
    // 成功后仍然覆盖（服务端为主）
    expect(readCachedSelectionIndex(workId, storage)?.knowledge?.version).toBe('200');
  });

  it('服务端与缓存都不可用时返回空索引且不抛错（菜单退化为无推荐）', async () => {
    const storage = memoryStorage();
    const failing: SelectionIndexClient = {
      characters: vi.fn().mockRejectedValue(new Error('offline')),
      knowledge: vi.fn().mockRejectedValue(new Error('offline'))
    };
    const snapshot = await loadSelectionIndex(workId, { client: failing, storage });
    expect(snapshot.characters).toEqual([]);
    expect(snapshot.knowledge).toEqual([]);
    expect(snapshot.stale).toBe(true);
  });

  it('损坏缓存被忽略，不污染菜单', () => {
    const storage = memoryStorage();
    storage.setItem(selectionIndexCacheKey(workId), '{not json');
    expect(readCachedSelectionIndex(workId, storage)).toBeNull();
  });

  it('清理缓存只删当前作品键', () => {
    const storage = memoryStorage();
    writeCachedSelectionIndex(workId, { characters: characterIndex }, storage);
    clearCachedSelectionIndex(workId, storage);
    expect(readCachedSelectionIndex(workId, storage)).toBeNull();
  });
});
