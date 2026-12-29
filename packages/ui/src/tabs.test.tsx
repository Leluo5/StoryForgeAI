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
});
