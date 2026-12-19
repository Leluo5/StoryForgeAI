import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import { ChapterExportDialog } from './chapter-export-dialog';

const chapter = {
  title: '第一章 雨夜',
  document: parseDocument({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '雨夜' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '林墨走进客栈。' }] }
    ]
  }).toJSON()
};

function renderDialog(onFlush = vi.fn().mockResolvedValue(true)) {
  const client = { getChapter: vi.fn().mockResolvedValue(chapter) };
  const onClose = vi.fn();
  render(
    <ChapterExportDialog
      workId="work-1"
      workTitle="长夜行"
      chapterId="chapter-1"
      chapterTitle="第一章 雨夜"
      client={client}
      onFlush={onFlush}
      onClose={onClose}
      onNotify={vi.fn()}
    />
  );
  return { client, onClose, onFlush };
}

describe('ChapterExportDialog (W3 6e)', () => {
  it('flushes before reading, previews markdown and offers both formats', async () => {
    const { client, onFlush } = renderDialog();
    await waitFor(() => expect(onFlush).toHaveBeenCalled());
    await waitFor(() => expect(client.getChapter).toHaveBeenCalledWith('work-1', 'chapter-1'));
    await waitFor(() => expect(screen.getByLabelText('导出预览')).toHaveTextContent('雨夜'));
    expect(screen.getByLabelText('导出预览')).toHaveTextContent('# 第一章 雨夜');
    expect(screen.getByText('长夜行_第一章 雨夜.md')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: '纯文本' }));
    expect(screen.getByLabelText('导出预览')).toHaveTextContent('林墨走进客栈。');
    expect(screen.getByText('长夜行_第一章 雨夜.txt')).toBeInTheDocument();
  });

  it('warns when the flush fails and blocks export until the author chooses to continue', async () => {
    renderDialog(vi.fn().mockResolvedValue(false));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('最新改动可能尚未保存成功'));
    expect(screen.getByRole('button', { name: '下载' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '仍然导出' }));
    expect(screen.getByRole('button', { name: '下载' })).toBeEnabled();
  });

  it('closes on Escape', async () => {
    const { onClose } = renderDialog();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
