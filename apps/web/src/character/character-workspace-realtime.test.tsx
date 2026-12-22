import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CharacterBoardResponse,
  CharacterGraphChangeEvent as CharacterGraphSseEvent
} from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterStoreProvider } from './character-workspace';
import { useCharacterStore } from './character-state';
import type { JSX } from 'react';

// 卷 S3 前端落地：增量补齐 / 重复事件幂等 / 并发响应只取最新 / 断线重连补齐
vi.mock('./character-client');

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function uid(seed: number): string {
  return `00000000-0000-4000-8000-${seed.toString(16).padStart(12, '0')}`;
}

type BoardCharacter = CharacterBoardResponse['characters'][number];
type BoardRelation = CharacterBoardResponse['relations'][number];

function character(seed: number, name = `角色${seed}`): BoardCharacter {
  return {
    id: uid(seed),
    name,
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
  };
}

function relation(seed: number, sourceId: string, targetId: string): BoardRelation {
  return {
    id: uid(1000 + seed),
    source_id: sourceId,
    target_id: targetId,
    type_id: uid(2000),
    directed: true,
    label: `关系${seed}`,
    reverse_label: null,
    color: '#3b82f6',
    line_style: 'solid',
    tag: `标签${seed}`
  };
}

function board(characters: BoardCharacter[], relations: BoardRelation[] = []): CharacterBoardResponse {
  return {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters,
    relations,
    relation_types: [],
    layout: []
  };
}

function makeClient(getBoard: CharacterClient['getBoard']): CharacterClient {
  return {
    listViews: vi.fn(async () => [
      { id: viewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
    ]),
    getBoard,
    updateLayout: vi.fn(async () => ({ updated: 0 })),
    updateView: vi.fn(async (_workId: string, targetViewId: string) => ({
      id: targetViewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 2, sort_order: 0,
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
    }))
  } as unknown as CharacterClient;
}

function Probe(): JSX.Element {
  const store = useCharacterStore();
  return (
    <div>
      <button type="button" onClick={() => { void store.refreshBoard(); }}>sync</button>
      <button type="button" onClick={() => store.setViewId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')}>switch</button>
      <span data-testid="status">{store.realtime.status}</span>
      <span data-testid="transport">{store.realtime.transport}</span>
      <span data-testid="version">{store.realtime.version ?? ''}</span>
      <span data-testid="events">{store.graphEvents.map((event) => event.type).join(',')}</span>
      <ul>
        {store.board?.characters.map((item) => <li key={item.id} data-character-id={item.id}>{item.name}</li>)}
      </ul>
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

describe('角色版图实时更新 · Provider', () => {
  beforeEach(() => {
    // jsdom 默认可见性不是 visible；显式固定，保证「恢复可见补齐」路径可测
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('refreshBoard 增量追加节点，不重新拉视图列表，并产生领域事件', async () => {
    const a = character(1, '甲');
    const b = character(2, '乙');
    const c = character(3, '丙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([a, b], [relation(1, a.id, b.id)]))
      .mockResolvedValue(board([a, b, c], [relation(1, a.id, b.id), relation(2, b.id, c.id)]));
    const client = makeClient(getBoard);
    renderProvider(client);

    expect(await screen.findByText('甲')).toBeVisible();
    const version = screen.getByTestId('version').textContent;
    expect(version).not.toBe('');

    await userEvent.click(screen.getByRole('button', { name: 'sync' }));
    expect(await screen.findByText('丙')).toBeVisible();
    expect(client.listViews).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('events').textContent).toContain('node_upsert');
    expect(screen.getByTestId('status').textContent).toBe('live');
    expect(screen.getByTestId('version').textContent).not.toBe(version);
  });

  it('重复事件幂等：同一快照再次同步不产生重复节点，版本不变', async () => {
    const a = character(1, '甲');
    const getBoard = vi.fn(async () => board([a], []));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    const version = screen.getByTestId('version').textContent;

    await userEvent.click(screen.getByRole('button', { name: 'sync' }));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText('甲')).toHaveLength(1);
    expect(screen.getByTestId('version').textContent).toBe(version);
  });

  it('并发响应只接受最后一次请求，旧响应不覆盖新图', async () => {
    const a = character(1, '甲');
    const b = character(2, '乙');
    const c = character(3, '丙');
    let resolveSlow: (value: CharacterBoardResponse) => void = () => {};
    let resolveFast: (value: CharacterBoardResponse) => void = () => {};
    const slow = new Promise<CharacterBoardResponse>((resolve) => { resolveSlow = resolve; });
    const fast = new Promise<CharacterBoardResponse>((resolve) => { resolveFast = resolve; });
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([a], []))
      .mockReturnValueOnce(slow)
      .mockReturnValueOnce(fast);
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'sync' }));
    await userEvent.click(screen.getByRole('button', { name: 'sync' }));

    // 后发请求先返回（新图），先发请求后返回（旧图）应被丢弃
    resolveFast(board([a, b, c], []));
    await screen.findByText('丙');
    resolveSlow(board([a], []));
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('live'));
    expect(screen.queryByText('乙')).toBeVisible();
    expect(screen.queryByText('丙')).toBeVisible();
  });

  it('断线后恢复在线自动补齐，并在离线期间提示状态', async () => {
    const a = character(1, '甲');
    const b = character(2, '乙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([a], []))
      .mockResolvedValue(board([a, b], [relation(1, a.id, b.id)]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await act(async () => { window.dispatchEvent(new Event('offline')); });
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('offline'));

    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(await screen.findByText('乙')).toBeVisible();
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('live'));
  });

  it('标签页恢复可见时触发一次补齐', async () => {
    const a = character(1, '甲');
    const getBoard = vi.fn(async () => board([a], []));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    expect(getBoard).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(2));
  });
});

