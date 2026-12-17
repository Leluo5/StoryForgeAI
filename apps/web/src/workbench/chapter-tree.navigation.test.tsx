import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { TreeResponse, WorkNavigationResponse } from '@storyforge/contracts';
import { ChapterTree } from './chapter-tree';

const workId = crypto.randomUUID();
const volumeId = crypto.randomUUID();
const firstId = crypto.randomUUID();
const secondId = crypto.randomUUID();
const tree: TreeResponse = {
  work: {
    id: workId, author_id: crypto.randomUUID(), title: '作品', description: '', status: 'active',
    is_public: true, access_code: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  volumes: [{ id: volumeId, work_id: workId, title: '第一卷', position: 0 }],
  chapters: [
    { id: firstId, work_id: workId, volume_id: volumeId, title: '第一章', position: 0, version: 0, content_hash: 'a'.repeat(64) },
    { id: secondId, work_id: workId, volume_id: volumeId, title: '第二章', position: 1, version: 0, content_hash: 'a'.repeat(64) }
  ]
};
const navigation: WorkNavigationResponse = {
  work_id: workId,
  volumes: [{
    id: volumeId, title: '第一卷', position: 0, chapter_count: 2, word_count: 1500, word_target: 3000,
    chapters: [
      { id: firstId, volume_id: volumeId, title: '第一章', position: 0, stage: 'revising', word_count: 1000, word_target: 2000, pending: { revisions: 1, todos: 2, comments: 0 }, last_edited_at: null },
      { id: secondId, volume_id: volumeId, title: '第二章', position: 1, stage: 'draft', word_count: 500, word_target: 1000, pending: { revisions: 0, todos: 0, comments: 1 }, last_edited_at: null }
    ]
  }],
  totals: { chapter_count: 2, word_count: 1500, word_target: 3000 }
};

describe('ChapterTree navigation extras (W21)', () => {
  it('renders at most two health badges plus overflow and a stage dot', () => {
    render(<MemoryRouter><ChapterTree tree={tree} currentChapterId={firstId} onOpen={vi.fn()} onAction={vi.fn()} navigation={navigation} /></MemoryRouter>);
    expect(screen.getByText('修订 1')).toBeInTheDocument();
    expect(screen.getByText('待办 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '另有 1 个状态' })).toBeInTheDocument();
    expect(screen.getByTitle('阶段：修订中')).toBeInTheDocument();
  });

  it('supports j/k/Enter keyboard navigation without stealing editor focus', async () => {
    const open = vi.fn();
    render(<MemoryRouter><ChapterTree tree={tree} currentChapterId={firstId} onOpen={open} onAction={vi.fn()} keyboardEnabled /></MemoryRouter>);
    const first = screen.getByRole('link', { name: '第一章' });
    first.focus();
    await userEvent.keyboard('j');
    expect(screen.getByRole('link', { name: '第二章' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(open).toHaveBeenCalledWith(secondId);
  });

  it('selects chapters and previews a batch rename before applying', async () => {
    const onBatch = vi.fn()
      .mockResolvedValueOnce({ action: 'rename_sequential', dry_run: true, updated: [], deleted_ids: [], preview: [{ id: firstId, title: '第 1 章' }, { id: secondId, title: '第 2 章' }] })
      .mockResolvedValueOnce({ action: 'rename_sequential', dry_run: false, updated: [], deleted_ids: [], preview: [] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MemoryRouter><ChapterTree tree={tree} currentChapterId={firstId} onOpen={vi.fn()} onAction={vi.fn()}
      batchEnabled onBatch={onBatch} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('checkbox', { name: '选择第一章' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择第二章' }));
    expect(screen.getByText('已选 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '批量重命名' }));
    await waitFor(() => expect(onBatch).toHaveBeenCalledTimes(2));
    expect(onBatch.mock.calls[0]?.[0]).toMatchObject({ action: 'rename_sequential', dry_run: true, ids: [firstId, secondId] });
    expect(onBatch.mock.calls[1]?.[0]).toMatchObject({ action: 'rename_sequential', dry_run: false });
  });

  it('exposes the cross-module context entry only when linkage is enabled', async () => {
    const onChapterContext = vi.fn();
    const { rerender } = render(<MemoryRouter><ChapterTree tree={tree} currentChapterId={firstId} onOpen={vi.fn()}
      onAction={vi.fn()} linkageEnabled={false} onChapterContext={onChapterContext} /></MemoryRouter>);
    fireEvent.contextMenu(screen.getByRole('link', { name: '第一章' }));
    expect(screen.queryByRole('menuitem', { name: '查看剧情节点 / 关联知识' })).toBeNull();

    rerender(<MemoryRouter><ChapterTree tree={tree} currentChapterId={firstId} onOpen={vi.fn()}
      onAction={vi.fn()} linkageEnabled onChapterContext={onChapterContext} /></MemoryRouter>);
    fireEvent.contextMenu(screen.getByRole('link', { name: '第一章' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '查看剧情节点 / 关联知识' }));
    expect(onChapterContext).toHaveBeenCalledWith(firstId);
  });
});
