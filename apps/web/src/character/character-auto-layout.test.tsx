import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CharacterBoardResponse } from '@storyforge/contracts';
import { CharacterToolbar, type CharacterAutoLayoutControls } from './character-toolbar';
import type { CharacterClient } from './character-client';
import type { CharacterFilters } from './character-state';
import { CharacterWorkspace } from './character-workspace';

// M2 · 自动布局入口：工具栏控件（画布视图渲染 / busy 禁用 / 提示）与
// workspace 接线（点击 → d3-force 计算 → 既有 updateLayout 保存路径）。

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';

function uid(seed: number): string {
  const hex = seed.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

const emptyFilters = {
  country_region: 'all',
  faith: 'all',
  faction: 'all',
  race: 'all',
  occupation: 'all',
  age_band: 'all'
} as const;

const dimensionOptions = {
  country_region: [],
  faith: [],
  faction: [],
  race: [],
  occupation: [],
  age_band: []
};

const emptyFiltersState = emptyFilters as unknown as CharacterFilters;

function makeToolbarProps(autoLayout: CharacterAutoLayoutControls, view: 'canvas' | 'list' = 'canvas') {
  return {
    view,
    onView: vi.fn(),
    viewControls: {
      views: [
        {
          id: viewId,
          work_id: workId,
          name: '默认视图',
          is_default: true,
          filters: {},
          version: 1,
          sort_order: 0,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z'
        }
      ],
      viewId,
      memberCount: 0,
      busy: false,
      onSwitch: vi.fn(),
      onOpenManager: vi.fn()
    },
    workId,
    client: {} as CharacterClient,
    zoom: 1,
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onFit: vi.fn(),
    onReset: vi.fn(),
    autoLayout,
    keyword: '',
    onKeyword: vi.fn(),
    filters: emptyFiltersState,
    dimensionOptions,
    onDimensionChange: vi.fn(),
    tagOptions: [],
    onTagAdd: vi.fn(),
    onTagRemove: vi.fn(),
    onTagModeChange: vi.fn(),
    onProtectNeighborsChange: vi.fn(),
    onClearTags: vi.fn(),
    resultCount: 0,
    busy: false,
    onOpenMapAi: vi.fn()
  };
}

describe('CharacterToolbar 自动布局控件', () => {
  it('画布视图渲染入口，点击触发 onRun 恰一次；提示进 role=status', async () => {
    const onRun = vi.fn();
    const user = userEvent.setup();
    render(<CharacterToolbar {...makeToolbarProps({ busy: false, notice: '已为 3 个可见角色自动布局并保存（12 ms）', onRun })} />);

    const button = screen.getByRole('button', { name: '自动布局' });
    await user.click(button);
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole('group', { name: '自动布局' })).getByRole('status')).toHaveTextContent(
      '已为 3 个可见角色自动布局并保存（12 ms）'
    );
  });

  it('列表视图不渲染入口；busy 时按钮禁用', async () => {
    const onRun = vi.fn();
    const user = userEvent.setup();
    const list = render(<CharacterToolbar {...makeToolbarProps({ busy: false, notice: '', onRun }, 'list')} />);
    expect(list.queryByRole('button', { name: '自动布局' })).toBeNull();

    const busyProps = makeToolbarProps({ busy: true, notice: '', onRun });
    busyProps.busy = false;
    render(<CharacterToolbar {...busyProps} />);
    const button = screen.getByRole('button', { name: '自动布局' });
    expect(button).toBeDisabled();
    await user.click(button);
    expect(onRun).not.toHaveBeenCalled();
  });
});

type BoardCharacter = CharacterBoardResponse['characters'][number];
type BoardRelation = CharacterBoardResponse['relations'][number];

function makeCharacter(seed: number): BoardCharacter {
  return {
    id: uid(seed),
    name: `角色${seed}`,
    status: 'active',
    avatar_asset_id: null,
    six_dim: {
      country_region: '中原',
      faith: '道家',
      faction: '正派',
      race: '汉人',
      occupation: '侠客',
      age_band: '青年'
    }
  } as BoardCharacter;
}

