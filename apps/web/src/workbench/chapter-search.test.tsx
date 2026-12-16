import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterSearchResponse, TreeResponse } from '@storyforge/contracts';
import { ChapterSearchBox } from './chapter-search';
import { RECENT_CHAPTERS_KEY } from './chapter-navigation-model';

const workId = crypto.randomUUID();
const volumeId = crypto.randomUUID();
const tree: TreeResponse = {
  work: {
    id: workId, author_id: crypto.randomUUID(), title: '作品', description: '', status: 'active',
    is_public: true, access_code: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  volumes: [{ id: volumeId, work_id: workId, title: '第一卷', position: 0 }],
  chapters: [
    { id: 'c1', work_id: workId, volume_id: volumeId, title: '雨夜', position: 0, version: 0, content_hash: 'a'.repeat(64) }
  ]
};

const result: ChapterSearchResponse = {
  query: '线人',
  title_matches: [{ chapter_id: 'c1', title: '雨夜' }],
  content_matches: [
    { chapter_id: 'c1', title: '雨夜', snippet: '…遇见了线人…', offset: 4, paragraph_pid: 'p1' }
  ],
  truncated: { titles: false, contents: false }
};

beforeEach(() => {
  localStorage.clear();
});

describe('ChapterSearchBox (W21 T04)', () => {
  it('filters locally, groups server matches and opens the hit paragraph', async () => {
    const onFilterChange = vi.fn();
    const onOpen = vi.fn();
    const search = vi.fn().mockResolvedValue(result);
    render(<ChapterSearchBox tree={tree} onFilterChange={onFilterChange} onOpenChapter={onOpen}
      serverSearchEnabled search={search} />);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '线人' } });
    expect(onFilterChange).toHaveBeenCalledWith('线人');

    expect(await screen.findByText('章节标题 · 1')).toBeInTheDocument();
    expect(screen.getByText('正文命中 · 1')).toBeInTheDocument();
    expect(screen.getByText('…遇见了线人…')).toBeInTheDocument();
    await waitFor(() => expect(search).toHaveBeenCalledWith(workId, '线人'));

    fireEvent.click(screen.getByText('…遇见了线人…').closest('button')!);
    expect(onOpen).toHaveBeenCalledWith('c1', 'p1');
    expect(JSON.parse(localStorage.getItem(RECENT_CHAPTERS_KEY) ?? '[]')).toEqual(['c1']);
  });

  it('shows an empty state when the server returns no matches', async () => {
    render(<ChapterSearchBox tree={tree} onFilterChange={vi.fn()} onOpenChapter={vi.fn()}
      serverSearchEnabled search={vi.fn().mockResolvedValue({
        query: '不存在', title_matches: [], content_matches: [], truncated: { titles: false, contents: false }
      })} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '不存在' } });
    expect(await screen.findByText('没有匹配的章节')).toBeInTheDocument();
  });

  it('does not call the server when the search slice is off and can clear recent visits', async () => {
    localStorage.setItem(RECENT_CHAPTERS_KEY, JSON.stringify(['c1']));
    const search = vi.fn();
    render(<ChapterSearchBox tree={tree} onFilterChange={vi.fn()} onOpenChapter={vi.fn()}
      serverSearchEnabled={false} search={search} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '雨' } });
    await act(async () => { await Promise.resolve(); });
    expect(search).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '雨夜' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    expect(localStorage.getItem(RECENT_CHAPTERS_KEY)).toBeNull();
  });
});
