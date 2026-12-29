import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Input } from './input';

describe('Input', () => {
  it('label 通过 htmlFor 关联输入框（自动 id）', () => {
    render(<Input label="作品名" placeholder="请输入" />);
    const input = screen.getByLabelText('作品名');
    expect(input).toHaveAttribute('placeholder', '请输入');
    expect(input).toHaveClass('sf-input');
  });

  it('显式 id 优先于自动 id', () => {
    render(<Input label="章节" id="chapter-field" />);
    expect(screen.getByLabelText('章节')).toHaveAttribute('id', 'chapter-field');
  });

  it('error 时标记 aria-invalid 并以 role=alert 播报', () => {
    render(<Input label="邮箱" error="格式不正确" />);
    expect(screen.getByLabelText('邮箱')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('格式不正确');
  });

  it('无 error 时不渲染 alert 且无 aria-invalid', () => {
    render(<Input label="昵称" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('昵称')).not.toHaveAttribute('aria-invalid');
  });

  it('输入触发 onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Input label="搜索" onChange={onChange} />);
    await user.type(screen.getByLabelText('搜索'), 'abc');
    expect(screen.getByLabelText('搜索')).toHaveValue('abc');
    expect(onChange).toHaveBeenCalled();
  });

  it('wrapperClassName 作用于字段包裹层', () => {
    render(<Input label="字段" wrapperClassName="w-half" />);
    expect(document.querySelector('.sf-field')).toHaveClass('w-half');
  });
});
