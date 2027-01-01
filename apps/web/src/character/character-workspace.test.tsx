import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse, CharacterMapTask } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import { CharacterWorkspace } from './character-workspace';

// 硬约束：用 mock client，不连真实后端
vi.mock('./character-client');

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';

function uid(seed: number): string {
  const hex = seed.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

type BoardCharacter = CharacterBoardResponse['characters'][number];
type BoardRelation = CharacterBoardResponse['relations'][number];
type BoardLayout = CharacterBoardResponse['layout'];

function makeCharacter(seed: number, overrides: Partial<BoardCharacter> = {}): BoardCharacter {
  return {
    id: uid(seed),
    name: `角色${seed}`,
    status: 'active',
    avatar_asset_id: null,
    six_dim: {
      country_region: '中原',
      faith: '道家',
      faction: seed % 2 === 0 ? '正派' : '邪派',
      race: '汉人',
      occupation: '侠客',
      age_band: '青年'
    },
    ...overrides
  };
}

function makeRelation(seed: number, sourceId: string, targetId: string, overrides: Partial<BoardRelation> = {}): BoardRelation {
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
    tag: `标签${seed}`,
    ...overrides
  };
}

function makeBoard(
  characters: BoardCharacter[],
  relations: BoardRelation[] = [],
  layout: BoardLayout = []
): CharacterBoardResponse {
  return {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters,
    relations,
    relation_types: [],
    layout
  };
}

