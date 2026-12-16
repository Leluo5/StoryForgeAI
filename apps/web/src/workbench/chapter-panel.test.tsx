import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TreeResponse } from '@storyforge/contracts';
import { ChapterPanel } from './chapter-panel';

vi.mock('../knowledge/knowledge-drawer', () => ({
  KnowledgeDrawer: () => <div data-testid="kb-embedded">知识库面板</div>
}));

const outlineClient = {
  listEntries: async () => ({
    items: [{ id: 'entry-1', title: '小说条目' }],
    next_cursor: null,
    total: 1
  }),
  fetchEntry: async () => ({
    title: '小说条目',
    outline: {
      chapters: [{ title: '第一章', summary: '开端' }],
      plot_nodes: [],
      character_relations: [],
      story_lines: []
    }
  })
} as unknown as Parameters<typeof ChapterPanel>[0]['outlineClient'];

const workId = crypto.randomUUID();
const volumeId = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const tree: TreeResponse = {
  work: {
    id: workId, author_id: crypto.randomUUID(), title: '作品', description: '', status: 'active',
    is_public: true, access_code: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  volumes: [{ id: volumeId, work_id: workId, title: '第一卷', position: 0 }],
  chapters: [
    { id: chapterId, work_id: workId, volume_id: volumeId, title: '第一章', position: 0, version: 0, content_hash: 'a'.repeat(64) }
  ]
};

describe('ChapterPanel (W21 T03)', () => {
  it('switches three tabs without unmounting the chapter tree', async () => {
    render(<ChapterPanel
      tree={tree}
      currentChapterId={chapterId}
      onOpen={vi.fn()}
      onAction={vi.fn().mockResolvedValue(undefined)}
      healthEnabled={false}
      metaEnabled={false}
      searchEnabled={false}
      batchEnabled={false}
      keyboardEnabled={false}
      dragEnabled={false}
      linkageEnabled={false}
      outlineClient={outlineClient}
    />);

    expect(screen.getByRole('tab', { name: '章节' })).toHaveAttribute('aria-selected', 'true');
    const chapterLink = screen.getByRole('link', { name: '第一章' });
    expect(chapterLink).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByTestId('kb-embedded')).toBeInTheDocument();
    // 三个面板保持挂载：章节树仍在 DOM（仅隐藏；隐藏节点不参与 role 查询，改用 DOM 断言）
    expect(document.querySelector('[data-chapter-link]')?.closest('[hidden]')).not.toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: '大纲' }));
    await waitFor(() => expect(screen.getByText('开端')).toBeInTheDocument());
    expect(screen.queryByText('情节节点')).toBeNull();
  });
});
