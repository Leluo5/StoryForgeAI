import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Toolbar } from './toolbar';

describe('Toolbar', () => {
  const buttons = [
    { key: 'bold', label: '加粗', onClick: () => undefined },
    { key: 'italic', label: '斜体', onClick: () => undefined, active: true },
  ];

  it('渲染 role=toolbar 与按钮', () => {
    render(<Toolbar buttons={buttons} />);
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '加粗' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '斜体' })).toBeInTheDocument();
  });

  it('active 按钮标记 aria-pressed 并附加激活类', () => {
    render(<Toolbar buttons={buttons} />);
    const active = screen.getByRole('button', { name: '斜体' });
    expect(active).toHaveAttribute('aria-pressed', 'true');
    expect(active).toHaveClass('sf-toolbar__btn--active');
    expect(screen.getByRole('button', { name: '加粗' })).not.toHaveAttribute('aria-pressed');
  });

  it('点击触发 onClick', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Toolbar buttons={[{ key: 'x', label: 'X', onClick }]} />);
    await user.click(screen.getByRole('button', { name: 'X' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('disabled 按钮不可点击，title 透传', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<Toolbar buttons={[{ key: 'y', label: 'Y', onClick, disabled: true, title: '不可用' }]} />);
    const btn = screen.getByRole('button', { name: 'Y' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', '不可用');
    await user.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('渲染 extra 扩展区', () => {
    render(<Toolbar buttons={buttons} extra={<span data-testid="extra">扩展</span>} />);
    expect(screen.getByTestId('extra')).toBeInTheDocument();
  });
});
