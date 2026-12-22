import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterStoreProvider } from './character-workspace';
import { useCharacterStore } from './character-state';
import type { JSX } from 'react';

// 卷 S3 前端落地：增量补齐 / 重复事件幂等 / 并发响应只取最新 / 断线重连补齐
vi.mock('./character-client');

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';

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
    updateLayout: vi.fn(async () => ({ updated: 0 }))
  } as unknown as CharacterClient;
}

function Probe(): JSX.Element {
  const store = useCharacterStore();
  return (
    <div>
      <button type="button" onClick={() => { void store.refreshBoard(); }}>sync</button>
      <span data-testid="status">{store.realtime.status}</span>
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
