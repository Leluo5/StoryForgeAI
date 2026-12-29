import { useState } from 'react';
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

  // ---- W3 T5 APG tree 键盘 ----

  it('APG 键盘：↑↓ 在可见节点间移动焦点，roving tabindex 仅选中节点可 Tab 进入', async () => {
    const user = userEvent.setup();
    render(<Tree nodes={nodes} selectedKey="c1" />);
    const root = screen.getAllByRole('treeitem').find((el) => el.textContent?.includes('第一卷'))!;
    const c1 = screen.getAllByRole('treeitem').find((el) => el.getAttribute('aria-selected') === 'true')!;
    expect(c1).toHaveAttribute('tabindex', '0');
    expect(root).toHaveAttribute('tabindex', '-1');
    root.focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(c1);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(root);
  });

  it('APG 键盘：→ 折叠态展开、展开态进入首个子节点；← 展开态折叠、折叠态回父级（受控展开）', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [expanded, setExpanded] = useState<string[]>([]);
      return (
        <Tree
          nodes={[nodes[0]!]}
          expandedKeys={expanded}
          onToggle={(key) =>
            setExpanded((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
          }
        />
      );
    }
    render(<Harness />);
    const root = screen.getAllByRole('treeitem')[0]!;
    // treeitem 可访问名含子树全文（含 caret aria-label），定位用文本节点 + closest 避免歧义
    const chapter1 = () => screen.getByText('第一章').closest('[role="treeitem"]')!;
    root.focus();
    await user.keyboard('{ArrowRight}');
    expect(chapter1()).toBeInTheDocument(); // 折叠态 → 展开
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(chapter1()); // 展开态 → 首个子节点
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(root); // 子级 → 父级
    await user.keyboard('{ArrowLeft}');
    expect(screen.queryByRole('treeitem', { name: /第一章/ })).not.toBeInTheDocument(); // 展开态 → 折叠
  });

  it('APG 键盘：Home/End 首/末可见节点；Enter/Space 选中；焦点在 caret 按钮上时 Enter 不触发选中', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Tree nodes={nodes} onSelect={onSelect} />);
    const root = screen.getAllByRole('treeitem').find((el) => el.textContent?.includes('第一卷'))!;
    const orphan = screen.getAllByRole('treeitem').find((el) => el.textContent?.includes('独立章节'))!;
    root.focus();
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(orphan);
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(root);
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('root');
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenLastCalledWith('root');
    // 焦点在行内 caret 按钮上：Enter 交还原生按钮行为（toggle），不触发选中
    const caret = screen.getByRole('button', { name: '折叠' });
    caret.focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(2); // 计数未增加
  });
});
