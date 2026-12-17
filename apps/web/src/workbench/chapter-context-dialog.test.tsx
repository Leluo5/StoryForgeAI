import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChapterContextResponse } from '@storyforge/contracts';
import { ChapterContextDialog } from './chapter-context-dialog';
import { knowledgeClient } from '../knowledge/knowledge-client';

const workId = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const nodeId = crypto.randomUUID();
const refId = crypto.randomUUID();

const data: ChapterContextResponse = {
  chapter_id: chapterId,
  plot_nodes: [
    { node_id: nodeId, title: '初遇', paragraph_pid: 'p1', excerpt: '主角初遇线人', status: 'active' }
  ],
  knowledge_refs: [
    { ref_id: refId, entry_id: 'entry-1', title: '旧设定', entry_type: 'setting', ref_status: 'active' }
  ]
};

describe('ChapterContextDialog (W21 T07)', () => {
  it('lists plot nodes and knowledge refs and supports jump/cancel', async () => {
    const onOpenPlotNode = vi.fn();
    const onClose = vi.fn();
    vi.spyOn(knowledgeClient, 'removeRef').mockResolvedValue({ ok: true });
    render(<ChapterContextDialog workId={workId} chapterId={chapterId} chapterTitle="第一章"
      onClose={onClose} onOpenPlotNode={onOpenPlotNode} fetchContext={vi.fn().mockResolvedValue(data)} />);

    expect(await screen.findByRole('button', { name: '初遇' })).toBeInTheDocument();
    expect(screen.getByText('主角初遇线人')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '初遇' }));
    expect(onOpenPlotNode).toHaveBeenCalledWith(nodeId);

    const link = screen.getByRole('link', { name: '旧设定' });
    expect(link.getAttribute('href')).toContain('entry-1');
    fireEvent.click(screen.getByRole('button', { name: '取消关联' }));
    await waitFor(() => expect(knowledgeClient.removeRef).toHaveBeenCalledWith(workId, refId));
    await waitFor(() => expect(screen.queryByRole('link', { name: '旧设定' })).toBeNull());
  });

  it('degrades to an empty message when there is no anchor or reference', async () => {
    render(<ChapterContextDialog workId={workId} chapterId={chapterId} chapterTitle="第一章"
      onClose={vi.fn()} onOpenPlotNode={vi.fn()}
      fetchContext={vi.fn().mockResolvedValue({ chapter_id: chapterId, plot_nodes: [], knowledge_refs: [] })} />);
    expect(await screen.findByText('本章暂无剧情锚点，右键只做章节定位。')).toBeInTheDocument();
    expect(screen.getByText('本作品暂无引用知识条目。')).toBeInTheDocument();
  });
});
