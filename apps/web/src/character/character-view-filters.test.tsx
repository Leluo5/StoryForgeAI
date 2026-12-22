import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse, CharacterView } from '@storyforge/contracts';
import type { JSX } from 'react';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import { CharacterStoreProvider } from './character-workspace';
import { useCharacterStore } from './character-state';

// 批次 2 T2.3 / T2.5：视图筛选自动保存（600 ms 防抖）、切换前 flush、409 重试、过期响应丢弃。
// 硬约束：mock client，不连真实后端。
vi.mock('./character-client');

const workId = '11111111-1111-4111-8111-111111111111';
const viewAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const viewBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const characterId = '00000000-0000-4000-8000-00000000c001';

function makeView(overrides: Partial<CharacterView> = {}): CharacterView {
  return {
    id: viewAId,
    work_id: workId,
    name: '默认视图',
    is_default: true,
    filters: {},
    version: 1,
    sort_order: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

function makeBoard(view: CharacterView): CharacterBoardResponse {
  return {
    view: { id: view.id, name: view.name, filters: view.filters, version: view.version, is_default: view.is_default },
    characters: [
      {
        id: characterId,
        name: '林墨',
        status: 'active',
        avatar_asset_id: null,
        six_dim: { country_region: '中原', faith: '道家', faction: '正派', race: '汉人', occupation: '侠客', age_band: '青年' }
      }
    ],
    relations: [],
    relation_types: [],
    layout: []
  };
}

interface Harness {
  client: CharacterClient;
  updateView: ReturnType<typeof vi.fn>;
  getBoard: ReturnType<typeof vi.fn>;
  listViews: ReturnType<typeof vi.fn>;
}

function makeClient(options: {
  initial?: CharacterView;
  updateView?: ReturnType<typeof vi.fn>;
  listViews?: ReturnType<typeof vi.fn>;
} = {}): Harness {
  const initial = options.initial ?? makeView();
  const listViews = options.listViews ?? vi.fn(async () => [initial, makeView({ id: viewBId, name: '番外篇', is_default: false })]);
  const updateView = options.updateView ?? vi.fn(async (_workId: string, _viewId: string, patch: { filters?: unknown; version?: number }) =>
    makeView({ filters: (patch.filters ?? {}) as CharacterView['filters'], version: initial.version + 1 }));
  const getBoard = vi.fn(async (_workId: string, targetViewId: string) =>
    makeBoard(targetViewId === viewBId
      ? makeView({ id: viewBId, name: '番外篇', is_default: false, filters: { faction: '邪派' } })
      : initial));
  const client = {
    listViews,
    getBoard,
    updateView,
    updateLayout: vi.fn(async () => ({ updated: 0 }))
  } as unknown as CharacterClient;
  return { client, updateView, getBoard, listViews };
}

function Probe(): JSX.Element {
  const store = useCharacterStore();
  return (
    <div>
      <button type="button" onClick={() => store.setFilters({ ...store.filters, keyword: '甲' })}>kw-甲</button>
      <button type="button" onClick={() => store.setFilters({ ...store.filters, keyword: '乙' })}>kw-乙</button>
      <button type="button" onClick={() => store.setFilters({ ...store.filters, faction: '正派' })}>faction-正派</button>
      <button type="button" onClick={() => store.setFilters({ ...store.filters, tags: ['主角'] })}>tag-主角</button>
      <button type="button" onClick={() => void store.switchView(viewBId)}>switch-b</button>
      <span data-testid="filters">{JSON.stringify(store.board?.view.filters ?? null)}</span>
      <span data-testid="version">{store.board?.view.version ?? ''}</span>
      <span data-testid="keyword">{store.filters.keyword ?? ''}</span>
      <span data-testid="error">{store.error}</span>
    </div>
  );
}

function renderProvider(client: CharacterClient) {
  return render(
    <CharacterStoreProvider workId={workId} client={client} realtimeIntervalMs={0}>
      <Probe />
    </CharacterStoreProvider>
  );
}

async function ready(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('version').textContent).toBe('1'));
}

