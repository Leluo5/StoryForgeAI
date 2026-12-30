import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Spinner } from './spinner';

describe('Spinner', () => {
  it('默认 role=status 且 aria-label 为「加载中」', () => {
    render(<Spinner />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-label', '加载中');
  });

  it('自定义 label 覆盖 aria-label 并渲染文案', () => {
    render(<Spinner label="正在保存" />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-label', '正在保存');
    expect(screen.getByText('正在保存')).toHaveClass('sf-spinner-label');
  });

  it('size 映射尺寸类名', () => {
    const { container } = render(<Spinner size="sm" />);
    expect(container.querySelector('.sf-spinner')).toHaveClass('sf-spinner--sm');
  });

  it('decorative 渲染 aria-hidden 且不产生独立 status（状态文案由邻近元素播报）', () => {
    const { container } = render(<Spinner size="sm" decorative />);
    const ring = container.querySelector('.sf-spinner');
    expect(ring).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('合并 className 到包裹层', () => {
    const { container } = render(<Spinner className="inline" />);
    expect(container.querySelector('.sf-spinner-wrap')).toHaveClass('sf-spinner-wrap', 'inline');
  });
});
