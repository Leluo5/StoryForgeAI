// ============================================================================
// 知识库管理页 · 游标翻页（F-03 / T1.2）
// 覆盖：翻页拼接去重与顺序、到底不重复请求、失败可重试、筛选变化后游标重置。
// ============================================================================

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { KnowledgeManager } from './knowledge-manager';
import { knowledgeClient } from './knowledge-client';
import { ApiError } from '../api/client';
import type { KnowledgeEntrySummary } from '@storyforge/contracts';

vi.mock('../works/writing-client', () => ({
  listWorks: vi.fn()
}));

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listTags: vi.fn(),
    listEntries: vi.fn(),
    fetchEntry: vi.fn(),
    listRefs: vi.fn(),
    listJobs: vi.fn(),
    fetchSettings: vi.fn()
  }
}));

const listTags = knowledgeClient.listTags as ReturnType<typeof vi.fn>;
const listEntries = knowledgeClient.listEntries as ReturnType<typeof vi.fn>;
const listRefs = knowledgeClient.listRefs as ReturnType<typeof vi.fn>;

function summary(id: string, title: string): KnowledgeEntrySummary {
  return {
    kind: 'entry',
    id,
    entry_type: 'article',
    title,
    excerpt: `摘要 ${title}`,
    tags: [],
    structure_status: 'ready',
    favorite: false,
    pinned: false,
    created_at: '2026-11-24T00:00:00.000Z',
    updated_at: '2026-11-24T00:00:00.000Z',
    type_source: 'manual'
  };
}

function page(items: KnowledgeEntrySummary[], nextCursor: string | null, total = items.length) {
  return { items, next_cursor: nextCursor, total };
}

function renderManager(): { container: HTMLElement } {
  return render(
    <MemoryRouter>
      <KnowledgeManager />
    </MemoryRouter>
  );
}

function cardTitles(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.kb-mgr__card-title')].map((node) => node.textContent ?? '');
}

function lastQuery(): Record<string, unknown> {
  const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
  return calls.at(-1)?.[0] ?? {};
}

describe('KnowledgeManager · 游标翻页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listTags.mockResolvedValue([]);
    listRefs.mockResolvedValue([]);
    listEntries.mockResolvedValue(page([], null));
    localStorage.removeItem('knowledge-refs');
    localStorage.removeItem('knowledge.preview');
  });

  it('按游标续页拼接：保持服务端顺序且重复条目只保留一次', async () => {
    listEntries
      .mockResolvedValueOnce(page([summary('e1', '第一条'), summary('e2', '第二条')], 'c1', 3))
      .mockResolvedValueOnce(page([summary('e2', '第二条'), summary('e3', '第三条')], null, 3));

    const { container } = renderManager();
    await screen.findByText('第一条');

    await userEvent.click(screen.getByRole('button', { name: '加载更多' }));

    await screen.findByText('第三条');
    expect(cardTitles(container)).toEqual(['第一条', '第二条', '第三条']);
    expect(listEntries).toHaveBeenCalledTimes(2);
    expect(lastQuery().cursor).toBe('c1');
    // 到底后不再渲染「加载更多」，避免重复请求
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
    expect(screen.getByText('已加载全部 3 条')).toBeInTheDocument();
  });

  it('已到末页时不渲染加载更多，也不发起续页请求', async () => {
    listEntries.mockResolvedValue(page([summary('e1', '第一条')], null, 1));

    renderManager();
    await screen.findByText('第一条');

    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();
    expect(screen.getByText('已加载全部 1 条')).toBeInTheDocument();
    expect(listEntries).toHaveBeenCalledTimes(1);
  });

  it('续页失败保留游标并可重试成功', async () => {
    listEntries
      .mockResolvedValueOnce(page([summary('e1', '第一条')], 'c1', 2))
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL', '服务器错误', undefined, 'req-1'))
      .mockResolvedValueOnce(page([summary('e2', '第二条')], null, 2));

    renderManager();
    await screen.findByText('第一条');

    await userEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(await screen.findByText(/加载更多失败/)).toBeInTheDocument();
    expect(screen.getByText('第一条')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '重试' }));

    await screen.findByText('第二条');
    expect(listEntries).toHaveBeenCalledTimes(3);
    expect(lastQuery().cursor).toBe('c1');
    expect(screen.queryByText(/加载更多失败/)).toBeNull();
  });

  it('筛选变化后游标重置，续页请求使用新筛选的游标', async () => {
    listEntries
      .mockResolvedValueOnce(page([summary('e1', '第一条')], 'c1', 2))
      .mockResolvedValueOnce(page([summary('e2', '第二条')], 'c2', 2))
      .mockResolvedValueOnce(page([summary('e3', '第三条')], null, 2));

    renderManager();
    await screen.findByText('第一条');

    await userEvent.selectOptions(screen.getByLabelText('类型多选'), 'novel');
    await screen.findByText('第二条');
    await waitFor(() => {
      expect(lastQuery().types).toEqual(['novel']);
      expect(lastQuery().cursor).toBeUndefined();
    });

    await userEvent.click(screen.getByRole('button', { name: '加载更多' }));
    await screen.findByText('第三条');
    expect(lastQuery().cursor).toBe('c2');
  });
});
