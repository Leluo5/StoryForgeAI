import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppearanceDialog } from './appearance-dialog';

describe('AppearanceDialog (W3 6f)', () => {
  it('selects the paper theme and confirms', async () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(<AppearanceDialog theme="default" onChange={onChange} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: '外观设置' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /米黄/ }));
    expect(onChange).toHaveBeenCalledWith('paper');
    await userEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('closes from the X button', async () => {
    const onClose = vi.fn();
    render(<AppearanceDialog theme="default" onChange={vi.fn()} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: '关闭外观设置' }));
    expect(onClose).toHaveBeenCalled();
  });
});
