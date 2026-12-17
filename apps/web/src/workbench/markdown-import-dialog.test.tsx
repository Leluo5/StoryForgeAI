import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownImportDialog } from './markdown-import-dialog';
import type { ImportDraftVolume } from './markdown-import';

const draft: ImportDraftVolume[] = [{
  title: '第一卷',
  chapters: [
    { title: '第一章', markdown: '正文一' },
    { title: '第二章', markdown: '正文二' }
  ]
}];

describe('MarkdownImportDialog (W19 T08)', () => {
  it('previews volumes/chapters and submits one import request', async () => {
    const submit = vi.fn().mockResolvedValue({
      dry_run: false, preview: { volume_count: 1, chapter_count: 2, characters: 6, volumes: [] },
      created_volume_ids: ['v1'], created_chapter_ids: ['c1', 'c2'], created_chapters: []
    });
    const onImported = vi.fn();
    const onClose = vi.fn();
    render(<MarkdownImportDialog workId="w1" draft={draft} onClose={onClose} onImported={onImported} submit={submit} />);

    expect(screen.getByText(/将新建 1 个卷、2 个章节/)).toBeInTheDocument();
    expect(screen.getByText('第一章')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith('w1', {
      volumes: [{ title: '第一卷', chapters: [{ title: '第一章', markdown: '正文一' }, { title: '第二章', markdown: '正文二' }] }],
      dry_run: false
    }));
    expect(onImported).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the error when the import fails', async () => {
    const submit = vi.fn().mockRejectedValue(new Error('导入失败'));
    const onClose = vi.fn();
    render(<MarkdownImportDialog workId="w1" draft={draft} onClose={onClose} onImported={vi.fn()} submit={submit} />);
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('导入失败');
    expect(onClose).not.toHaveBeenCalled();
  });
});