describe('视图筛选自动保存（T2.3 / T2.5）', () => {
  it('筛选变化 600 ms 防抖后保存到 view.filters，带视图版本', async () => {
    const { client, updateView } = makeClient();
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));
    expect(updateView).not.toHaveBeenCalled();

    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(1));
    expect(updateView).toHaveBeenCalledWith(workId, viewAId, {
      filters: { keyword: '甲' },
      expected_version: 1
    });
    // 保存成功后视图筛选与版本回落本地 board（下次切换视图按新版本判断冲突）
    await waitFor(() => expect(screen.getByTestId('filters').textContent).toBe('{"keyword":"甲"}'));
    expect(screen.getByTestId('version').textContent).toBe('2');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('连续输入只发一次请求（防抖窗口内合并）', async () => {
    const { client, updateView } = makeClient();
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));
    await userEvent.click(screen.getByRole('button', { name: 'kw-乙' }));

    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(1));
    expect(updateView).toHaveBeenCalledWith(workId, viewAId, {
      filters: { keyword: '乙' },
      expected_version: 1
    });
  });

  it('标签过滤只影响当前渲染，不写入 view.filters', async () => {
    const { client, updateView } = makeClient();
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'tag-主角' }));
    // 空等一个防抖窗口以上，确认没有发请求
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 900); }); });

    expect(updateView).not.toHaveBeenCalled();
    expect(screen.getByTestId('filters').textContent).toBe('{}');
  });

  it('与已保存筛选一致时不保存（避免无意义请求）', async () => {
    const { client, updateView } = makeClient({ initial: makeView({ filters: { faction: '正派' } }) });
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'faction-正派' }));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 900); }); });

    expect(updateView).not.toHaveBeenCalled();
  });

  it('切换视图前强制 flush：待保存筛选落在旧视图，再拉新视图', async () => {
    const { client, updateView, getBoard } = makeClient();
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));
    await userEvent.click(screen.getByRole('button', { name: 'switch-b' }));

    await waitFor(() => expect(getBoard).toHaveBeenCalledWith(workId, viewBId));
    expect(updateView).toHaveBeenCalledTimes(1);
    expect(updateView).toHaveBeenCalledWith(workId, viewAId, {
      filters: { keyword: '甲' },
      expected_version: 1
    });
    const saveOrder = updateView.mock.invocationCallOrder[0]!;
    const loadOrder = getBoard.mock.invocationCallOrder[getBoard.mock.calls.length - 1]!;
    expect(saveOrder).toBeLessThan(loadOrder);
    // 新视图的筛选按 board.view.filters 回填
    await waitFor(() => expect(screen.getByTestId('filters').textContent).toBe('{"faction":"邪派"}'));
  });

  it('409 冲突：刷新版本后重试一次成功', async () => {
    const updateView = vi.fn()
      .mockRejectedValueOnce(new ApiError(409, 'CONFLICT', '版本冲突', { code: 'VIEW_VERSION_CONFLICT' }, 'req-1'))
      .mockResolvedValueOnce(makeView({ filters: { keyword: '甲' }, version: 6 }));
    const listViews = vi.fn(async () => [makeView({ version: 5 }), makeView({ id: viewBId, name: '番外篇', is_default: false })]);
    const { client } = makeClient({ updateView, listViews });
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));

    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(2));
    // 首次用本地版本 1，重试前刷新到服务端版本 5
    expect(updateView.mock.calls[0]![2]).toMatchObject({ expected_version: 1 });
    expect(updateView.mock.calls[1]![2]).toMatchObject({ expected_version: 5, filters: { keyword: '甲' } });
    expect(listViews).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByTestId('version').textContent).toBe('6'));
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('409 重试仍失败时只重试一次并提示', async () => {
    const updateView = vi.fn().mockRejectedValue(
      new ApiError(409, 'CONFLICT', '版本冲突', { code: 'VIEW_VERSION_CONFLICT' }, 'req-1')
    );
    const { client } = makeClient({ updateView });
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));

    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('error').textContent).not.toBe(''));
    expect(screen.getByTestId('error').textContent).toContain('重试');
    expect(updateView).toHaveBeenCalledTimes(2);
  });

  it('过期响应丢弃：后发请求生效后被先发响应覆盖的旧值不落地', async () => {
    let resolveFirst: (view: CharacterView) => void = () => {};
    const first = new Promise<CharacterView>((resolve) => { resolveFirst = resolve; });
    const updateView = vi.fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce(makeView({ filters: { keyword: '乙' }, version: 2 }));
    const { client } = makeClient({ updateView });
    renderProvider(client);
    await ready();

    await userEvent.click(screen.getByRole('button', { name: 'kw-甲' }));
    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: 'kw-乙' }));
    await waitFor(() => expect(updateView).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('filters').textContent).toBe('{"keyword":"乙"}'));
    expect(screen.getByTestId('version').textContent).toBe('2');

    // 先发请求（旧筛选、更高版本号）晚到：序号已过期，必须整体丢弃
    await act(async () => {
      resolveFirst(makeView({ filters: { keyword: '甲' }, version: 3 }));
      await first;
    });
    await waitFor(() => expect(screen.getByTestId('filters').textContent).toBe('{"keyword":"乙"}'));
    expect(screen.getByTestId('version').textContent).toBe('2');
  });

  it('回填：board.view.filters 还原关键词与六维筛选', async () => {
    const { client } = makeClient({ initial: makeView({ filters: { keyword: '林', faction: '正派' }, version: 4 }) });
    renderProvider(client);

    await waitFor(() => expect(screen.getByTestId('version').textContent).toBe('4'));
    expect(screen.getByTestId('keyword').textContent).toBe('林');
    expect(screen.getByTestId('filters').textContent).toBe('{"keyword":"林","faction":"正派"}');
  });
});
