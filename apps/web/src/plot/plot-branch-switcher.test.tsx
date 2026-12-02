import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotBranch, PlotNode } from '@storyforge/contracts';
import { PlotBranchSwitcher, orderPlotBranches } from './plot-branch-switcher';

const now = new Date().toISOString();
const treeId = '22222222-2222-4222-8222-222222222222';

function branch(overrides: Partial<PlotBranch> & Pick<PlotBranch, 'id' | 'name'>): PlotBranch {
  return {
    tree_id: treeId,
    parent_branch_id: null,
    parent_node_id: 'a',
    sort_order: 0,
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

function node(id: string, title: string): PlotNode {
  return {
    id,
    tree_id: treeId,
    parent_id: null,
    sibling_order: 0,
    title,
    summary: null,
    content: '',
    attributes: {},
    position: { x: 0, y: 0 },
    group_id: null,
    origin: 'manual',
    created_at: now,
    updated_at: now
  };
}

function renderSwitcher(overrides: Partial<Parameters<typeof PlotBranchSwitcher>[0]> = {}) {
  const props = {
    branches: [] as PlotBranch[],
    scope: 'main' as const,
    mountNode: null,
    selectedNode: null,
    busy: false,
    onSwitch: vi.fn(),
    onCreate: vi.fn(async () => true),
    onRename: vi.fn(async () => true),
    onMove: vi.fn(async () => true),
    ...overrides
  };
  const view = render(<PlotBranchSwitcher {...props} />);
  return { ...props, ...view };
}

describe('PlotBranchSwitcher', () => {
  it('无分支且无选中节点时不渲染', () => {
    const view = renderSwitcher();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('无分支时下拉隐藏，选中节点后仍可新建分支', async () => {
    const { onCreate } = renderSwitcher({ selectedNode: node('a', '开端') });
    expect(screen.queryByLabelText('分支')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '新建分支' }));
    await userEvent.type(screen.getByLabelText('分支名称'), '支线A');
    await userEvent.click(screen.getByRole('button', { name: '确定' }));

    expect(onCreate).toHaveBeenCalledWith({ parent_node_id: 'a', name: '支线A', as_child: false });
  });

  it('按 sort_order 展示一级分支并缩进子分支，切换即回调作用域', async () => {
    const parent = branch({ id: 'b1', name: '支线A', sort_order: 0 });
    const child = branch({ id: 'b2', name: '子分支B', sort_order: 0, parent_branch_id: 'b1' });
    const { onSwitch } = renderSwitcher({ branches: [child, parent] });

    expect(orderPlotBranches([child, parent]).map((item) => item.branch.id)).toEqual(['b1', 'b2']);

    const select = screen.getByLabelText('分支');
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    expect(options.map((option) => option.value)).toEqual(['main', 'b1', 'b2']);
    expect(options[2]!.textContent).toBe('　子分支B');

    await userEvent.selectOptions(select, 'b1');
    expect(onSwitch).toHaveBeenCalledWith('b1');
  });

  it('分支视图展示只读挂载点，并提供重命名与排序', async () => {
    const first = branch({ id: 'b1', name: '支线A', sort_order: 0 });
    const second = branch({ id: 'b2', name: '支线B', sort_order: 1 });
    const { onRename, onMove } = renderSwitcher({
      branches: [first, second],
      scope: 'b2',
      mountNode: { id: 'a', title: '开端' }
    });

    expect(screen.getByText('挂载点：开端（只读）')).toBeVisible();

    const moveUp = screen.getByRole('button', { name: '上移' });
    expect(moveUp).toBeEnabled();
    await userEvent.click(moveUp);
    expect(onMove).toHaveBeenCalledWith('b2', -1);
    expect(screen.getByRole('button', { name: '下移' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '重命名' }));
    const input = screen.getByLabelText('分支名称');
    expect(input).toHaveValue('支线B');
    await userEvent.clear(input);
    await userEvent.type(input, '支线B2');
    await userEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(onRename).toHaveBeenCalledWith('b2', '支线B2');
  });

  it('一级分支作用域下可勾选「作为子分支」并随提交传入', async () => {
    const parent = branch({ id: 'b1', name: '支线A' });
    const { onCreate } = renderSwitcher({
      branches: [parent],
      scope: 'b1',
      selectedNode: node('n2', '分支节点')
    });

    await userEvent.click(screen.getByRole('button', { name: '新建分支' }));
    const childToggle = screen.getByRole('checkbox', { name: '作为子分支' });
    await userEvent.click(childToggle);
    await userEvent.type(screen.getByLabelText('分支名称'), '子分支C');
    await userEvent.click(screen.getByRole('button', { name: '确定' }));

    expect(onCreate).toHaveBeenCalledWith({ parent_node_id: 'n2', name: '子分支C', as_child: true });
  });
});
