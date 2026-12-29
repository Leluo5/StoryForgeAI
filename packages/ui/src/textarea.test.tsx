import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Textarea } from './textarea';

describe('Textarea', () => {
  it('label 通过 htmlFor 关联文本域', () => {
    render(<Textarea label="简介" placeholder="请输入简介" />);
    const ta = screen.getByLabelText('简介');
    expect(ta).toHaveAttribute('placeholder', '请输入简介');
    expect(ta).toHaveClass('sf-textarea');
  });

  it('error 时标记 aria-invalid 并以 role=alert 播报', () => {
    render(<Textarea label="简介" error="不能为空" />);
    expect(screen.getByLabelText('简介')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('不能为空');
  });

  it('输入触发 onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Textarea label="简介" onChange={onChange} />);
    await user.type(screen.getByLabelText('简介'), 'hello');
    expect(screen.getByLabelText('简介')).toHaveValue('hello');
    expect(onChange).toHaveBeenCalled();
  });

  it('rows 等原生属性透传', () => {
    render(<Textarea label="简介" rows={6} />);
    expect(screen.getByLabelText('简介')).toHaveAttribute('rows', '6');
  });
});
