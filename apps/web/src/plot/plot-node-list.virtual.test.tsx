import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlotNode } from '@storyforge/contracts';
import { PlotNodeList } from './plot-node-list';
import { PLOT_LIST_ROW_HEIGHT, PLOT_VIRTUAL_THRESHOLD } from './plot-virtual';

const treeId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

function pad(index: number): string {
  return String(index).padStart(3, '0');
}

function node(index: number): PlotNode {
  return {
    id: `n-${pad(index)}`,
    tree_id: treeId,
    parent_id: null,
    sibling_order: index,
    title: `节点 ${pad(index)}`,
    summary: null,
    content: '',
    attributes: {},
    position: { x: (index % 25) * 260, y: Math.floor(index / 25) * 120 },
    group_id: null,
    origin: 'manual',
    created_at: now,
    updated_at: now
  };
}

function makeNodes(count: number): PlotNode[] {
  return Array.from({ length: count }, (_, index) => node(index));
}

function renderedRowIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(
    (element) => element.dataset.nodeId ?? ''
  );
}

function listElement(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>('.plot-node-list');
  if (!element) throw new Error('找不到节点列表容器');
  return element;
}

describe('PlotNodeList 滚动窗口化（T3.3 / D-5=A）', () => {
  it('≤50 节点整树渲染：行内容、缩进与选择态与改造前一致', () => {
    const parent = node(0);
    const child = { ...node(1), parent_id: parent.id };
    const nodes = [parent, child, ...makeNodes(48).slice(2)];
    const { container } = render(
      <PlotNodeList nodes={nodes} selectedNodeId={parent.id} onSelect={vi.fn()} onDelete={vi.fn()} />
    );

    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows).toHaveLength(nodes.length);
    expect(renderedRowIds(container)[0]).toBe(parent.id);
    expect(rows[1]).toHaveAttribute('aria-level', '2');
    expect(rows[1]!.style.paddingLeft).toBe('32px');
    // 未启用窗口化：没有窗口化行样式，也没有占位行
    expect(container.querySelector('.plot-list-row.is-virtualized')).toBeNull();
    expect(rows[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('500 节点只渲染滚动窗口 ± 缓冲，DOM 行数有可测上界', () => {
    const { container } = render(
      <PlotNodeList nodes={makeNodes(500)} selectedNodeId={null} onSelect={vi.fn()} onDelete={vi.fn()} />
    );

    const ids = renderedRowIds(container);
    // 480px 兜底视口（12 行）+ 上下各 8 行缓冲，实测 20 行
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(24);
    expect(ids.length).toBeLessThan(PLOT_VIRTUAL_THRESHOLD);
    expect(ids[0]).toBe('n-000');
    expect(ids).not.toContain('n-499');
    expect(screen.queryByText('节点 499')).toBeNull();
    // 窗口化行固定高度，滚动位置才能换算成窗口
    expect(container.querySelectorAll('.plot-list-row.is-virtualized')).toHaveLength(ids.length);
  });

  it('滚动到底部时窗口按滚动位置更新，末条可点击选中', () => {
    const onSelect = vi.fn();
    // 选中项被滚出窗口：仍保留一个可 Tab 进入的行，键盘入口不消失
    const { container } = render(
      <PlotNodeList nodes={makeNodes(500)} selectedNodeId="n-000" onSelect={onSelect} onDelete={vi.fn()} />
    );

    const list = listElement(container);
    list.scrollTop = PLOT_LIST_ROW_HEIGHT * 480;
    fireEvent.scroll(list);

    const ids = renderedRowIds(container);
    expect(ids).toContain('n-499');
    expect(ids).not.toContain('n-000');
    expect(ids.length).toBeLessThanOrEqual(32);
    const rows = [...container.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows[0]).toHaveAttribute('tabindex', '0');
    expect(rows[0]).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(screen.getByText('节点 499'));
    expect(onSelect).toHaveBeenCalledWith('n-499');
  });

  it('End 键跳到末条：窗口跟随选中行滚动并聚焦', () => {
    const onSelect = vi.fn();
    const view = render(
      <PlotNodeList nodes={makeNodes(500)} selectedNodeId="n-000" onSelect={onSelect} onDelete={vi.fn()} />
    );

    const first = view.container.querySelector<HTMLElement>('[role="treeitem"]')!;
    fireEvent.keyDown(first, { key: 'End' });
    expect(onSelect).toHaveBeenLastCalledWith('n-499');

    view.rerender(
      <PlotNodeList nodes={makeNodes(500)} selectedNodeId="n-499" onSelect={onSelect} onDelete={vi.fn()} />
    );

    const last = view.container.querySelector<HTMLElement>('[data-node-id="n-499"]');
    expect(last).not.toBeNull();
    expect(last).toHaveAttribute('aria-selected', 'true');
    expect(last).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(last);
    expect(listElement(view.container).scrollTop).toBeGreaterThan(0);
  });

  it('窗口化后右键菜单与删除按钮仍指向真实节点', () => {
    const onNodeContextMenu = vi.fn();
    const onDelete = vi.fn();
    const { container } = render(
      <PlotNodeList
        nodes={makeNodes(200)}
        selectedNodeId={null}
        onSelect={vi.fn()}
        onDelete={onDelete}
        onNodeContextMenu={onNodeContextMenu}
      />
    );

    const row = container.querySelector<HTMLElement>('[data-node-id="n-001"]')!;
    fireEvent.contextMenu(row, { clientX: 40, clientY: 60 });
    expect(onNodeContextMenu).toHaveBeenCalledWith('n-001', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: '删除节点 节点 001' }));
    expect(onDelete).toHaveBeenCalledWith('n-001');
  });
});
