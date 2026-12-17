import type { Character, KnowledgeEntrySummary } from '@storyforge/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  ENTITY_INDEX_TTL_MS,
  EntityIndexStore,
  addEntityCorrection,
  buildEntityIndex,
  createEntityMatcher,
  matchEntities,
  normalizeEntityText,
  readEntityCorrections,
  type CorrectionStorage,
} from './entity-index';

// ───────────── M3c-14 T03/T04：索引、匹配（0.7 门槛）、TTL 与同名纠正（SEL-05/06/07） ─────────────

function character(overrides: Partial<Character> = {}): Character {
  return {
    id: 'char-1',
    work_id: 'work-1',
    name: '沈砚',
    aliases: ['沈军师'],
    identity: '军师',
    ...overrides,
  } as Character;
}

function entry(overrides: Partial<KnowledgeEntrySummary> = {}): KnowledgeEntrySummary {
  return {
    kind: 'entry',
    id: 'entry-1',
    entry_type: 'setting',
    title: '玄天剑宗',
    excerpt: '',
    tags: ['宗门'],
    structure_status: 'structured',
    favorite: false,
    pinned: false,
    ...overrides,
  } as KnowledgeEntrySummary;
}

function memoryStorage(seed: Record<string, string> = {}): CorrectionStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => (key in data ? data[key] ?? null : null),
    setItem: (key, value) => { data[key] = value; },
  };
}

const ENTRIES = buildEntityIndex({ characters: [character()], entries: [entry()] });

describe('normalizeEntityText', () => {
  it('做 NFKC + 小写 + 去空白归一（全角与大小写不影响匹配）', () => {
    expect(normalizeEntityText('  ＳＨＥＮ  ')).toBe('shen');
    expect(normalizeEntityText('沈砚')).toBe('沈砚');
  });
});

describe('buildEntityIndex', () => {
  it('裁剪角色为 id/名字/别名/身份，知识条目为 id/标题/标签', () => {
    expect(ENTRIES).toEqual([
      { id: 'char-1', kind: 'character', name: '沈砚', aliases: ['沈军师'], subtitle: '军师' },
      { id: 'entry-1', kind: 'setting', name: '玄天剑宗', aliases: ['宗门'], subtitle: '宗门' },
    ]);
  });
});

describe('matchEntities', () => {
  it('精确名置信度 0.95，别名 0.85，前缀 0.75（精确 > 别名 > 前缀）', () => {
    expect(matchEntities('沈砚', ENTRIES)[0]).toMatchObject({ id: 'char-1', confidence: 0.95, matchedBy: 'exact' });
    expect(matchEntities('沈军师', ENTRIES)[0]).toMatchObject({ confidence: 0.85, matchedBy: 'alias' });
    expect(matchEntities('沈砚走', ENTRIES)[0]).toMatchObject({ confidence: 0.95, matchedBy: 'exact' });
    // 选区只是名字的一段前缀（≥2 字）时按前缀命中
    const longer = buildEntityIndex({ characters: [character({ name: '沈砚川', aliases: [] })] });
    const prefix = matchEntities('沈砚', longer)[0];
    expect(prefix?.matchedBy).toBe('prefix');
    expect(prefix?.confidence).toBe(0.75);
  });

  it('未命中返回空数组（SEL-05 未命中不出现动作）', () => {
    expect(matchEntities('一个毫无关联的句子', ENTRIES)).toEqual([]);
    expect(matchEntities('', ENTRIES)).toEqual([]);
  });

  it('结果按置信度降序，最多返回 limit 条', () => {
    const matches = matchEntities('沈砚与玄天剑宗', ENTRIES, { limit: 1 });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.id).toBe('char-1');
  });

  it('纠正表命中的角色不再出现（SEL-06）', () => {
    const corrections = { 沈砚: ['char-1'] };
    expect(matchEntities('沈砚', ENTRIES, { corrections })).toEqual([]);
  });
});

describe('纠正表存储', () => {
  it('按作品写入，同 id 幂等，损坏数据回退空表', () => {
    const storage = memoryStorage();
    addEntityCorrection('work-1', '沈砚', 'char-1', storage);
    addEntityCorrection('work-1', '沈砚', 'char-1', storage);
    expect(readEntityCorrections('work-1', storage)).toEqual({ 沈砚: ['char-1'] });
    // 不同作品互不影响
    expect(readEntityCorrections('work-2', storage)).toEqual({});
    expect(readEntityCorrections('work-1', memoryStorage({ 'selection.entityCorrections.work-1': '{oops' }))).toEqual({});
  });
});

describe('EntityIndexStore', () => {
  it('TTL 内命中缓存，过期后重新构建（SEL-07）', async () => {
    const store = new EntityIndexStore();
    const loader = vi.fn(async () => ENTRIES);
    const first = await store.get('work-1', loader, 1000);
    expect(first).toHaveLength(2);
    await store.get('work-1', loader, 1000 + ENTITY_INDEX_TTL_MS);
    expect(loader).toHaveBeenCalledTimes(1);
    await store.get('work-1', loader, 1000 + ENTITY_INDEX_TTL_MS + 1);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('同一作品并发只发一次请求（在途 Promise 复用）', async () => {
    const store = new EntityIndexStore();
    const loader = vi.fn(() => new Promise<readonly never[]>((resolve) => setTimeout(() => resolve([]), 5)));
    await Promise.all([store.get('work-1', loader), store.get('work-1', loader)]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('切作品各自独立，invalidate 后重建', async () => {
    const store = new EntityIndexStore();
    const loader = vi.fn(async () => ENTRIES);
    await store.get('work-1', loader);
    await store.get('work-2', loader);
    expect(loader).toHaveBeenCalledTimes(2);
    store.invalidate('work-1');
    expect(store.peek('work-1')).toBeUndefined();
    expect(store.peek('work-2')).toHaveLength(2);
  });

  it('createEntityMatcher 注入纠正表后直接过滤（菜单用）', () => {
    const matcher = createEntityMatcher(ENTRIES, { 沈砚: ['char-1'] });
    expect(matcher('沈砚')).toEqual([]);
    expect(matcher('玄天剑宗')[0]?.id).toBe('entry-1');
  });
});