function makeClient(overrides: Partial<CharacterClient> = {}): CharacterClient {
  const base = {
    listViews: vi.fn(async () => [
      { id: viewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
    ]),
    getBoard: vi.fn(async () => makeBoard([])),
    updateView: vi.fn(async (_workId: string, targetViewId: string) => ({
      id: targetViewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 2, sort_order: 0,
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
    })),
    updateLayout: vi.fn(async () => ({ updated: 0 }))
  };
  return { ...base, ...overrides } as unknown as CharacterClient;
}

function makeMapTask(status: CharacterMapTask['status']): CharacterMapTask {
  return {
    id: uid(9000),
    work_id: workId,
    chapter_id: null,
    scope: 'character_map',
    tool: 'character_map_generate',
    agent_id: null,
    input_summary: {},
    base_version: 0,
    status,
    event_seq: 0,
    result_revision_set_id: null,
    error: null,
    attempts: 0,
    summary: null,
    created_by: uid(9001),
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z'
  };
}

function renderWorkspace(client: CharacterClient) {
  return render(<CharacterWorkspace workId={workId} client={client} enabled />);
}

// jsdom 的 PointerEvent 构造不接受 clientX/clientY 初始化（始终 undefined），
// 这里用 createEvent 创建 React 可识别的 pointer 事件，再通过 defineProperty 注入坐标。
function dispatchPointer(
  el: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
  pointerId = 1
) {
  const ctor = { pointerdown: createEvent.pointerDown, pointermove: createEvent.pointerMove, pointerup: createEvent.pointerUp }[type];
  const evt = ctor(el, { pointerId, button: 0 });
  Object.defineProperty(evt, 'clientX', { value: clientX });
  Object.defineProperty(evt, 'clientY', { value: clientY });
  fireEvent(el, evt);
}

describe('CharacterWorkspace T33', () => {
  it('进入页签一次加载 board 并渲染角色卡（先取默认视图）', async () => {
    const client = makeClient({
      getBoard: vi.fn(async () => makeBoard([makeCharacter(1, { name: '林墨' }), makeCharacter(2, { name: '沈星河' })]))
    });
    renderWorkspace(client);

    await waitFor(() => expect(client.listViews).toHaveBeenCalledTimes(1));
    expect(client.listViews).toHaveBeenCalledWith(workId);
    await waitFor(() => expect(client.getBoard).toHaveBeenCalledTimes(1));
    expect(client.getBoard).toHaveBeenCalledWith(workId, viewId);

    expect(await screen.findByRole('button', { name: /林墨/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /沈星河/ })).toBeVisible();
  });

  it('100 角色 / 150 关系可渲染（同对节点聚合为 50 条可视边）', async () => {
    const characters = Array.from({ length: 100 }, (_, i) => makeCharacter(i + 1));
    const relations: BoardRelation[] = [];
    for (let i = 0; i < 150; i += 1) {
      relations.push(makeRelation(i + 1, characters[i % 100]!.id, characters[(i + 1) % 100]!.id));
    }
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard(characters, relations)) });
    const view = renderWorkspace(client);

    await screen.findByRole('button', { name: /角色1，/ });
    const cards = view.container.querySelectorAll('[data-character-id]');
    expect(cards).toHaveLength(100);
    // 同一对节点的多条边聚合成一条可视边：150 条关系 = 50 条聚合边（各 2 条）+ 50 条单边
    const groups = [...view.container.querySelectorAll('[data-character-edge-group]')];
    expect(groups).toHaveLength(50);
    const aggregated = groups.reduce((sum, group) => sum + Number(group.getAttribute('data-edge-count')), 0);
    expect(aggregated).toBe(100);
    expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(50);
    expect(aggregated + 50).toBe(150);
  });

  it('拖拽结束一次批量 PUT layout，坐标钳制', async () => {
    const c1 = makeCharacter(1, { name: '林墨' });
    const c2 = makeCharacter(2, { name: '沈星河' });
    const layout: BoardLayout = [
      { character_id: c1.id, x: 100, y: 100, arranged: true, sort_index: 0 },
      { character_id: c2.id, x: 400, y: 100, arranged: true, sort_index: 1 }
    ];
    const client = makeClient({
      getBoard: vi.fn(async () => makeBoard([c1, c2], [], layout)),
      updateLayout: vi.fn(async () => ({ updated: 1 }))
    });
    renderWorkspace(client);

    const card = await screen.findByRole('button', { name: /林墨/ });
    dispatchPointer(card, 'pointerdown', 10, 10);
    dispatchPointer(card, 'pointermove', 60, 10);
    dispatchPointer(card, 'pointerup', 60, 10);

    await waitFor(() => expect(client.updateLayout).toHaveBeenCalledTimes(1));
    expect(client.updateLayout).toHaveBeenCalledWith(workId, viewId, [
      { character_id: c1.id, x: 150, y: 100, arranged: true }
    ]);

    // 坐标钳制 ±1,000,000：拖到极远也被截断
    dispatchPointer(card, 'pointerdown', 10, 10, 2);
    dispatchPointer(card, 'pointermove', 10 + 5_000_000, 10, 2);
    dispatchPointer(card, 'pointerup', 10 + 5_000_000, 10, 2);
    await waitFor(() => expect(client.updateLayout).toHaveBeenCalledTimes(2));
    expect(client.updateLayout).toHaveBeenLastCalledWith(workId, viewId, [
      { character_id: c1.id, x: 1_000_000, y: 100, arranged: true }
    ]);
  });

  it('缩放钳制在 0.25~2 之间', async () => {
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([makeCharacter(1, { name: '林墨' })])) });
    renderWorkspace(client);
    await screen.findByRole('button', { name: /林墨/ });

    const zoomIn = screen.getByRole('button', { name: '放大画布' });
    const zoomOut = screen.getByRole('button', { name: '缩小画布' });
    const output = screen.getByLabelText('当前缩放');

    for (let i = 0; i < 15; i += 1) fireEvent.click(zoomIn);
    expect(output).toHaveTextContent('200%');

    for (let i = 0; i < 25; i += 1) fireEvent.click(zoomOut);
    expect(output).toHaveTextContent('25%');
  });

  it('筛选结果（关键词 + 六维）可见且结果计数同步', async () => {
    const c1 = makeCharacter(1, { name: '林墨', six_dim: { faction: '正派', occupation: '侠客' } });
    const c2 = makeCharacter(2, { name: '沈星河', six_dim: { faction: '邪派', occupation: '教主' } });
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([c1, c2])) });
    const view = renderWorkspace(client);
    await screen.findByRole('button', { name: /林墨/ });

    const search = screen.getByLabelText('搜索');
    await userEvent.type(search, '林墨');
    await waitFor(() => expect(screen.getByText('1 个结果')).toBeVisible());
    expect(screen.queryByRole('button', { name: /沈星河/ })).toBeNull();
    expect(screen.getByRole('button', { name: /林墨/ })).toBeVisible();

    await userEvent.clear(search);
    await waitFor(() => expect(screen.getByText('2 个结果')).toBeVisible());

    const factionSelect = view.container.querySelector<HTMLSelectElement>('[data-character-dim="faction"]')!;
    fireEvent.change(factionSelect, { target: { value: '邪派' } });
    await waitFor(() => expect(screen.getByText('1 个结果')).toBeVisible());
    expect(screen.queryByRole('button', { name: /林墨/ })).toBeNull();
    expect(screen.getByRole('button', { name: /沈星河/ })).toBeVisible();
  });

  it('有方向关系加箭头 marker、无方向不加；线型与标签 chip 始终显示，颜色只用于描边', async () => {
    const c1 = makeCharacter(1, { name: 'A' });
    const c2 = makeCharacter(2, { name: 'B' });
    const c3 = makeCharacter(3, { name: 'C' });
    const directed = makeRelation(1, c1.id, c2.id, { directed: true, line_style: 'dashed', tag: '师徒', color: '#ef4444' });
    const undirected = makeRelation(2, c2.id, c3.id, { directed: false, line_style: 'dotted', tag: '挚友', color: '#22c55e' });
    const client = makeClient({
      getBoard: vi.fn(async () => makeBoard([c1, c2, c3], [directed, undirected]))
    });
    const view = renderWorkspace(client);
    await screen.findByRole('button', { name: /^A，/ });

    const svg = view.container.querySelector('svg')!;
    const markerCount = svg.querySelectorAll('marker').length;
    expect(markerCount).toBe(1);

    const directedPath = svg.querySelector(`[data-character-relation="${directed.id}"] path`)!;
    expect(directedPath.getAttribute('marker-end')).toMatch(/^url\(#character-arrow-/);
    expect(directedPath.getAttribute('stroke')).toBe('#ef4444');
    expect(directedPath.getAttribute('stroke-dasharray')).toBe('8 6');

    const undirectedPath = svg.querySelector(`[data-character-relation="${undirected.id}"] path`)!;
    expect(undirectedPath.getAttribute('marker-end')).toBeNull();
    expect(undirectedPath.getAttribute('stroke')).toBe('#22c55e');
    expect(undirectedPath.getAttribute('stroke-dasharray')).toBe('2 4');

    // 标签 chip 始终显示，颜色不用于 chip 填充（chip 走中性 surface 变量，不接收 relation.color）
    const labels = svg.querySelectorAll('.character-edge-label text');
    expect(labels).toHaveLength(2);
    expect(labels[0]!.textContent).toBe('师徒');
    expect(labels[1]!.textContent).toBe('挚友');
  });

  it('布局 PUT 遇 409 版本冲突时展示可读提示并可刷新重试', async () => {
    const c1 = makeCharacter(1, { name: '林墨' });
    const layout: BoardLayout = [{ character_id: c1.id, x: 100, y: 100, arranged: true, sort_index: 0 }];
    const client = makeClient({
      getBoard: vi.fn(async () => makeBoard([c1], [], layout)),
      updateLayout: vi.fn(async () => {
        throw new ApiError(409, 'CHARACTER_VERSION_CONFLICT', 'conflict', {}, 'req-1');
      })
    });
    renderWorkspace(client);
    const card = await screen.findByRole('button', { name: /林墨/ });

    dispatchPointer(card, 'pointerdown', 10, 10);
    dispatchPointer(card, 'pointermove', 60, 10);
    dispatchPointer(card, 'pointerup', 60, 10);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('刷新');
    expect(client.updateLayout).toHaveBeenCalledTimes(1);
  });

  it('标签过滤：选择标签后只保留命中节点，清除后恢复全图', async () => {
    const c1 = makeCharacter(1, { name: '林墨' });
    const c2 = makeCharacter(2, { name: '沈星河' });
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([c1, c2])) });
    const tagLoader = vi.fn(async () => ({
      byCharacter: { [c1.id]: ['主角'], [c2.id]: ['配角'] },
      tags: ['主角', '配角']
    }));

    render(<CharacterWorkspace workId={workId} client={client} enabled tagLoader={tagLoader} />);
    expect(await screen.findByRole('button', { name: /林墨/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /沈星河/ })).toBeVisible();
    await waitFor(() => expect(tagLoader).toHaveBeenCalledWith(workId, expect.any(Array)));

    await userEvent.selectOptions(screen.getByLabelText('添加标签'), '主角');
    await waitFor(() => expect(screen.queryByRole('button', { name: /沈星河/ })).toBeNull());
    expect(screen.getByRole('button', { name: /林墨/ })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(await screen.findByRole('button', { name: /沈星河/ })).toBeVisible();
  });
});

