import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './button';

describe('Button', () => {
  it('默认渲染 primary 变体且 type 为 button', () => {
    render(<Button>保存</Button>);
    const btn = screen.getByRole('button', { name: '保存' });
    expect(btn).toHaveClass('sf-btn', 'sf-btn--primary');
    expect(btn).toHaveAttribute('type', 'button');
    expect(btn).toBeEnabled();
  });

  it('variant/size/block 映射到对应类名', () => {
    render(
      <Button variant="danger" size="sm" block>
        删除
      </Button>,
    );
    const btn = screen.getByRole('button', { name: '删除' });
    expect(btn).toHaveClass('sf-btn--danger', 'sf-btn--sm', 'sf-btn--block');
  });

  it('loading 时禁用并标记 aria-busy，spinner 对屏幕阅读器隐藏', () => {
    render(<Button loading>提交</Button>);
    const btn = screen.getByRole('button', { name: '提交' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(document.querySelector('.sf-spinner--sm')).toHaveAttribute('aria-hidden', 'true');
  });

  it('非 loading 时渲染 icon 且 aria-hidden', () => {
    render(<Button icon={<span data-testid="icon">✓</span>}>确认</Button>);
    expect(screen.getByTestId('icon')).toBeInTheDocument();
    expect(screen.getByTestId('icon').parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('loading 态不渲染 icon', () => {
    render(
      <Button loading icon={<span data-testid="icon">✓</span>}>
        确认
      </Button>,
    );
    expect(screen.queryByTestId('icon')).not.toBeInTheDocument();
  });

  it('点击触发 onClick；disabled 时点击无效', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>操作</Button>);
    await user.click(screen.getByRole('button', { name: '操作' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<Button onClick={onClick} disabled>操作</Button>);
    await user.click(screen.getByRole('button', { name: '操作' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('透传原生属性并合并 className', () => {
    render(
      <Button className="extra" data-testid="btn" form="f1">
        提交
      </Button>,
    );
    const btn = screen.getByTestId('btn');
    expect(btn).toHaveClass('sf-btn', 'extra');
    expect(btn).toHaveAttribute('form', 'f1');
  });
});