// ── P1-10 图事件 SSE（后端 #117）：订阅 / 去重 / resync / 回落轮询 ──

type SseListener = (event: MessageEvent<string>) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readonly withCredentials: boolean;
  readyState = 0;
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  private readonly listeners = new Map<string, SseListener[]>();

  constructor(url: string, init?: EventSourceInit) {
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as SseListener);
    this.listeners.set(type, list);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  error(): void {
    this.readyState = 0;
    this.onerror?.(new Event('error'));
  }

  emit(type: CharacterGraphSseEvent['type'], data: CharacterGraphSseEvent): void {
    const message = { data: JSON.stringify(data), lastEventId: String(data.seq), type } as MessageEvent<string>;
    for (const listener of this.listeners.get(type) ?? []) listener(message);
  }
}

function sseEvent(
  seq: number,
  type: CharacterGraphSseEvent['type'],
  payload: CharacterGraphSseEvent['payload'] = {}
): CharacterGraphSseEvent {
  return {
    event_id: `event-${seq}`,
    seq,
    work_id: workId,
    view_id: viewId,
    type,
    payload,
    at: '2026-12-22T00:00:00.000Z'
  };
}

describe('角色版图实时更新 · SSE 订阅（P1-10）', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('进入版图建连：snapshot 重拉 board，领域帧按 seq 增量应用', async () => {
    const jia = character(1, '甲');
    const yi = character(2, '乙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValue(board([jia, yi], [relation(1, jia.id, yi.id)]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toContain(`/character-views/${viewId}/events`);
    expect(source.url).not.toContain('since_seq');
    expect(source.withCredentials).toBe(true);

    act(() => source.open());
    await waitFor(() => expect(screen.getByTestId('transport').textContent).toBe('sse'));

    act(() => source.emit('snapshot', sseEvent(1, 'snapshot')));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(2));

    act(() => source.emit('node_upsert', sseEvent(2, 'node_upsert', { character_id: yi.id })));
    expect(await screen.findByText('乙')).toBeVisible();
    expect(screen.getByTestId('events').textContent).toBe('node_upsert');
  });

  it('恢复在线用最后 seq 重连，旧连接关闭且不重复订阅', async () => {
    const jia = character(1, '甲');
    const yi = character(2, '乙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValue(board([jia, yi]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0]!;
    act(() => first.open());
    act(() => first.emit('snapshot', sseEvent(1, 'snapshot')));
    act(() => first.emit('node_upsert', sseEvent(2, 'node_upsert', { character_id: yi.id })));
    expect(await screen.findByText('乙')).toBeVisible();

    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances[1]!.url).toContain('since_seq=2');
  });

  it('resync 帧丢弃待合并事件并重拉 board', async () => {
    const jia = character(1, '甲');
    const yi = character(2, '乙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValue(board([jia, yi]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    act(() => source.open());
    act(() => source.emit('snapshot', sseEvent(1, 'snapshot')));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(2));

    act(() => source.emit('resync', sseEvent(8, 'resync', { reason: 'replay_window_exceeded' })));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('events').textContent).toBe('');
  });

  it('重复 seq 幂等，多帧合并为一次 board 拉取', async () => {
    const jia = character(1, '甲');
    const yi = character(2, '乙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValue(board([jia, yi], [relation(1, jia.id, yi.id)]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    act(() => source.open());
    act(() => source.emit('snapshot', sseEvent(1, 'snapshot')));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(2));

    act(() => {
      source.emit('node_upsert', sseEvent(2, 'node_upsert', { character_id: yi.id }));
      source.emit('node_upsert', sseEvent(2, 'node_upsert', { character_id: yi.id }));
      source.emit('edge_upsert', sseEvent(3, 'edge_upsert', { character_id: jia.id }));
    });
    expect(await screen.findByText('乙')).toBeVisible();
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(3));
    expect(screen.getByTestId('events').textContent).toBe('node_upsert,edge_upsert');
    expect(screen.getAllByText('乙')).toHaveLength(1);
  });

  it('连续失败回落轮询，恢复在线后切回 SSE', async () => {
    const jia = character(1, '甲');
    const bing = character(3, '丙');
    const getBoard = vi.fn()
      .mockResolvedValueOnce(board([jia]))
      .mockResolvedValue(board([jia, bing]));
    render(
      <CharacterStoreProvider workId={workId} client={makeClient(getBoard)} realtimeIntervalMs={20}>
        <Probe />
      </CharacterStoreProvider>
    );

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    act(() => source.open());
    act(() => { source.error(); source.error(); });
    await waitFor(() => expect(screen.getByTestId('transport').textContent).toBe('polling'));
    expect(source.closed).toBe(true);

    // 轮询兜底拉到新增角色
    expect(await screen.findByText('丙')).toBeVisible();

    // 恢复在线：立即补齐并探测 SSE，open 后切回 sse
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    const recovered = FakeEventSource.instances[1]!;
    act(() => recovered.open());
    await waitFor(() => expect(screen.getByTestId('transport').textContent).toBe('sse'));
  });

  it('切换视图关闭旧连接并从新视图基线建连', async () => {
    const jia = character(1, '甲');
    const getBoard = vi.fn(async () => board([jia]));
    renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0]!;
    act(() => first.open());
    act(() => first.emit('node_upsert', sseEvent(2, 'node_upsert', { character_id: jia.id })));

    await userEvent.click(screen.getByRole('button', { name: 'switch' }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    const next = FakeEventSource.instances[1]!;
    expect(first.closed).toBe(true);
    expect(next.url).toContain('/character-views/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/events');
    expect(next.url).not.toContain('since_seq');
  });

  it('卸载时关闭订阅', async () => {
    const jia = character(1, '甲');
    const getBoard = vi.fn(async () => board([jia]));
    const view = renderProvider(makeClient(getBoard));

    expect(await screen.findByText('甲')).toBeVisible();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    view.unmount();
    expect(source.closed).toBe(true);
  });
});
