import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Tree } from './tree';

const nodes = [
  {
    key: 'root',
    label: '第一卷',
    defaultExpanded: true,
    children: [
      { key: 'c1', label: '第一章' },
      { key: 'c2', label: '第二章', meta: '2k字' },
    ],
  },
  { key: 'orphan', label: '独立章节' },
];

describe('Tree', () => {
  it('渲染 role=tree 与 treeitem，选中态 aria-selected', () => {
    render(<Tree nodes={nodes} selectedKey="c1" />);
    expect(screen.getByRole('tree')).toBeInTheDocument();
    const selected = screen.getAllByRole('treeitem').filter((el) => el.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveTextContent('第一章');
  });

  it('defaultExpanded 展开子节点', () => {
    render(<Tree nodes={nodes} />);
    const items = screen.getAllByRole('treeitem');
    expect(items.some((el) => el.textContent?.includes('第一章'))).toBe(true);
    expect(items.some((el) => el.textContent?.includes('第二章'))).toBe(true);
  });

  it('点击行触发 onSelect，点击 caret 触发 onToggle 且不触发 onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    render(<Tree nodes={nodes} onSelect={onSelect} onToggle={onToggle} />);
    const rootItem = screen.getAllByRole('treeitem').find((el) => el.textContent?.includes('第一卷'))!;
    await user.click(rootItem.querySelector('.sf-tree__row')!);
    expect(onSelect).toHaveBeenCalledWith('root');
    expect(onToggle).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '折叠' }));
    expect(onToggle).toHaveBeenCalledWith('root');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('受控 expandedKeys 覆盖 defaultExpanded', () => {
    render(<Tree nodes={[nodes[0]!]} expandedKeys={[]} />);
    expect(screen.queryByRole('treeitem', { name: /第一章/ })).not.toBeInTheDocument();
  });

  it('meta 渲染在行内', () => {
    render(<Tree nodes={nodes} />);
    expect(screen.getByText('2k字')).toHaveClass('sf-tree__meta');
  });
});
