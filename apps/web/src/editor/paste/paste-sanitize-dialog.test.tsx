import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PasteSanitizeDialog } from './paste-sanitize-dialog';

describe('PasteSanitizeDialog', () => {
  it('defaults to basic formatting and remembers the choice for the session', async () => {
    const onChoose = vi.fn();
    render(<PasteSanitizeDialog onChoose={onChoose} onCancel={vi.fn()} />);
    expect(screen.getByLabelText('选择粘贴格式')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /保留基本格式/ })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: '粘贴' }));
    expect(onChoose).toHaveBeenCalledWith('basic', true);
  });

  it('can paste as plain text without remembering', async () => {
    const onChoose = vi.fn();
    render(<PasteSanitizeDialog onChoose={onChoose} onCancel={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: /仅文本/ }));
    await userEvent.click(screen.getByLabelText('本次会话不再询问'));
    await userEvent.click(screen.getByRole('button', { name: '粘贴' }));
    expect(onChoose).toHaveBeenCalledWith('text', false);
  });

  it('cancels the pending paste', async () => {
    const onCancel = vi.fn();
    render(<PasteSanitizeDialog onChoose={vi.fn()} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onCancel).toHaveBeenCalled();
  });
});