describe('CharacterWorkspace · ego 聚焦（卷 S4 D-8）', () => {
  function dimmedState(name: RegExp): string | null {
    return screen.getByRole('button', { name }).getAttribute('data-character-dimmed');
  }

  // 链：甲—乙—丙（1 跳只有乙，2 跳到丙）
  const jia = makeCharacter(1, { name: '甲' });
  const yi = makeCharacter(2, { name: '乙' });
  const bing = makeCharacter(3, { name: '丙' });
  const chain = [makeRelation(1, jia.id, yi.id, { tag: '同门' }), makeRelation(2, yi.id, bing.id, { tag: '敌对' })];

  it('选中后进入聚焦只保留配置跳数内邻居，退出恢复全图', async () => {
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi, bing], chain)) });
    renderWorkspace(client);

    await userEvent.click(await screen.findByRole('button', { name: /^甲，/ }));
    await userEvent.click(screen.getByRole('button', { name: '以选中为中心' }));
    expect(screen.getByText('以「甲」为中心')).toBeVisible();
    expect(dimmedState(/^甲，/)).toBe('false');
    expect(dimmedState(/^乙，/)).toBe('false');
    expect(dimmedState(/^丙，/)).toBe('true');

    // 默认 1 跳，改 2 跳后二级邻居恢复
    await userEvent.selectOptions(screen.getByLabelText('聚焦跳数'), '2');
    expect(dimmedState(/^丙，/)).toBe('false');

    await userEvent.click(screen.getByRole('button', { name: '退出聚焦' }));
    expect(screen.queryByText('以「甲」为中心')).toBeNull();
    expect(dimmedState(/^丙，/)).toBe('false');
    expect(screen.getByLabelText('聚焦跳数')).toBeDisabled();
  });

  it('聚焦中点击其它角色切换焦点节点', async () => {
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi, bing], chain)) });
    renderWorkspace(client);

    await userEvent.click(await screen.findByRole('button', { name: /^甲，/ }));
    await userEvent.click(screen.getByRole('button', { name: '以选中为中心' }));
    expect(dimmedState(/^丙，/)).toBe('true');

    // 点降权节点即把中心换成它：乙的 1 跳邻居是甲与丙
    await userEvent.click(screen.getByRole('button', { name: /^乙，/ }));
    expect(screen.getByText('以「乙」为中心')).toBeVisible();
    expect(dimmedState(/^甲，/)).toBe('false');
    expect(dimmedState(/^丙，/)).toBe('false');
  });

  it('无关系节点聚焦后只有自己是全亮，其余降权', async () => {
    const lonely = makeCharacter(4, { name: '孤影' });
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi, lonely], chain)) });
    renderWorkspace(client);

    await userEvent.click(await screen.findByRole('button', { name: /^孤影，/ }));
    await userEvent.click(screen.getByRole('button', { name: '以选中为中心' }));
    expect(dimmedState(/^孤影，/)).toBe('false');
    expect(dimmedState(/^甲，/)).toBe('true');
    expect(dimmedState(/^乙，/)).toBe('true');
  });

  it('与标签过滤组合时取交集：过滤掉的节点不会因跳数回来', async () => {
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi, bing], chain)) });
    const tagLoader = vi.fn(async () => ({
      byCharacter: { [jia.id]: ['主角'], [yi.id]: ['主角'], [bing.id]: ['配角'] },
      tags: ['主角', '配角']
    }));
    render(<CharacterWorkspace workId={workId} client={client} enabled tagLoader={tagLoader} />);

    await screen.findByRole('button', { name: /^甲，/ });
    await waitFor(() => expect(tagLoader).toHaveBeenCalledWith(workId, expect.any(Array)));
    await userEvent.selectOptions(screen.getByLabelText('添加标签'), '主角');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^丙，/ })).toBeNull());

    await userEvent.click(screen.getByRole('button', { name: /^甲，/ }));
    await userEvent.click(screen.getByRole('button', { name: '以选中为中心' }));
    await userEvent.selectOptions(screen.getByLabelText('聚焦跳数'), '2');

    // 丙在 2 跳内但被标签过滤，交集后仍不出现
    expect(screen.queryByRole('button', { name: /^丙，/ })).toBeNull();
    expect(dimmedState(/^甲，/)).toBe('false');
    expect(dimmedState(/^乙，/)).toBe('false');
  });
});

