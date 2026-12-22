import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Character, CharacterBoardResponse, CharacterView } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import { CharacterWorkspace } from './character-workspace';

// 批次 2 T2.2 / T2.4 / T2.5：视图切换、新建（auto_add_active）、重命名、删除、成员操作。
// 硬约束：mock client，不连真实后端。
vi.mock('./character-client');

const workId = '11111111-1111-4111-8111-111111111111';
const viewAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const viewBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const viewCId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const c1 = '00000000-0000-4000-8000-000000000001';
const c2 = '00000000-0000-4000-8000-000000000002';
const c3 = '00000000-0000-4000-8000-000000000003';
const c4 = '00000000-0000-4000-8000-000000000004';

const TIMESTAMP = '2026-01-01T00:00:00Z';

function libraryCharacter(id: string, name: string, faction: string): Character {
  return {
    id,
    work_id: workId,
    name,
    aliases: [],
    identity: null,
    age: null,
    gender: null,
    personality: '',
    experience: '',
    country_region: '中原',
    faith: '道家',
    faction,
    race: '汉人',
    occupation: '侠客',
    age_band: '青年',
    attributes: [],
    avatar_asset_id: null,
    status: 'active',
    merged_into_id: null,
    archived_at: null,
    origin: 'manual',
    version: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP
  };
}

function boardCharacter(character: Character): CharacterBoardResponse['characters'][number] {
  return {
    id: character.id,
    name: character.name,
    status: character.status,
    avatar_asset_id: character.avatar_asset_id,
    six_dim: {
      country_region: character.country_region,
      faith: character.faith,
      faction: character.faction,
      race: character.race,
      occupation: character.occupation,
      age_band: character.age_band
    }
  };
}

function makeView(overrides: Partial<CharacterView> = {}): CharacterView {
  return {
    id: viewAId,
    work_id: workId,
    name: '默认视图',
    is_default: true,
    filters: {},
    version: 1,
    sort_order: 0,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    ...overrides
  };
}

interface Harness {
  client: CharacterClient;
  getBoard: ReturnType<typeof vi.fn>;
  createView: ReturnType<typeof vi.fn>;
  updateView: ReturnType<typeof vi.fn>;
  deleteView: ReturnType<typeof vi.fn>;
  addViewMembers: ReturnType<typeof vi.fn>;
  removeViewMember: ReturnType<typeof vi.fn>;
  listViews: ReturnType<typeof vi.fn>;
}

function makeClient(updateViewOverride?: ReturnType<typeof vi.fn>): Harness {
  const library = [
    libraryCharacter(c1, '林墨', '正派'),
    libraryCharacter(c2, '沈星河', '邪派'),
    libraryCharacter(c3, '云中鹤', '邪派'),
    libraryCharacter(c4, '独行客', '邪派')
  ];
  const byId = new Map(library.map((character) => [character.id, character]));
  const views: CharacterView[] = [
    makeView({ id: viewAId, name: '默认视图', is_default: true }),
    makeView({ id: viewBId, name: '番外篇', is_default: false, filters: { faction: '邪派' }, version: 2 })
  ];
  const members = new Map<string, string[]>([
    [viewAId, [c1, c2]],
    [viewBId, [c3]]
  ]);

  const listViews = vi.fn(async () => views.map((view) => ({ ...view })));
  const getBoard = vi.fn(async (_workId: string, viewId: string): Promise<CharacterBoardResponse> => {
    const view = views.find((item) => item.id === viewId) ?? views[0]!;
    return {
      view: { id: view.id, name: view.name, filters: view.filters, version: view.version, is_default: view.is_default },
      characters: (members.get(view.id) ?? []).map((id) => boardCharacter(byId.get(id)!)),
      relations: [],
      relation_types: [],
      layout: []
    };
  });
  const createView = vi.fn(async (_workId: string, input: {
    name: string;
    filters?: CharacterView['filters'];
    auto_add_active?: boolean;
    members?: string[];
  }) => {
    const created = makeView({ id: viewCId, name: input.name, is_default: false, filters: input.filters ?? {}, version: 1 });
    views.push(created);
    members.set(
      created.id,
      input.auto_add_active === false ? (input.members ?? []) : library.map((character) => character.id)
    );
    return created;
  });
  const updateView = updateViewOverride ?? vi.fn(async (_workId: string, viewId: string, patch: {
    name?: string;
    filters?: CharacterView['filters'];
  }) => {
    const index = views.findIndex((view) => view.id === viewId);
    const next = {
      ...views[index]!,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.filters !== undefined ? { filters: patch.filters } : {}),
      version: views[index]!.version + 1
    };
    views[index] = next;
    return next;
  });
  const deleteView = vi.fn(async (_workId: string, viewId: string) => {
    const index = views.findIndex((view) => view.id === viewId);
    views.splice(index, 1);
    members.delete(viewId);
    return { deleted: true as const };
  });
  const addViewMembers = vi.fn(async (_workId: string, viewId: string, characterIds: string[]) => {
    members.set(viewId, [...new Set([...(members.get(viewId) ?? []), ...characterIds])]);
    return { added: characterIds.length };
  });
  const removeViewMember = vi.fn(async (_workId: string, viewId: string, characterId: string) => {
    members.set(viewId, (members.get(viewId) ?? []).filter((id) => id !== characterId));
    return { removed: 1 };
  });

  const client = {
    listViews,
    getBoard,
    createView,
    updateView,
    deleteView,
    addViewMembers,
    removeViewMember,
    listCharacters: vi.fn(async () => ({ items: library, next_cursor: null })),
    updateLayout: vi.fn(async () => ({ updated: 0 }))
  } as unknown as CharacterClient;

  return {
    client,
    getBoard,
    createView,
    updateView: updateView as ReturnType<typeof vi.fn>,
    deleteView,
    addViewMembers,
    removeViewMember,
    listViews
  };
}

