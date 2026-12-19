import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatRoom, ChatRoomEvent, ChatRoomStatus, ChatRoomSummary } from '@storyforge/contracts';
import { ChatRoomPanel } from './chat-room-panel';
import type { ChatRoomClient, ChatRoomStepResult } from './chat-room-client';

const workId = '11111111-1111-4111-8111-111111111111';
const roomId = '22222222-2222-4222-8222-222222222222';
const timestamp = '2026-12-19T08:00:00.000Z';

function makeSummary(overrides: Partial<ChatRoomSummary> = {}): ChatRoomSummary {
  return {
    id: roomId,
    work_id: workId,
    name: '侦探线',
    step_index: 0,
    status: 'idle',
    created_at: timestamp,
    updated_at: timestamp,
    ...overrides
  };
}

function makeRoom(overrides: Partial<ChatRoom> = {}): ChatRoom {
  return {
    id: roomId,
    work_id: workId,
    room_key: 'room-1',
    name: '侦探线',
    roles: [],
    random_seed: 42,
    step_index: 0,
    branch: [],
    context: {},
    status: 'idle',
    history: [],
    created_at: timestamp,
    updated_at: timestamp,
    ...overrides
  };
}

function makeEvent(seq = 0): ChatRoomEvent {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    room_id: roomId,
    event_seq: seq,
    type: 'step',
    payload: {},
    created_at: timestamp
  };
}

function makeClient(overrides: Partial<ChatRoomClient> = {}): ChatRoomClient {
  return {
    listRooms: vi.fn(async () => ({ rooms: [makeSummary()], total: 1 })),
    createRoom: vi.fn(async (_workId, input) => ({ room: makeRoom({ name: input.name, room_key: input.room_key }) })),
    getRoom: vi.fn(async () => ({ room: makeRoom() })),
    deleteRoom: vi.fn(async () => ({ id: roomId, deleted: true })),
    step: vi.fn(async () => ({
      room: makeRoom({
        step_index: 1,
        status: 'paused' as ChatRoomStatus,
        history: [{ step_no: 1, content: '林远推开房门', speaker: '林远', prompt: '推进线索' }]
      }),
      event: makeEvent(0)
    })),
    continueRoom: vi.fn(async () => ({
      room: makeRoom({
        step_index: 2,
        status: 'paused' as ChatRoomStatus,
        history: [
          { step_no: 1, content: '林远推开房门', speaker: '林远', prompt: '推进线索' },
          { step_no: 2, content: '走廊灯忽然熄灭' }
        ]
      }),
      event: makeEvent(1)
    })),
    ...overrides
  };
}

async function openRoom(client: ChatRoomClient): Promise<void> {
  render(<ChatRoomPanel workId={workId} client={client} />);
  const list = await screen.findByRole('list', { name: '会话列表' });
  await userEvent.click(within(list).getByRole('button', { name: /^侦探线/ }));
  await screen.findByRole('region', { name: '会话 侦探线' });
}

