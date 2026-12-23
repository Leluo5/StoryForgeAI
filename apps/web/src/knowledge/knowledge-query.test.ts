import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeTagSearchResponse } from '@storyforge/contracts';
import {
  clearKnowledgeTagCache,
  createKnowledgeTagLookup,
  parseKnowledgeQuery,
  resolveKnowledgeQuery
} from './knowledge-query';

beforeEach(() => {
  clearKnowledgeTagCache();
});

function tagItem(id: string, name: string, status: 'active' | 'disabled' | 'merged' = 'active'): KnowledgeTagSearchResponse['items'][number] {
  return {
    id,
    name,
    slug: name,
    scope: 'author',
    work_id: null,
    category: 'custom',
    description: null,
    is_system: false,
    is_pinned: false,
    status,
    merged_into_id: null,
    usage_count: 1
  };
}

function tagResponse(items: KnowledgeTagSearchResponse['items']): KnowledgeTagSearchResponse {
  return { items, total: items.length, page: 1, page_size: 20 };
}

describe('parseKnowledgeQuery', () => {
  it('无前缀时整串作为关键词', () => {
    expect(parseKnowledgeQuery('世界观 设定')).toEqual({
      parsed: false,
      keyword: '世界观 设定',
      types: [],
      tagNames: []
    });
  });

  it('单个 type: 前缀解析为类型，剩余文本为关键词', () => {
    expect(parseKnowledgeQuery('type:article 剑来')).toEqual({
      parsed: true,
      keyword: '剑来',
      types: ['article'],
      tagNames: []
    });
  });

  it('单个 tag: 前缀解析为标签名', () => {
    expect(parseKnowledgeQuery('tag:世界观')).toEqual({
      parsed: true,
      keyword: '',
      types: [],
      tagNames: ['世界观']
    });
  });

  it('tag: 与 type: 可组合，位置不限', () => {
    expect(parseKnowledgeQuery('雪夜 type:article tag:世界观')).toEqual({
      parsed: true,
      keyword: '雪夜',
      types: ['article'],
      tagNames: ['世界观']
    });
  });

  it('引号包裹的标签名可含空格', () => {
    expect(parseKnowledgeQuery('tag:"科幻 设定" 开局')).toEqual({
      parsed: true,
      keyword: '开局',
      types: [],
      tagNames: ['科幻 设定']
    });
  });

  it('中文类型名同样识别（11 类的展示名）', () => {
    expect(parseKnowledgeQuery('type:角色档案')).toEqual({
      parsed: true,
      keyword: '',
      types: ['character'],
      tagNames: []
    });
  });

  it('非法类型整串回落为关键词（不报错、不丢弃原文）', () => {
    expect(parseKnowledgeQuery('type:unknown 剑来')).toEqual({
      parsed: false,
      keyword: 'type:unknown 剑来',
      types: [],
      tagNames: []
    });
  });

  it('前缀值为空按解析失败处理', () => {
    expect(parseKnowledgeQuery('tag: 剑来')).toEqual({
      parsed: false,
      keyword: 'tag: 剑来',
      types: [],
      tagNames: []
    });
  });

  it('未知前缀保持为关键词的一部分', () => {
    expect(parseKnowledgeQuery('foo:bar 剑来')).toEqual({
      parsed: false,
      keyword: 'foo:bar 剑来',
      types: [],
      tagNames: []
    });
  });
});

