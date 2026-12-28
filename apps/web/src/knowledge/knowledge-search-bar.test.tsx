import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeTagSearchResponse } from '@storyforge/contracts';
import { KnowledgeSearchBar } from './knowledge-search-bar';
import { knowledgeClient } from './knowledge-client';
import { clearKnowledgeTagCache } from './knowledge-query';
import { readRecentSearches, type RecentSearchStorage } from './knowledge-recent-searches';

const EMPTY_QUERY = { keyword: '', types: [], tagIds: [], parsed: false };

function memoryStorage(): RecentSearchStorage & { data: Map<string, string> } {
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

function tagItem(id: string, name: string): KnowledgeTagSearchResponse['items'][number] {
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
    status: 'active',
    merged_into_id: null,
    usage_count: 1
  };
}

function tagResponse(items: KnowledgeTagSearchResponse['items']): KnowledgeTagSearchResponse {
  return { items, total: items.length, page: 1, page_size: 20 };
}

beforeEach(() => {
  clearKnowledgeTagCache();
});

describe('KnowledgeSearchBar 防抖与基础交互', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('debounces search by 300ms and fires once', async () => {
    const onSearch = vi.fn();
    render(<KnowledgeSearchBar onSearch={onSearch} storage={memoryStorage()} />);
    const input = screen.getByPlaceholderText('搜索标题、标签、内容…');
    fireEvent.change(input, { target: { value: '灵感' } });
    expect(onSearch).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledWith({ keyword: '灵感', types: [], tagIds: [], parsed: false });
  });
});

describe('KnowledgeSearchBar 检索语法与最近搜索', () => {
  it('清空输入后回传空条件', async () => {
    const onSearch = vi.fn();
    render(<KnowledgeSearchBar onSearch={onSearch} debounceMs={10} storage={memoryStorage()} />);
    const input = screen.getByPlaceholderText('搜索标题、标签、内容…');
    fireEvent.change(input, { target: { value: 'abc' } });
    await waitFor(() => expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ keyword: 'abc' })));

    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    expect(onSearch).toHaveBeenLastCalledWith(EMPTY_QUERY);
    expect(input).toHaveValue('');
  });

  it('同步上层传入的 initialValue（库切换 / URL 还原）', () => {
    const { rerender } = render(<KnowledgeSearchBar initialValue="" onSearch={vi.fn()} storage={memoryStorage()} />);
    rerender(<KnowledgeSearchBar initialValue="小说" onSearch={vi.fn()} storage={memoryStorage()} />);
    expect(screen.getByPlaceholderText('搜索标题、标签、内容…')).toHaveValue('小说');
  });

  it('tag: 前缀把标签名换成 id，命中结果缓存不重复请求', async () => {
    const onSearch = vi.fn();
    const searchTags = vi.fn().mockResolvedValue(tagResponse([tagItem('tag-1', '世界观')]));
    render(
      <KnowledgeSearchBar
        onSearch={onSearch}
        debounceMs={10}
        searchTags={searchTags}
        storage={memoryStorage()}
      />
    );
    const input = screen.getByPlaceholderText('搜索标题、标签、内容…');

    fireEvent.change(input, { target: { value: 'tag:世界观 雪夜' } });
    await waitFor(() =>
      expect(onSearch).toHaveBeenCalledWith({ keyword: '雪夜', types: [], tagIds: ['tag-1'], parsed: true })
    );

    fireEvent.change(input, { target: { value: 'tag:世界观 type:article 开局' } });
    await waitFor(() =>
      expect(onSearch).toHaveBeenLastCalledWith({ keyword: '开局', types: ['article'], tagIds: ['tag-1'], parsed: true })
    );
    expect(searchTags).toHaveBeenCalledTimes(1);
  });

  it('未注入 searchTags 时默认走 knowledgeClient.searchTags（tag: 前缀真实生效）', async () => {
    const spy = vi
      .spyOn(knowledgeClient, 'searchTags')
      .mockResolvedValue(tagResponse([tagItem('tag-default', '世界观')]));
    const onSearch = vi.fn();
    render(<KnowledgeSearchBar onSearch={onSearch} debounceMs={10} storage={memoryStorage()} />);
    fireEvent.change(screen.getByPlaceholderText('搜索标题、标签、内容…'), {
      target: { value: 'tag:世界观 雪夜' }
    });
    await waitFor(() =>
      expect(onSearch).toHaveBeenCalledWith({ keyword: '雪夜', types: [], tagIds: ['tag-default'], parsed: true })
    );
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ q: '世界观', scope: 'author', page_size: 20 }));
    spy.mockRestore();
  });

  it('标签不存在时整串回落为关键词，不报错', async () => {
    const onSearch = vi.fn();
    const searchTags = vi.fn().mockResolvedValue(tagResponse([]));
    render(
      <KnowledgeSearchBar onSearch={onSearch} debounceMs={10} searchTags={searchTags} storage={memoryStorage()} />
    );
    fireEvent.change(screen.getByPlaceholderText('搜索标题、标签、内容…'), {
      target: { value: 'tag:不存在 雪夜' }
    });
    await waitFor(() =>
      expect(onSearch).toHaveBeenCalledWith({ keyword: 'tag:不存在 雪夜', types: [], tagIds: [], parsed: false })
    );
  });

  it('非法类型回退为关键词，且不请求标签搜索', async () => {
    const onSearch = vi.fn();
    const searchTags = vi.fn();
    render(
      <KnowledgeSearchBar onSearch={onSearch} debounceMs={10} searchTags={searchTags} storage={memoryStorage()} />
    );
    fireEvent.change(screen.getByPlaceholderText('搜索标题、标签、内容…'), {
      target: { value: 'type:unknown 剑来' }
    });
    await waitFor(() =>
      expect(onSearch).toHaveBeenCalledWith({ keyword: 'type:unknown 剑来', types: [], tagIds: [], parsed: false })
    );
    expect(searchTags).not.toHaveBeenCalled();
  });

  it('最近搜索写入原文、去重，聚焦空输入时展示并可清空', async () => {
    const onSearch = vi.fn();
    const storage = memoryStorage();
    render(<KnowledgeSearchBar onSearch={onSearch} debounceMs={10} storage={storage} />);
    const input = screen.getByPlaceholderText('搜索标题、标签、内容…');

    fireEvent.change(input, { target: { value: '剑来' } });
    await waitFor(() => expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ keyword: '剑来' })));
    fireEvent.change(input, { target: { value: '雪夜' } });
    await waitFor(() => expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ keyword: '雪夜' })));
    fireEvent.change(input, { target: { value: '剑来' } });
    await waitFor(() => expect(readRecentSearches(storage)).toEqual(['剑来', '雪夜']));

    // 清空输入后聚焦 → 展示最近搜索
    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    fireEvent.focus(input);
    expect(screen.getByText('最近搜索')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '剑来' })).toBeInTheDocument();

    // 点击一条 → 回填并立即检索
    fireEvent.click(screen.getByRole('button', { name: '雪夜' }));
    expect(input).toHaveValue('雪夜');
    await waitFor(() => expect(onSearch).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '雪夜' })));

    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole('button', { name: '清空历史' }));
    expect(readRecentSearches(storage)).toEqual([]);
    expect(screen.queryByText('最近搜索')).toBeNull();
  });
});