describe('CharacterWorkspace · 边聚合（卷 S4 D-8）', () => {
  it('同一对节点的多条边聚合为一条并显示计数，展开保留类型与方向，再点收起', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const relations = [
      makeRelation(1, jia.id, yi.id, { tag: '师徒', directed: true, color: '#ef4444' }),
      makeRelation(2, yi.id, jia.id, { tag: '仇敌', directed: false, color: '#f97316' }),
      makeRelation(3, jia.id, yi.id, { tag: '盟友', directed: true, color: '#22c55e', line_style: 'dashed' })
    ];
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi], relations)) });
    const view = renderWorkspace(client);
    await screen.findByRole('button', { name: /^甲，/ });

    const group = view.container.querySelector('[data-character-edge-group]')!;
    expect(group).not.toBeNull();
    expect(group.getAttribute('data-edge-count')).toBe('3');
    expect(group.getAttribute('data-edge-expanded')).toBe('false');
    expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(0);
    const badge = group.querySelector('.character-edge-count')!;
    expect(badge.textContent).toContain('×3');
    expect(badge.querySelector('title')!.textContent).toBe('3 条关系，点击展开');

    fireEvent.click(badge);
    await waitFor(() => expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(3));
    const expanded = view.container.querySelector('[data-character-edge-group]')!;
    expect(expanded.getAttribute('data-edge-expanded')).toBe('true');
    expect(expanded.querySelector('.character-edge-count title')!.textContent).toBe('3 条关系，点击收起');

    // 展开态保留原始关系类型（标签/颜色/线型）与方向
    const items = [...view.container.querySelectorAll('[data-character-relation]')];
    expect(items.map((item) => item.querySelector('.character-edge-label text')!.textContent)).toEqual(['师徒', '仇敌', '盟友']);
    const paths = items.map((item) => item.querySelector('path')!);
    expect(paths[0]!.getAttribute('stroke')).toBe('#ef4444');
    expect(paths[1]!.getAttribute('stroke')).toBe('#f97316');
    expect(paths[2]!.getAttribute('stroke-dasharray')).toBe('8 6');
    expect(paths[0]!.getAttribute('marker-end')).toMatch(/^url\(#character-arrow-/);
    expect(paths[1]!.getAttribute('marker-end')).toBeNull();
    expect(paths[2]!.getAttribute('marker-end')).toMatch(/^url\(#character-arrow-/);

    fireEvent.click(expanded.querySelector('.character-edge-count')!);
    await waitFor(() => expect(view.container.querySelector('[data-character-edge-group]')!.getAttribute('data-edge-expanded')).toBe('false'));
    expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(0);
  });

  it('单条关系仍按原有边渲染，不出现计数徽标', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const relations = [makeRelation(1, jia.id, yi.id, { tag: '同门' })];
    const client = makeClient({ getBoard: vi.fn(async () => makeBoard([jia, yi], relations)) });
    const view = renderWorkspace(client);
    await screen.findByRole('button', { name: /^甲，/ });

    expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(1);
    expect(view.container.querySelector('[data-character-edge-group]')).toBeNull();
    expect(view.container.querySelector('.character-edge-count')).toBeNull();
  });
});

