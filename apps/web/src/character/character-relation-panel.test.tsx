import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Character, CharacterRelation, CharacterRelationType } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { ChapterRelation, CharacterClient } from './character-client';
import { CharacterRelationPanel } from './character-relation-panel';

const workId = '11111111-1111-4111-8111-111111111111';
const selfId = '22222222-2222-4222-8222-222222222222';
const otherId = '33333333-3333-4333-8333-333333333333';
const relationId = '44444444-4444-4444-8444-444444444444';

function uid(seed: number): string {
  return `00000000-0000-4000-8000-${seed.toString(16).padStart(12, '0')}`;
}

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return {
    id: selfId,
    work_id: workId,
    name: '林墨',
    aliases: [],
    identity: null,
    age: 20,
    gender: null,
    personality: '',
    experience: '',
    country_region: null,
    faith: null,
    faction: null,
    race: null,
    occupation: null,
    age_band: null,
    attributes: [],
    avatar_asset_id: null,
    status: 'active',
    merged_into_id: null,
    archived_at: null,
    origin: 'manual',
    version: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

function makeType(overrides: Partial<CharacterRelationType> = {}): CharacterRelationType {
  return {
    id: uid(30),
    work_id: workId,
    code: 'master',
    label: '师徒',
    group_key: 'bond',
    group_label: '羁绊',
    directed: true,
    reverse_label: '弟子',
    is_builtin: false,
    is_disabled: false,
    sort_order: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

function makeRelation(overrides: Partial<CharacterRelation> = {}): CharacterRelation {
  return {
    id: relationId,
    work_id: workId,
    source_id: selfId,
    target_id: otherId,
    type_id: uid(30),
    directed: true,
    label: '师徒',
    reverse_label: '弟子',
    color: '#3b82f6',
    line_style: 'solid',
    tag: '主线',
    origin: 'manual',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

function makeClient(overrides: Partial<Record<keyof CharacterClient, unknown>> = {}): CharacterClient {
  const base = {
    listRelations: vi.fn(async () => [makeRelation()]),
    listRelationTypes: vi.fn(async () => [makeType()]),
    listCharacters: vi.fn(async () => ({
      items: [makeCharacter(), makeCharacter({ id: otherId, name: '沈星河' })],
      next_cursor: null
    })),
    listChapterRelations: vi.fn(async () => [] as ChapterRelation[]),
    createRelation: vi.fn(async () => ({ id: uid(500), created: true })),
    updateRelation: vi.fn(async () => makeRelation()),
    deleteRelation: vi.fn(async () => ({ deleted: true }))
  };
  return { ...base, ...overrides } as unknown as CharacterClient;
}

function renderPanel(
  client: CharacterClient,
  id: string | null = null,
  chapterList?: { id: string; title: string }[]
) {
  return render(
    <CharacterRelationPanel
      workId={workId}
      characterId={selfId}
      client={client}
      relationId={id}
      {...(chapterList ? { chapters: chapterList } : {})}
    />
  );
}

describe('CharacterRelationPanel T35', () => {
  it('加载本角色相关关系与关系类型，列表展示对方角色 / 标签 / 方向 / 颜色 / 线型', async () => {
    const client = makeClient();
    renderPanel(client);

    await waitFor(() => expect(client.listRelations).toHaveBeenCalledWith(workId, { character_id: selfId, include_archived: true }));
    expect(client.listRelationTypes).toHaveBeenCalledWith(workId);

    const row = await screen.findByRole('button', { name: /编辑与沈星河的关系/ });
    expect(row).toHaveTextContent('师徒');
    expect(row).toHaveTextContent('本角色 → 对方');
    expect(row).toHaveTextContent('#3b82f6');
    expect(row).toHaveTextContent('实线');
    expect(row).toHaveTextContent('主线');
  });

  it('无向关系类型不渲染反向称谓，提交时 reverse_label 为 null', async () => {
    const undirected = makeType({ id: uid(31), code: 'friend', label: '挚友', directed: false, reverse_label: null });
    const createRelation = vi.fn(async () => ({ id: uid(500), created: true }));
    const client = makeClient({
      listRelations: vi.fn(async () => []),
      listRelationTypes: vi.fn(async () => [undirected]),
      createRelation
    });
    renderPanel(client);

    await screen.findByText('暂无关系');
    fireEvent.click(screen.getByRole('button', { name: '新建关系' }));
    expect(screen.queryByLabelText('反向称谓')).toBeNull();
    expect(screen.getByText(/方向：无向/)).toBeVisible();

    fireEvent.change(screen.getByLabelText('对方角色'), { target: { value: otherId } });
    fireEvent.click(screen.getByRole('button', { name: '创建关系' }));

    await waitFor(() => expect(createRelation).toHaveBeenCalledTimes(1));
    expect((createRelation.mock.calls[0] as unknown as unknown[])[1]).toMatchObject({
      source_id: selfId,
      target_id: otherId,
      type_id: undirected.id,
      directed: false,
      reverse_label: null
    });
  });

  it('有向关系类型渲染反向称谓并随创建提交', async () => {
    const directed = makeType();
    const createRelation = vi.fn(async () => ({ id: uid(500), created: true }));
    const client = makeClient({ listRelations: vi.fn(async () => []), createRelation });
    renderPanel(client);

    await screen.findByText('暂无关系');
    fireEvent.click(screen.getByRole('button', { name: '新建关系' }));
    const reverse = screen.getByLabelText('反向称谓');
    expect(reverse).toBeVisible();
    expect(screen.getByText(/方向：有向/)).toBeVisible();

    fireEvent.change(screen.getByLabelText('对方角色'), { target: { value: otherId } });
    fireEvent.change(reverse, { target: { value: '徒弟' } });
    fireEvent.click(screen.getByRole('button', { name: '创建关系' }));

    await waitFor(() => expect(createRelation).toHaveBeenCalledTimes(1));
    expect((createRelation.mock.calls[0] as unknown as unknown[])[1]).toMatchObject({
      source_id: selfId,
      target_id: otherId,
      type_id: directed.id,
      directed: true,
      reverse_label: '徒弟'
    });
  });

  it('传入 relationId 进入编辑态，保存调用 updateRelation', async () => {
    const updateRelation = vi.fn(async () => makeRelation({ tag: '核心盟友' }));
    const client = makeClient({ updateRelation });
    renderPanel(client, relationId);

    const label = await screen.findByLabelText('关系称谓');
    expect(label).toHaveValue('师徒');
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '核心盟友' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(updateRelation).toHaveBeenCalledTimes(1));
    const call = updateRelation.mock.calls[0] as unknown as [string, string, Record<string, unknown>];
    expect(call[0]).toBe(workId);
    expect(call[1]).toBe(relationId);
    expect(call[2]).toMatchObject({ label: '师徒', tag: '核心盟友', reverse_label: '弟子', line_style: 'solid' });
  });

  it('删除需要二次确认，确认后调用 deleteRelation', async () => {
    const deleteRelation = vi.fn(async () => ({ deleted: true as const }));
    const client = makeClient({ deleteRelation });
    renderPanel(client);

    fireEvent.click(await screen.findByRole('button', { name: '删除与沈星河的关系' }));
    const dialog = screen.getByRole('alertdialog', { name: '确认删除关系' });
    expect(dialog).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() => expect(deleteRelation).toHaveBeenCalledWith(workId, relationId));
  });

  it('提交失败用 characterErrorMessage 展示可读提示', async () => {
    const undirected = makeType({ id: uid(31), label: '挚友', directed: false, reverse_label: null });
    const createRelation = vi.fn(async () => {
      throw new ApiError(409, 'CHARACTER_RELATION_EXISTS', 'exists', {}, 'req-1');
    });
    const client = makeClient({
      listRelations: vi.fn(async () => []),
      listRelationTypes: vi.fn(async () => [undirected]),
      createRelation
    });
    renderPanel(client);

    await screen.findByText('暂无关系');
    fireEvent.click(screen.getByRole('button', { name: '新建关系' }));
    fireEvent.change(screen.getByLabelText('对方角色'), { target: { value: otherId } });
    fireEvent.click(screen.getByRole('button', { name: '创建关系' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('该关系已存在');
  });

  it('类型停用后既有关系仍可编辑，新建关系不列出停用类型', async () => {
    const disabled = makeType({ is_disabled: true });
    const enabled = makeType({ id: uid(31), code: 'friend', label: '挚友', directed: false, reverse_label: null });
    const client = makeClient({
      listRelationTypes: vi.fn(async () => [disabled, enabled])
    });
    renderPanel(client, relationId);

    await screen.findByLabelText('关系称谓');
    const typeSelect = screen.getByLabelText('关系类型');
    // 编辑既有关系时保留当前（已停用）类型，保证可读可改
    expect(typeSelect).toBeDisabled();
    expect(within(typeSelect).getByRole('option', { name: '师徒' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '新建关系' }));

    const createSelect = screen.getByLabelText('关系类型');
    expect(within(createSelect).queryByRole('option', { name: '师徒' })).toBeNull();
    expect(within(createSelect).getByRole('option', { name: '挚友' })).toBeVisible();
    expect(screen.getByText(/已停用 1 个关系类型/)).toBeVisible();
  });
});

// 批次 4（D-1=B）：关系面板按章只读；不改 board 语义、不提供时序写入 UI
describe('CharacterRelationPanel 批次 4 按章只读', () => {
  const chapterA = uid(40);
  const chapterB = uid(41);
  const chapters = [
    { id: chapterA, title: '第一章' },
    { id: chapterB, title: '第二章' }
  ];

  function makeChapterRelation(overrides: Partial<ChapterRelation> = {}): ChapterRelation {
    return { ...makeRelation(), valid_from_position: null, valid_to_position: null, ...overrides };
  }

  it('默认全书不发按章请求，选定章节后按 chapterId 拉取并只读展示生效关系', async () => {
    const listChapterRelations = vi.fn(async (_workId: string, _characterId: string, chapterId?: string) =>
      chapterId === chapterB
        ? [makeChapterRelation({ id: uid(700), label: '同门', valid_from_position: 3, valid_to_position: null })]
        : [makeChapterRelation({ id: uid(701), valid_from_position: 1, valid_to_position: 2 })]
    );
    const client = makeClient({ listChapterRelations });
    renderPanel(client, null, chapters);

    await screen.findByRole('button', { name: /编辑与沈星河的关系/ });
    expect(screen.getByLabelText('按章查看')).toHaveValue('');
    expect(listChapterRelations).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('按章查看'), { target: { value: chapterB } });

    await waitFor(() => expect(listChapterRelations).toHaveBeenCalledWith(workId, selfId, chapterB));
    const list = await screen.findByRole('list', { name: '本章生效关系' });
    expect(within(list).getByText('沈星河')).toBeVisible();
    expect(within(list).getByText('师徒')).toBeVisible();
    expect(within(list).getByText('同门')).toBeVisible();
    expect(within(list).getByText('第 3 章起')).toBeVisible();
    // 只读：按章区块不带编辑 / 删除按钮
    expect(within(list).queryByRole('button')).toBeNull();

    // 切换章节后重新按新章节查询
    fireEvent.change(screen.getByLabelText('按章查看'), { target: { value: chapterA } });
    await waitFor(() => expect(listChapterRelations).toHaveBeenLastCalledWith(workId, selfId, chapterA));
    const switched = await screen.findByRole('list', { name: '本章生效关系' });
    expect(within(switched).getByText('第 1 章至第 2 章')).toBeVisible();
  });

  it('本章无生效关系时展示空态', async () => {
    const client = makeClient({ listChapterRelations: vi.fn(async () => []) });
    renderPanel(client, null, chapters);

    await screen.findByRole('button', { name: /编辑与沈星河的关系/ });
    fireEvent.change(screen.getByLabelText('按章查看'), { target: { value: chapterB } });

    expect(await screen.findByText('第二章暂无生效的关系')).toBeVisible();
    expect(screen.queryByRole('list', { name: '本章生效关系' })).toBeNull();
  });

  it('未提供章节列表时降级为全时段：不渲染按章选择，也不请求按章接口', async () => {
    const listChapterRelations = vi.fn(async () => [makeChapterRelation()]);
    const client = makeClient({ listChapterRelations });
    renderPanel(client);

    await screen.findByRole('button', { name: /编辑与沈星河的关系/ });
    expect(screen.queryByLabelText('按章查看')).toBeNull();
    expect(screen.queryByText(/关系时序由服务端开关控制/)).toBeNull();
    expect(listChapterRelations).not.toHaveBeenCalled();
  });

  it('按章查询失败时回退全时段并提示，全时段列表仍可编辑', async () => {
    const listChapterRelations = vi.fn(async () => {
      throw new ApiError(404, 'NOT_FOUND', '章节不存在', {}, 'req-2');
    });
    const client = makeClient({ listChapterRelations });
    renderPanel(client, null, chapters);

    await screen.findByRole('button', { name: /编辑与沈星河的关系/ });
    fireEvent.change(screen.getByLabelText('按章查看'), { target: { value: chapterA } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('按章查询失败，已回退为全时段展示');
    expect(screen.queryByRole('list', { name: '本章生效关系' })).toBeNull();
    expect(screen.getByRole('button', { name: /编辑与沈星河的关系/ })).toBeEnabled();
  });
});
