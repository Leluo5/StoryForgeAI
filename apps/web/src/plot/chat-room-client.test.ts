import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatRoomClient } from './chat-room-client';

const workId = '11111111-1111-4111-8111-111111111111';
const roomId = '22222222-2222-4222-8222-222222222222';
const eventId = '33333333-3333-4333-8333-333333333333';
const roleId = '44444444-4444-4444-8444-444444444444';
const timestamp = '2026-12-19T08:00:00.000Z';

interface Captured { url: string; method: string; body?: unknown }

const calls: Captured[] = [];

const summary = {
  id: roomId,
  work_id: workId,
  name: '侦探线',
  step_index: 0,
  status: 'idle' as const,
  created_at: timestamp,
  updated_at: timestamp
};

const room = {
  id: roomId,
  work_id: workId,
  room_key: 'room-1',
  name: '侦探线',
  roles: [roleId],
  random_seed: 42,
  step_index: 1,
  branch: [],
  context: {},
  status: 'paused' as const,
  history: [{ step_no: 1, content: '林远推开房门', speaker: '林远', prompt: '推进线索' }],
  created_at: timestamp,
  updated_at: timestamp
};

const event = {
  id: eventId,
  room_id: roomId,
  event_seq: 0,
  type: 'step' as const,
  payload: { step_no: 1 },
  created_at: timestamp
};

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify({ data, request_id: 'req-1' }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  }));
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = String(input);
  calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
  if (url.endsWith('/step') || url.endsWith('/continue')) return respond({ room, event });
  if (init.method === 'DELETE') return respond({ id: roomId, deleted: true });
  if (init.method === 'POST') return respond({ room });
  if (url.endsWith(`/${roomId}`)) return respond({ room });
  return respond({ rooms: [summary], total: 1 });
});

describe('chatRoomClient', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });

  it('lists room summaries under the work scope', async () => {
    const result = await chatRoomClient.listRooms(workId);
    expect(result.total).toBe(1);
    expect(result.rooms[0]?.name).toBe('侦探线');
    expect(calls[0]).toEqual({ url: `/api/v1/works/${workId}/chat-rooms`, method: 'GET' });
  });

  it('creates a room with a client-generated idempotency key', async () => {
    const result = await chatRoomClient.createRoom(workId, { name: '侦探线', room_key: 'room-1', roles: [roleId] });
    expect(result.room.id).toBe(roomId);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chat-rooms`,
      method: 'POST',
      body: { name: '侦探线', room_key: 'room-1', roles: [roleId] }
    });
  });

  it('fills the contract defaults when step / continue omit optional fields', async () => {
    await chatRoomClient.createRoom(workId, { name: '侦探线', room_key: 'room-1' });
    expect(calls[0]?.body).toEqual({ name: '侦探线', room_key: 'room-1', roles: [] });
  });

  it('reads a room and deletes it by id', async () => {
    const detail = await chatRoomClient.getRoom(workId, roomId);
    expect(detail.room.history).toHaveLength(1);
    const removed = await chatRoomClient.deleteRoom(workId, roomId);
    expect(removed).toEqual({ id: roomId, deleted: true });
    expect(calls[0]).toEqual({ url: `/api/v1/works/${workId}/chat-rooms/${roomId}`, method: 'GET' });
    expect(calls[1]).toEqual({ url: `/api/v1/works/${workId}/chat-rooms/${roomId}`, method: 'DELETE' });
  });

  it('advances one step and continues a paused room', async () => {
    const stepped = await chatRoomClient.step(workId, roomId, { prompt: '推进线索' });
    expect(stepped.room.step_index).toBe(1);
    expect(stepped.event.type).toBe('step');
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chat-rooms/${roomId}/step`,
      method: 'POST',
      body: { prompt: '推进线索', context_node_ids: [] }
    });

    await chatRoomClient.continueRoom(workId, roomId);
    expect(calls[1]).toEqual({
      url: `/api/v1/works/${workId}/chat-rooms/${roomId}/continue`,
      method: 'POST',
      body: { context_node_ids: [] }
    });
  });

  it('rejects responses that drift from the room contract', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ rooms: [{ ...summary, status: 'weird' }], total: 1 })));
    await expect(chatRoomClient.listRooms(workId)).rejects.toThrow();
  });
});
