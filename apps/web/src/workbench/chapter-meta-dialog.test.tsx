import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChapterMetaDialog } from './chapter-meta-dialog';

describe('ChapterMetaDialog (W21 T06)', () => {
  it('saves stage and non-negative target, rejecting invalid input', async () => {
    const save = vi.fn().mockResolvedValue({ id: 'c1', stage: 'revising', word_target: 2500, last_edited_at: null });
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(<ChapterMetaDialog workId="w1" chapterId="c1" chapterTitle="第一章" stage="draft" wordTarget={0}
      onClose={onClose} onSaved={onSaved} save={save} />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'revising' } });
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('目标字数必须是非负整数')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('w1', 'c1', { stage: 'revising', word_target: 2500 }));
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('W19 T05：流水线开启时只列出合法流转阶段', () => {
    render(<ChapterMetaDialog workId="w1" chapterId="c1" chapterTitle="第一章" stage="draft" wordTarget={0}
      onClose={vi.fn()} onSaved={vi.fn()} stagePipelineEnabled
      save={vi.fn().mockResolvedValue({ id: 'c1', stage: 'draft', word_target: 0, last_edited_at: null, stage_updated_at: null })} />);
    const options = Array.from(screen.getByRole('combobox').querySelectorAll('option')).map((option) => option.value);
    expect(options).toEqual(['draft', 'revising', 'pending_publish']);
    expect(options).not.toContain('published');
  });
});