describe('createKnowledgeTagLookup', () => {
  it('精确同名命中后换取 id，并缓存结果（同一条不重复请求）', async () => {
    const searchTags = vi.fn().mockResolvedValue(tagResponse([tagItem('tag-1', '世界观')]));
    const lookup = createKnowledgeTagLookup({ scope: 'global', searchTags });

    await expect(lookup('世界观')).resolves.toBe('tag-1');
    await expect(lookup('世界观')).resolves.toBe('tag-1');
    expect(searchTags).toHaveBeenCalledTimes(1);
    expect(searchTags).toHaveBeenCalledWith(expect.objectContaining({ q: '世界观', scope: 'global', page_size: 20 }));
  });

  it('按库与作品隔离缓存', async () => {
    const searchTags = vi.fn().mockResolvedValue(tagResponse([tagItem('tag-1', '世界观')]));
    await createKnowledgeTagLookup({ scope: 'work', workId: 'w1', searchTags })('世界观');
    await createKnowledgeTagLookup({ scope: 'work', workId: 'w2', searchTags })('世界观');
    expect(searchTags).toHaveBeenCalledTimes(2);
    expect(searchTags).toHaveBeenLastCalledWith(expect.objectContaining({ work_id: 'w2' }));
  });

  it('标签不存在或非 active 时返回 null', async () => {
    const searchTags = vi.fn().mockResolvedValue(tagResponse([tagItem('tag-2', '世界观', 'disabled')]));
    const lookup = createKnowledgeTagLookup({ scope: 'global', searchTags });
    await expect(lookup('世界观')).resolves.toBeNull();
    await expect(lookup('不存在')).resolves.toBeNull();
    // 未命中的结果不进缓存，下次仍可按最新数据解析
    expect(searchTags).toHaveBeenCalledTimes(2);
  });

  it('未注入 searchTags 时直接返回 null（不发请求）', async () => {
    const lookup = createKnowledgeTagLookup({ scope: 'global' });
    await expect(lookup('世界观')).resolves.toBeNull();
  });
});

describe('resolveKnowledgeQuery', () => {
  it('无前缀时按原文关键词检索，不查标签', async () => {
    const lookupTag = vi.fn();
    await expect(resolveKnowledgeQuery('剑来', { lookupTag })).resolves.toEqual({
      keyword: '剑来',
      types: [],
      tagIds: [],
      parsed: false
    });
    expect(lookupTag).not.toHaveBeenCalled();
  });

  it('组合前缀：标签名换成 id，类型保留，剩余文本为关键词', async () => {
    const lookupTag = vi.fn().mockResolvedValue('tag-1');
    await expect(resolveKnowledgeQuery('tag:世界观 type:article 雪夜', { lookupTag })).resolves.toEqual({
      keyword: '雪夜',
      types: ['article'],
      tagIds: ['tag-1'],
      parsed: true
    });
    expect(lookupTag).toHaveBeenCalledWith('世界观');
  });

  it('标签不存在时整串回落为关键词', async () => {
    const lookupTag = vi.fn().mockResolvedValue(null);
    await expect(resolveKnowledgeQuery('tag:不存在 雪夜', { lookupTag })).resolves.toEqual({
      keyword: 'tag:不存在 雪夜',
      types: [],
      tagIds: [],
      parsed: false
    });
  });

  it('标签解析请求失败时整串回落为关键词且不抛错', async () => {
    const lookupTag = vi.fn().mockRejectedValue(new Error('network'));
    await expect(resolveKnowledgeQuery('tag:世界观 雪夜', { lookupTag })).resolves.toEqual({
      keyword: 'tag:世界观 雪夜',
      types: [],
      tagIds: [],
      parsed: false
    });
  });

  it('非法类型回退为关键词，不触发标签解析', async () => {
    const lookupTag = vi.fn();
    await expect(resolveKnowledgeQuery('type:unknown tag:世界观', { lookupTag })).resolves.toEqual({
      keyword: 'type:unknown tag:世界观',
      types: [],
      tagIds: [],
      parsed: false
    });
    expect(lookupTag).not.toHaveBeenCalled();
  });

  it('多个标签名各自换 id 并去重', async () => {
    const lookupTag = vi.fn(async (name: string) => (name === '甲' ? 'tag-a' : 'tag-b'));
    await expect(resolveKnowledgeQuery('tag:甲 tag:乙 tag:甲', { lookupTag })).resolves.toEqual({
      keyword: '',
      types: [],
      tagIds: ['tag-a', 'tag-b'],
      parsed: true
    });
  });
});