describe('CharacterWorkspace · 实时更新（卷 S3 前端落地）', () => {
  function renderRealtime(client: CharacterClient) {
    return render(<CharacterWorkspace workId={workId} client={client} enabled realtimeIntervalMs={0} />);
  }

  it('ego 聚焦与增量新增节点组合：新邻居按当前跳数决定降权', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const bing = makeCharacter(3, { name: '丙' });
    const getBoard = vi.fn()
      .mockResolvedValueOnce(makeBoard([jia, yi], [makeRelation(1, jia.id, yi.id)]))
      .mockResolvedValue(makeBoard(
        [jia, yi, bing],
        [makeRelation(1, jia.id, yi.id), makeRelation(2, yi.id, bing.id)]
      ));
    const view = renderRealtime(makeClient({ getBoard }));

    await userEvent.click(await screen.findByRole('button', { name: /^甲，/ }));
    await userEvent.click(screen.getByRole('button', { name: '以选中为中心' }));

    // online 补齐只在轮询通道已建立时触发（transportRef 非 polling 时 handleOnline 静默跳过）；
    // 等轮询标记渲染出来再派发，避免 TS-09 式竞态（甲按钮出现 ≠ 建连副作用已 flush）
    await waitFor(() => expect(view.container.querySelector('[data-realtime-transport="polling"]')).not.toBeNull());
    act(() => { window.dispatchEvent(new Event('online')); });
    await screen.findByRole('button', { name: /^丙，/ });
    expect(screen.getByRole('button', { name: /^丙，/ }).getAttribute('data-character-dimmed')).toBe('true');

    await userEvent.selectOptions(screen.getByLabelText('聚焦跳数'), '2');
    expect(screen.getByRole('button', { name: /^丙，/ }).getAttribute('data-character-dimmed')).toBe('false');
  });

  it('边聚合与增量新增关系组合：同对节点计数随增量更新', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const first = makeRelation(1, jia.id, yi.id, { tag: '师徒' });
    const second = makeRelation(2, yi.id, jia.id, { tag: '仇敌' });
    const getBoard = vi.fn()
      .mockResolvedValueOnce(makeBoard([jia, yi], [first]))
      .mockResolvedValue(makeBoard([jia, yi], [first, second]));
    const view = renderRealtime(makeClient({ getBoard }));

    await screen.findByRole('button', { name: /^甲，/ });
    // 单条关系不聚合
    expect(view.container.querySelector('[data-character-edge-group]')).toBeNull();

    // online 补齐只在轮询通道已建立时触发（transportRef 非 polling 时 handleOnline 静默跳过）；
    // 甲按钮出现 ≠ 建连副作用已 flush，先等轮询标记再派发（TS-09）
    await waitFor(() => expect(view.container.querySelector('[data-realtime-transport="polling"]')).not.toBeNull());
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => {
      expect(view.container.querySelector('[data-character-edge-group]')?.getAttribute('data-edge-count')).toBe('2');
    });
    expect(view.container.querySelector('.character-edge-count')?.textContent).toContain('×2');
  });

  it('标签过滤与增量新增节点组合：未命中标签的新节点过滤期间隐藏，清除后出现', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const ding = makeCharacter(4, { name: '丁' });
    const getBoard = vi.fn()
      .mockResolvedValueOnce(makeBoard([jia, yi]))
      .mockResolvedValue(makeBoard([jia, yi, ding], [makeRelation(1, jia.id, ding.id)]));
    const tagLoader = vi.fn(async () => ({
      byCharacter: { [jia.id]: ['主角'], [yi.id]: ['主角'] },
      tags: ['主角']
    }));
    const view = render(
      <CharacterWorkspace workId={workId} client={makeClient({ getBoard })} enabled tagLoader={tagLoader} realtimeIntervalMs={0} />
    );

    await screen.findByRole('button', { name: /^甲，/ });
    await waitFor(() => expect(tagLoader).toHaveBeenCalled());
    await userEvent.selectOptions(screen.getByLabelText('添加标签'), '主角');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^丁，/ })).toBeNull());

    // online 补齐只在轮询通道已建立时触发（transportRef 非 polling 时 handleOnline 静默跳过），
    // 先等轮询标记再派发（TS-09 同机制）
    await waitFor(() => expect(view.container.querySelector('[data-realtime-transport="polling"]')).not.toBeNull());
    act(() => { window.dispatchEvent(new Event('online')); });
    // 新 board 应用后 tagLoader 会带新成员集合重取，借此确认增量已落地
    await waitFor(() => expect(tagLoader).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /^丁，/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(await screen.findByRole('button', { name: /^丁，/ })).toBeVisible();
  });

  it('后台轮询按间隔增量补齐新增角色', async () => {
    const jia = makeCharacter(1, { name: '甲' });
    const yi = makeCharacter(2, { name: '乙' });
    const getBoard = vi.fn()
      .mockResolvedValueOnce(makeBoard([jia]))
      .mockResolvedValue(makeBoard([jia, yi], [makeRelation(1, jia.id, yi.id)]));
    render(<CharacterWorkspace workId={workId} client={makeClient({ getBoard })} enabled realtimeIntervalMs={20} />);

    expect(await screen.findByRole('button', { name: /^甲，/ })).toBeVisible();
    expect(await screen.findByRole('button', { name: /^乙，/ })).toBeVisible();
    expect(getBoard.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('AI 建图完成后增量更新关系，不重拉视图列表', async () => {
    localStorage.setItem('character.map', '1');
    try {
      const jia = makeCharacter(1, { name: '甲' });
      const yi = makeCharacter(2, { name: '乙' });
      const getBoard = vi.fn()
        .mockResolvedValueOnce(makeBoard([jia, yi]))
        .mockResolvedValue(makeBoard([jia, yi], [makeRelation(1, jia.id, yi.id, { tag: '同门' })]));
      const client = makeClient({
        getBoard,
        generateCharacterMap: vi.fn(async () => ({ aiTaskId: uid(9000) })),
        getCharacterMapTask: vi.fn(async () => makeMapTask('succeeded'))
      });
      const view = renderRealtime(client);

      await screen.findByRole('button', { name: /^甲，/ });
      await userEvent.click(screen.getByRole('button', { name: 'AI 建图' }));
      await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

      await waitFor(() => expect(view.container.querySelectorAll('[data-character-relation]')).toHaveLength(1));
      expect(client.listViews).toHaveBeenCalledTimes(1);
      expect(screen.getByText('AI 建图完成，版图已同步')).toBeInTheDocument();
    } finally {
      localStorage.removeItem('character.map');
    }
  });
});
