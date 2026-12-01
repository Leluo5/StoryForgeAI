import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommentComposer } from './comment-composer';
import { createComment } from './collab-client';
import type { CommentComposerPayload } from '../editor/types';

vi.mock('./collab-client', () => ({ createComment: vi.fn() }));

const payload: CommentComposerPayload = {
  snapshot: { from: 1, to: 5, text: '选中的原文', baseVersion: 3 },
  anchor: {
    start: 1,
    end: 5,
    original_text: '选中的原文',
    before_text: '',
    after_text: '后续',
    version: 3
  },
  coords: { top: 10, bottom: 18, left: 40, right: 80 }
};

beforeEach(() => {
  vi.mocked(createComment).mockReset();
});

describe('CommentComposer（§3.7 添加评论浮层）', () => {
  it('提交调用真实 createComment 并关闭', async () => {
    vi.mocked(createComment).mockResolvedValue({ comment: {} } as never);
    const onClose = vi.fn();
    render(<CommentComposer workId="w1" chapterId="c1" payload={payload} onClose={onClose} />);

    fireEvent.change(screen.getByLabelText('新评论'), { target: { value: '这是一条评论' } });
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createComment).toHaveBeenCalledWith('w1', 'c1', { anchor: payload.anchor, content: '这是一条评论' });
  });

  it('提交失败保留草稿并提示错误', async () => {
    vi.mocked(createComment).mockRejectedValue(new Error('网络异常'));
    const onClose = vi.fn();
    render(<CommentComposer workId="w1" chapterId="c1" payload={payload} onClose={onClose} />);

    const input = screen.getByLabelText('新评论') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '草稿内容' } });
    fireEvent.click(screen.getByRole('button', { name: '提交' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('网络异常');
    expect(input.value).toBe('草稿内容');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Esc 关闭浮层', () => {
    const onClose = vi.fn();
    render(<CommentComposer workId="w1" chapterId="c1" payload={payload} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog', { name: '添加评论' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