describe('ChatRoomPanel', () => {
  it('列出会话摘要，选择后读取房间详情', async () => {
    const client = makeClient({ listRooms: vi.fn(async () => ({ rooms: [makeSummary({ step_index: 2, status: 'paused' })], total: 1 })) });
    render(<ChatRoomPanel workId={workId} client={client} />);
    const list = await screen.findByRole('list', { name: '会话列表' });
    expect(within(list).getByText('待继续 · 2 步')).toBeInTheDocument();

    await userEvent.click(within(list).getByRole('button', { name: /^侦探线/ }));
    expect(await screen.findByRole('region', { name: '会话 侦探线' })).toBeInTheDocument();
    expect(client.getRoom).toHaveBeenCalledWith(workId, roomId);
    // 空历史给出可执行提示，而不是留白
    expect(screen.getByText('还没有推衍消息；填写推衍要求后开始第 1 步。')).toBeInTheDocument();
  });

  it('新建会话：带上会话名与客户端幂等键，并直接打开空会话', async () => {
    const client = makeClient({ listRooms: vi.fn(async () => ({ rooms: [], total: 0 })) });
    render(<ChatRoomPanel workId={workId} client={client} />);
    await screen.findByText('还没有会话；先新建一个会话再开始推衍。');

    await userEvent.type(screen.getByLabelText('会话名称'), '侦探线');
    await userEvent.click(screen.getByRole('button', { name: '新建会话' }));

    expect(await screen.findByRole('region', { name: '会话 侦探线' })).toBeInTheDocument();
    expect(client.createRoom).toHaveBeenCalledWith(workId, {
      name: '侦探线',
      room_key: expect.stringMatching(/^room-[\da-f-]{36}$/)
    });
    expect(screen.getByText(/会话「侦探线」已创建/)).toBeInTheDocument();
  });

  it('发起推衍：请求期间显示生成中，成功后消息流与状态同步', async () => {
    let resolveStep: (value: ChatRoomStepResult) => void = () => undefined;
    const step = vi.fn((): Promise<ChatRoomStepResult> => new Promise((resolve) => { resolveStep = resolve; }));
    const client = makeClient({ step });
    await openRoom(client);

    await userEvent.type(screen.getByLabelText('推衍要求'), '推进线索');
    await userEvent.click(screen.getByRole('button', { name: '发起推衍' }));

    expect(await screen.findByText('第 1 步生成中…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成中…' })).toBeDisabled();
    expect(step).toHaveBeenCalledWith(workId, roomId, { prompt: '推进线索' });

    await act(async () => {
      resolveStep({
        room: makeRoom({
          step_index: 1,
          status: 'paused',
          history: [{ step_no: 1, content: '林远推开房门', speaker: '林远', prompt: '推进线索' }]
        }),
        event: makeEvent(0)
      });
    });

    expect(await screen.findByText('林远推开房门')).toBeInTheDocument();
    expect(screen.getByText('推衍要求：推进线索')).toBeInTheDocument();
    expect(screen.getByText(/状态：待继续 · 已完成 1 步/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续推衍' })).toBeEnabled();
  });

  it('暂停后继续推衍走 continue 端点并追加消息', async () => {
    const paused = makeRoom({
      step_index: 1,
      status: 'paused',
      history: [{ step_no: 1, content: '林远推开房门', speaker: '林远' }]
    });
    const client = makeClient({ listRooms: vi.fn(async () => ({ rooms: [makeSummary({ status: 'paused', step_index: 1 })], total: 1 })), getRoom: vi.fn(async () => ({ room: paused })) });
    await openRoom(client);

    await userEvent.click(screen.getByRole('button', { name: '继续推衍' }));

    expect(await screen.findByText('走廊灯忽然熄灭')).toBeInTheDocument();
    expect(client.continueRoom).toHaveBeenCalledWith(workId, roomId, {});
    expect(client.step).not.toHaveBeenCalled();
  });

  it('推衍失败给出错误与重试，重试成功后消息落地', async () => {
    const step = vi.fn()
      .mockRejectedValueOnce(new Error('模型超时'))
      .mockResolvedValueOnce({
        room: makeRoom({
          step_index: 1,
          status: 'paused',
          history: [{ step_no: 1, content: '重试后的推衍结果' }]
        }),
        event: makeEvent(0)
      });
    const client = makeClient({ step });
    await openRoom(client);

    await userEvent.type(screen.getByLabelText('推衍要求'), '推进线索');
    await userEvent.click(screen.getByRole('button', { name: '发起推衍' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型超时');
    await userEvent.click(within(alert).getByRole('button', { name: '重试' }));

    expect(await screen.findByText('重试后的推衍结果')).toBeInTheDocument();
    expect(step).toHaveBeenCalledTimes(2);
    expect(step).toHaveBeenLastCalledWith(workId, roomId, { prompt: '推进线索' });
  });

  it('列表加载失败可重试，重试成功后渲染会话', async () => {
    const listRooms = vi.fn()
      .mockRejectedValueOnce(new Error('列表不可用'))
      .mockResolvedValueOnce({ rooms: [makeSummary()], total: 1 });
    render(<ChatRoomPanel workId={workId} client={makeClient({ listRooms })} />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('列表不可用');
    await userEvent.click(within(alert).getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('list', { name: '会话列表' })).toBeInTheDocument();
    expect(listRooms).toHaveBeenCalledTimes(2);
  });

  it('达到每作品 10 个会话上限时禁用新建并提示清理', async () => {
    const rooms = Array.from({ length: 10 }, (_, index) =>
      makeSummary({ id: `00000000-0000-4000-8000-00000000000${index}`, name: `会话 ${index + 1}` }));
    render(<ChatRoomPanel workId={workId} client={makeClient({ listRooms: vi.fn(async () => ({ rooms, total: 10 })) })} />);

    expect(await screen.findByText('已达 10 个会话上限，先删除不再使用的会话。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建会话' })).toBeDisabled();
    expect(screen.getByLabelText('会话名称')).toBeDisabled();
  });

  it('已结束的会话禁用输入并提示新建会话', async () => {
    const done = makeRoom({ step_index: 3, status: 'done', history: [{ step_no: 1, content: '结局' }] });
    const client = makeClient({
      listRooms: vi.fn(async () => ({ rooms: [makeSummary({ status: 'done', step_index: 3 })], total: 1 })),
      getRoom: vi.fn(async () => ({ room: done }))
    });
    await openRoom(client);

    expect(screen.getByRole('button', { name: '发起推衍' })).toBeDisabled();
    expect(screen.getByLabelText('推衍要求')).toBeDisabled();
    expect(screen.getByText('会话已结束，可新建会话继续推衍。')).toBeInTheDocument();
  });
});
