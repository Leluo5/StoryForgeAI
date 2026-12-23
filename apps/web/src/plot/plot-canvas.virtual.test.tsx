import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlotGroup, PlotLink, PlotNode } from '@storyforge/contracts';
import { PlotCanvas } from './plot-canvas';

const treeId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

function pad(index: number): string {
  return String(index).padStart(3, '0');
}

/** 网格节点：25 列，列距 260 / 行距 120，与 autoLayout 的 COL_GAP / ROW_GAP 同量级 */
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

function link(index: number): PlotLink {
  return {
    id: `link-${pad(index)}`,
    tree_id: treeId,
    source_id: `n-${pad(index)}`,
    target_id: `n-${pad(index + 1)}`,
    type: 'linear',
    label: null,
    causal_type: null,
    created_at: now
  };
}

function makeNodes(count: number): PlotNode[] {
  return Array.from({ length: count }, (_, index) => node(index));
}

interface RenderOptions {
  nodes: PlotNode[];
  links?: PlotLink[];
  groups?: PlotGroup[];
  pan?: { x: number; y: number };
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string) => void;
  onSelectLink?: (linkId: string) => void;
  onMove?: (updates: Array<{ node_id: string; x: number; y: number }>) => void;
  onNodeContextMenu?: (item: PlotNode, event: React.MouseEvent<HTMLButtonElement>) => void;
}

function renderCanvas(options: RenderOptions) {
  const props = {
    nodes: options.nodes,
    links: options.links ?? [],
    groups: options.groups ?? [],
    selectedNodeId: options.selectedNodeId ?? null,
    selectedLinkId: null,
    highlightIds: new Set<string>(),
    zoom: 1,
    pan: options.pan ?? { x: 0, y: 0 },
    onSelectNode: options.onSelectNode ?? vi.fn(),
    onSelectLink: options.onSelectLink ?? vi.fn(),
    onDeleteNode: vi.fn(),
    onMove: options.onMove ?? vi.fn(),
    onZoom: vi.fn(),
    onNodeContextMenu: options.onNodeContextMenu
  };
  const view = render(<PlotCanvas {...props} />);
  const rerender = (next: Partial<typeof props>) => view.rerender(<PlotCanvas {...props} {...next} />);
  return { ...view, rerender };
}

function renderedNodeIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-node-id]')].map(
    (element) => element.dataset.nodeId ?? ''
  );
}

describe('PlotCanvas 视口窗口化（T3.3 / D-5=A）', () => {
  it('≤50 节点整树渲染：节点一个不少、顺序与输入一致', () => {
    const nodes = makeNodes(50);
    const { container } = renderCanvas({ nodes, links: nodes.slice(0, 49).map((_, index) => link(index)) });

    expect(renderedNodeIds(container)).toEqual(nodes.map((item) => item.id));
    // 未启用窗口化：连线也全量渲染
    expect(container.querySelectorAll('[data-plot-edge]')).toHaveLength(49);
  });

  it('500 节点只渲染可视区 ± 缓冲，DOM 数量有可测上界', () => {
    const nodes = makeNodes(500);
    const links = Array.from({ length: 499 }, (_, index) => link(index));
    const { container } = renderCanvas({ nodes, links });

    const ids = renderedNodeIds(container);
    // 1280×800 兜底视口 + 240 缓冲：命中 6 列 × 9 行的一小块，实测 54 个节点
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(80);
    expect(ids.length).toBeLessThan(nodes.length);
    expect(ids).toContain('n-000');
    expect(ids).not.toContain('n-499');

    const edgeCount = container.querySelectorAll('[data-plot-edge]').length;
    expect(edgeCount).toBeGreaterThan(0);
    expect(edgeCount).toBeLessThanOrEqual(120);
  });

  it('平移后按新视口重算窗口：远端节点出现、近端节点移出', () => {
    const nodes = makeNodes(500);
    const view = renderCanvas({ nodes });
    expect(renderedNodeIds(view.container)).not.toContain('n-499');

    view.rerender({ pan: { x: -6000, y: -2000 } });

    const ids = renderedNodeIds(view.container);
    expect(ids).toContain('n-499');
    expect(ids).not.toContain('n-000');
    expect(ids.length).toBeLessThanOrEqual(80);
  });

  it('分组框整体在视口外时不渲染，视口内的分组仍保留几何', () => {
    const nodes = makeNodes(500).map((item, index) =>
      index < 25 ? { ...item, group_id: 'group-a' } : index >= 475 ? { ...item, group_id: 'group-b' } : item
    );
    const groups: PlotGroup[] = [
      { id: 'group-a', tree_id: treeId, name: '第一幕', kind: 'group', order_index: 0, created_at: now, updated_at: now },
      { id: 'group-b', tree_id: treeId, name: '末幕', kind: 'group', order_index: 1, created_at: now, updated_at: now }
    ];
    const { container } = renderCanvas({ nodes, groups });

    const rendered = [...container.querySelectorAll<HTMLElement>('[data-group-id]')].map(
      (element) => element.dataset.groupId
    );
    expect(rendered).toEqual(['group-a']);
  });

  it('窗口化后选中态、拖拽、右键菜单与连线选择仍然可用', () => {
    const nodes = makeNodes(200);
    const onSelectNode = vi.fn();
    const onNodeContextMenu = vi.fn();
    const onMove = vi.fn();
    const onSelectLink = vi.fn();
    const { container } = renderCanvas({
      nodes,
      links: [link(0)],
      selectedNodeId: 'n-000',
      onSelectNode,
      onSelectLink,
      onNodeContextMenu,
      onMove
    });

    const button = container.querySelector<HTMLButtonElement>('[data-node-id="n-000"]')!;
    expect(button).toHaveClass('is-selected');
    expect(button).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(button);
    expect(onSelectNode).toHaveBeenCalledWith('n-000');

    fireEvent.contextMenu(button, { clientX: 120, clientY: 80 });
    expect(onNodeContextMenu).toHaveBeenCalledWith(expect.objectContaining({ id: 'n-000' }), expect.anything());

    const pointer = (type: string, x: number, y: number): MouseEvent => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      return event;
    };
    act(() => {
      button.dispatchEvent(pointer('pointerdown', 10, 10));
      button.dispatchEvent(pointer('pointermove', 10, 90));
      button.dispatchEvent(pointer('pointerup', 10, 90));
    });
    expect(onMove).toHaveBeenCalledWith([{ node_id: 'n-000', x: 0, y: 80 }]);

    // 两端都可见的连线仍在 DOM 中并可点击选中
    const edge = container.querySelector<SVGPathElement>('[data-plot-edge="linear"]')!;
    expect(edge).not.toBeNull();
    fireEvent.click(edge);
    expect(onSelectLink).toHaveBeenCalledWith('link-000');
  });
});