function makeRelation(seed: number, sourceId: string, targetId: string): BoardRelation {
  return {
    id: uid(1000 + seed),
    source_id: sourceId,
    target_id: targetId,
    type_id: uid(2000 + seed),
    directed: true,
    label: `关系${seed}`,
    reverse_label: null,
    color: '#3b82f6',
    line_style: 'solid',
    tag: `标签${seed}`
  } as BoardRelation;
}

function makeBoard(
  characters: BoardCharacter[],
  relations: BoardRelation[] = []
): CharacterBoardResponse {
  return {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters,
    relations,
    relation_types: [],
    layout: []
  };
}

function makeClient(
  board: CharacterBoardResponse,
  updateLayout: CharacterClient['updateLayout']
): CharacterClient {
  return {
    listViews: vi.fn(async () => [
      { id: viewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
    ]),
    getBoard: vi.fn(async () => board),
    updateView: vi.fn(async (_workId: string, targetViewId: string) => ({
      id: targetViewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 2, sort_order: 0,
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
    })),
    updateLayout
  } as unknown as CharacterClient;
}

describe('CharacterWorkspace 自动布局接线', () => {
  it('点击自动布局：两个角色一条关系 → updateLayout 收到 2 个有限坐标，提示已保存', async () => {
    const user = userEvent.setup();
    const c1 = makeCharacter(1);
    const c2 = makeCharacter(2);
    const updateLayout = vi.fn(
      async (_workId: string, _viewId: string, _positions: Array<{ character_id: string; x: number; y: number }>) => ({
        updated: 2
      })
    );
    const client = makeClient(makeBoard([c1, c2], [makeRelation(1, c1.id, c2.id)]), updateLayout);
    render(<CharacterWorkspace workId={workId} client={client} enabled />);

    await screen.findByRole('button', { name: '自动布局' });
    await user.click(screen.getByRole('button', { name: '自动布局' }));

    await waitFor(() => expect(updateLayout).toHaveBeenCalledTimes(1));
    const [calledWorkId, calledViewId, positions] = updateLayout.mock.calls[0]!;
    expect(calledWorkId).toBe(workId);
    expect(calledViewId).toBe(viewId);
    expect(positions).toHaveLength(2);
    const ids = new Set(positions.map((position: { character_id: string }) => position.character_id));
    expect([...ids].sort()).toEqual([c1.id, c2.id].sort());
    for (const position of positions) {
      expect(Number.isFinite(position.x)).toBe(true);
      expect(Number.isFinite(position.y)).toBe(true);
    }
    await waitFor(() =>
      expect(within(screen.getByRole('group', { name: '自动布局' })).getByRole('status')).toHaveTextContent(
        '已为 2 个可见角色自动布局并保存'
      )
    );
  });

  it('无可见角色：只提示、不发起保存请求', async () => {
    const user = userEvent.setup();
    const updateLayout = vi.fn(async () => ({ updated: 0 }));
    const client = makeClient(makeBoard([]), updateLayout);
    render(<CharacterWorkspace workId={workId} client={client} enabled />);

    await screen.findByRole('button', { name: '自动布局' });
    await user.click(screen.getByRole('button', { name: '自动布局' }));

    await waitFor(() =>
      expect(within(screen.getByRole('group', { name: '自动布局' })).getByRole('status')).toHaveTextContent(
        '当前没有可见角色，无需布局'
      )
    );
    expect(updateLayout).not.toHaveBeenCalled();
  });

  it('保存失败：提示重试（错误信息由 store 负责展示），不再误报已保存', async () => {
    const user = userEvent.setup();
    const c1 = makeCharacter(1);
    const updateLayout = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = makeClient(makeBoard([c1]), updateLayout);
    render(<CharacterWorkspace workId={workId} client={client} enabled />);

    await screen.findByRole('button', { name: '自动布局' });
    await user.click(screen.getByRole('button', { name: '自动布局' }));

    const group = screen.getByRole('group', { name: '自动布局' });
    await waitFor(() =>
      expect(within(group).getByRole('status')).toHaveTextContent('自动布局已生成，但保存失败，请重试')
    );
    expect(within(group).getByRole('status')).not.toHaveTextContent('已为');
  });
});
