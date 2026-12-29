import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Tabs } from './tabs';

describe('Tabs', () => {
  const items = [
    { key: 'a', label: '页签A' },
    { key: 'b', label: '页签B' },
  ];

  it('渲染 tablist 与激活态', () => {
    render(<Tabs items={items} activeKey="a" onChange={() => undefined} />);
    const list = screen.getByRole('tablist');
    expect(list).toBeInTheDocument();
    const tabA = screen.getByRole('tab', { name: '页签A' });
    const tabB = screen.getByRole('tab', { name: '页签B' });
    expect(tabA).toHaveAttribute('aria-selected', 'true');
    expect(tabA).toHaveClass('sf-tabs__tab--active');
    expect(tabB).toHaveAttribute('aria-selected', 'false');
    expect(tabB).not.toHaveClass('sf-tabs__tab--active');
  });

  it('点击页签触发 onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Tabs items={items} activeKey="a" onChange={onChange} />);
    await user.click(screen.getByRole('tab', { name: '页签B' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('禁用页签不可点击', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Tabs items={[{ key: 'a', label: 'A' }, { key: 'b', label: 'B', disabled: true }]} activeKey="a" onChange={onChange} />);
    const disabledTab = screen.getByRole('tab', { name: 'B' });
    expect(disabledTab).toBeDisabled();
    await user.click(disabledTab);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('badge 数字 >0 渲染角标，0 不渲染', () => {
    const { rerender } = render(
      <Tabs items={[{ key: 'a', label: 'A', badge: 3 }]} activeKey="a" onChange={() => undefined} />,
    );
    expect(screen.getByText('3')).toHaveAttribute('aria-label', '3 条');

    rerender(<Tabs items={[{ key: 'a', label: 'A', badge: 0 }]} activeKey="a" onChange={() => undefined} />);
    expect(screen.queryByText('3')).not.toBeInTheDocument();
  });

  it('渲染 tabpanel 内容与 label', () => {
    render(<Tabs items={items} activeKey="a" onChange={() => undefined} label="功能页签">内容</Tabs>);
    expect(screen.getByRole('tablist')).toHaveAttribute('aria-label', '功能页签');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('内容');
  });

  // ---- W3 T5 APG tabs 键盘 ----

  it('APG 键盘：→/← 循环移动并自动激活（跳过禁用项）', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Tabs
        items={[{ key: 'a', label: 'A' }, { key: 'b', label: 'B', disabled: true }, { key: 'c', label: 'C' }]}
        activeKey="a"
        onChange={onChange}
      />,
    );
    const tabA = screen.getByRole('tab', { name: 'A' });
    tabA.focus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('c'); // B 禁用，跳到 C
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('a'); // 末尾循环回首项
    await user.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith('c');
    expect(screen.getByRole('tab', { name: 'C' })).toHaveFocus();
  });

  it('APG 键盘：Home/End 移动到首/末可用页签', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Tabs items={items} activeKey="b" onChange={onChange} />);
    screen.getByRole('tab', { name: '页签B' }).focus();
    await user.keyboard('{Home}');
    expect(onChange).toHaveBeenLastCalledWith('a');
    expect(screen.getByRole('tab', { name: '页签A' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(onChange).toHaveBeenLastCalledWith('b');
    expect(screen.getByRole('tab', { name: '页签B' })).toHaveFocus();
  });

  it('roving tabindex：仅激活页签可 Tab 进入；tab/panel 经 aria-controls 与 aria-labelledby 关联', () => {
    render(<Tabs items={items} activeKey="b" onChange={() => undefined} label="功能页签">内容</Tabs>);
    const tabA = screen.getByRole('tab', { name: '页签A' });
    const tabB = screen.getByRole('tab', { name: '页签B' });
    expect(tabB).toHaveAttribute('tabindex', '0');
    expect(tabA).toHaveAttribute('tabindex', '-1');
    const panel = screen.getByRole('tabpanel');
    expect(tabB).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', tabB.id);
  });
});