const emptyTagLoader = async (): Promise<{ byCharacter: Record<string, string[]>; tags: string[] }> => ({
  byCharacter: {},
  tags: []
});

async function renderWorkspace(client: CharacterClient) {
  const view = render(
    <CharacterWorkspace workId={workId} client={client} enabled tagLoader={emptyTagLoader} realtimeIntervalMs={0} />
  );
  await screen.findByRole('toolbar', { name: '角色版图工具栏' });
  await waitFor(() => expect(screen.getByRole('button', { name: '视图管理' })).toBeEnabled());
  return view;
}

function currentViewLabel(container: HTMLElement): string {
  return container.querySelector('[data-view-id]')?.textContent ?? '';
}

async function openPanel(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: '视图管理' }));
  return screen.getByRole('dialog', { name: '视图管理' });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('角色视图管理（T2.2 / T2.5）', () => {
  it('工具栏显示当前视图与成员数，默认视图在选项上带「默认」标识', async () => {
    const { client } = makeClient();
    const { container } = await renderWorkspace(client);

    await waitFor(() => expect(currentViewLabel(container)).toContain('默认视图 · 2 个成员'));
    const select = screen.getByLabelText('视图') as HTMLSelectElement;
    expect(select.value).toBe(viewAId);
    const options = [...select.options].map((option) => option.textContent);
    expect(options).toEqual(['默认视图（默认）', '番外篇']);
  });

  it('切换视图后画布成员、当前视图标识跟随所选视图', async () => {
    const { client, getBoard } = makeClient();
    const { container } = await renderWorkspace(client);
    await screen.findByRole('button', { name: /林墨/ });

    await userEvent.selectOptions(screen.getByLabelText('视图'), viewBId);

    await waitFor(() => expect(getBoard).toHaveBeenCalledWith(workId, viewBId));
    await waitFor(() => expect(currentViewLabel(container)).toContain('番外篇 · 1 个成员'));
    expect(await screen.findByRole('button', { name: /云中鹤/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /林墨/ })).toBeNull();
  });

  it('新建视图默认自动加入全部 active 角色（auto_add_active=true）', async () => {
    const { client, createView, getBoard } = makeClient();
    const { container } = await renderWorkspace(client);
    const dialog = await openPanel();

    await userEvent.type(within(dialog).getByLabelText('视图名称'), '支线');
    expect(within(dialog).getByRole('checkbox', { name: /自动加入全部 active 角色/ })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: '新建视图' }));

    await waitFor(() => expect(createView).toHaveBeenCalledWith(workId, expect.objectContaining({
      name: '支线',
      auto_add_active: true
    })));
    await waitFor(() => expect(getBoard).toHaveBeenCalledWith(workId, viewCId));
    await waitFor(() => expect(currentViewLabel(container)).toContain('支线 · 4 个成员'));
  });

  it('取消勾选 auto_add_active 后新建视图不带入全部角色', async () => {
    const { client, createView } = makeClient();
    await renderWorkspace(client);
    const dialog = await openPanel();

    await userEvent.type(within(dialog).getByLabelText('视图名称'), '空视图');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /自动加入全部 active 角色/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: '新建视图' }));

    await waitFor(() => expect(createView).toHaveBeenCalledWith(workId, expect.objectContaining({
      name: '空视图',
      auto_add_active: false
    })));
  });

  it('按当前筛选新建视图：成员取当前可见角色，关闭全量自动加入', async () => {
    const { client, createView } = makeClient();
    await renderWorkspace(client);
    await screen.findByRole('button', { name: /林墨/ });

    await userEvent.type(screen.getByLabelText('搜索'), '林');
    await waitFor(() => expect(screen.getByText('1 个结果')).toBeVisible());

    const dialog = await openPanel();
    await userEvent.type(within(dialog).getByLabelText('视图名称'), '林姓');
    await userEvent.click(within(dialog).getByRole('button', { name: /按当前筛选新建视图（1）/ }));

    await waitFor(() => expect(createView).toHaveBeenCalledWith(workId, expect.objectContaining({
      name: '林姓',
      filters: { keyword: '林' },
      auto_add_active: false,
      members: [c1]
    })));
  });

  it('重命名当前视图按视图版本提交', async () => {
    const { client, updateView } = makeClient();
    const { container } = await renderWorkspace(client);
    const dialog = await openPanel();

    const rename = within(dialog).getByLabelText('重命名');
    await userEvent.clear(rename);
    await userEvent.type(rename, '第一卷');
    await userEvent.click(within(dialog).getByRole('button', { name: '保存名称' }));

    await waitFor(() => expect(updateView).toHaveBeenCalledWith(workId, viewAId, {
      name: '第一卷',
      expected_version: 1
    }));
    await waitFor(() => expect(currentViewLabel(container)).toContain('第一卷'));
  });

  it('默认视图不可删除；普通视图删除后回到默认视图', async () => {
    const { client, deleteView, getBoard } = makeClient();
    const { container } = await renderWorkspace(client);

    const dialog = await openPanel();
    const deleteButton = within(dialog).getByRole('button', { name: '删除视图' });
    expect(deleteButton).toBeDisabled();
    expect(within(dialog).getByText('默认视图不可删除')).toBeVisible();
    expect(deleteView).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));

    await userEvent.selectOptions(screen.getByLabelText('视图'), viewBId);
    await waitFor(() => expect(currentViewLabel(container)).toContain('番外篇'));

    const nextDialog = await openPanel();
    await userEvent.click(within(nextDialog).getByRole('button', { name: '删除视图' }));

    await waitFor(() => expect(deleteView).toHaveBeenCalledWith(workId, viewBId));
    await waitFor(() => expect(currentViewLabel(container)).toContain('默认视图'));
    expect(getBoard).toHaveBeenLastCalledWith(workId, viewAId);
  });

  it('视图管理 409 冲突：提示可读错误并刷新视图列表', async () => {
    const updateView = vi.fn().mockRejectedValue(
      new ApiError(409, 'CONFLICT', '版本冲突：预期 1，实际 3', { code: 'VIEW_VERSION_CONFLICT' }, 'req-1')
    );
    const { client, listViews } = makeClient(updateView);
    await renderWorkspace(client);
    const dialog = await openPanel();
    expect(listViews).toHaveBeenCalledTimes(1);

    const rename = within(dialog).getByLabelText('重命名');
    await userEvent.clear(rename);
    await userEvent.type(rename, '撞车');
    await userEvent.click(within(dialog).getByRole('button', { name: '保存名称' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('重试');
    // 冲突后刷新视图列表（两次：初始加载 + 冲突刷新）
    await waitFor(() => expect(listViews).toHaveBeenCalledTimes(2));
  });
});

describe('视图成员操作（T2.4 / T2.5）', () => {
  it('成员列表来自当前视图，可移出成员并增量刷新画布', async () => {
    const { client, removeViewMember, getBoard } = makeClient();
    const { container } = await renderWorkspace(client);
    const dialog = await openPanel();

    expect(within(dialog).getByText('成员（2）')).toBeVisible();
    expect(within(dialog).getByText('林墨')).toBeVisible();
    const callsBefore = getBoard.mock.calls.length;

    await userEvent.click(within(dialog).getByRole('button', { name: '移出成员 林墨' }));

    await waitFor(() => expect(removeViewMember).toHaveBeenCalledWith(workId, viewAId, c1));
    // 成员变化后按当前视图增量补齐（不重拉视图列表）
    await waitFor(() => expect(getBoard.mock.calls.length).toBeGreaterThan(callsBefore));
    await waitFor(() => expect(container.querySelectorAll('[data-character-id]')).toHaveLength(1));
  });

  it('把当前筛选结果加入当前视图：只加入符合筛选且不在视图内的角色', async () => {
    const { client, addViewMembers } = makeClient();
    await renderWorkspace(client);
    await screen.findByRole('button', { name: /林墨/ });

    const factionSelect = document.querySelector<HTMLSelectElement>('[data-character-dim="faction"]')!;
    await userEvent.selectOptions(factionSelect, '邪派');

    const dialog = await openPanel();
    const addAll = within(dialog).getByRole('button', { name: /把当前筛选结果加入当前视图（2）/ });
    await userEvent.click(addAll);

    await waitFor(() => expect(addViewMembers).toHaveBeenCalledWith(workId, viewAId, [c3, c4]));
  });

  it('成员候选来自角色库，可单选加入当前视图', async () => {
    const { client, addViewMembers } = makeClient();
    await renderWorkspace(client);
    const dialog = await openPanel();

    const picker = within(dialog).getByLabelText('添加角色') as HTMLSelectElement;
    await waitFor(() => expect(picker).toBeEnabled());
    await userEvent.selectOptions(picker, c4);
    await userEvent.click(within(dialog).getByRole('button', { name: '加入当前视图' }));

    await waitFor(() => expect(addViewMembers).toHaveBeenCalledWith(workId, viewAId, [c4]));
  });
});
