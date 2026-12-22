import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterGraphChangeEvent as CharacterGraphSseEvent } from '@storyforge/contracts';
import {
  CHARACTER_GRAPH_EVENT_TYPES,
  characterGraphEventsUrl,
  parseCharacterGraphEvent,
  subscribeCharacterGraphEvents,
  toNormalizedGraphEvent
} from './character-sse';

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const characterId = '22222222-2222-4222-8222-222222222222';

type Listener = (event: MessageEvent<string>) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readonly withCredentials: boolean;
  readyState = 0;
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string, init?: EventSourceInit) {
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as Listener);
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

  emit(type: string, data: unknown, id: string | number = ''): void {
    const message = { data: JSON.stringify(data), lastEventId: String(id), type } as MessageEvent<string>;
    for (const listener of this.listeners.get(type) ?? []) listener(message);
  }
}

function sseEvent(
  seq: number,
  type: CharacterGraphSseEvent['type'],
  payload: CharacterGraphSseEvent['payload'] = {},
  overrides: Partial<CharacterGraphSseEvent> = {}
): CharacterGraphSseEvent {
  return {
    event_id: `event-${seq}`,
    seq,
    work_id: workId,
    view_id: viewId,
    type,
    payload,
    at: '2026-12-22T00:00:00.000Z',
    ...overrides
  };
}

describe('图事件 SSE · 地址与解析', () => {
  it('首次连接不带 since_seq，重连游标 > 0 时附带', () => {
    expect(characterGraphEventsUrl(workId, viewId)).toBe(
      `/api/v1/works/${workId}/character-views/${viewId}/events`
    );
    expect(characterGraphEventsUrl(workId, viewId, 0)).not.toContain('since_seq');
    expect(characterGraphEventsUrl(workId, viewId, 12)).toContain('?since_seq=12');
    expect(characterGraphEventsUrl(workId, viewId, 12.9)).toContain('since_seq=12');
  });

  it('解析合法帧；坏 JSON / 字段缺失 / 类型或 id 不一致均丢弃', () => {
    const event = sseEvent(7, 'node_upsert', { character_id: characterId });
    expect(parseCharacterGraphEvent('node_upsert', '7', JSON.stringify(event))?.seq).toBe(7);
    // snapshot 的 id 是 snapshot:<view>:<seq> 复合串，不参与数字校验
    const snapshot = sseEvent(9, 'snapshot');
    expect(parseCharacterGraphEvent('snapshot', 'snapshot:view:9', JSON.stringify(snapshot))?.type).toBe('snapshot');

    expect(parseCharacterGraphEvent('node_upsert', '7', '{')).toBeNull();
    expect(parseCharacterGraphEvent('node_upsert', '7', JSON.stringify({ seq: 7 }))).toBeNull();
    expect(parseCharacterGraphEvent('node_remove', '7', JSON.stringify(event))).toBeNull();
    expect(parseCharacterGraphEvent('node_upsert', '8', JSON.stringify(event))).toBeNull();
  });

  it('契约事件归一为现有领域事件；snapshot/resync 与缺 character_id 的坏帧返回 null', () => {
    expect(toNormalizedGraphEvent(sseEvent(3, 'node_upsert', { character_id: characterId }), workId)).toEqual({
      type: 'node_upsert',
      characterId,
      workId
    });
    expect(toNormalizedGraphEvent(sseEvent(4, 'edge_rebuild'), workId)).toEqual({
      type: 'edge_rebuild',
      workId
    });
    expect(toNormalizedGraphEvent(sseEvent(5, 'snapshot'), workId)).toBeNull();
    expect(toNormalizedGraphEvent(sseEvent(6, 'node_remove'), workId)).toBeNull();
  });
});

describe('图事件 SSE · 订阅生命周期', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('带 credentials 建连，注册全部具名帧并派生 open/error/closed 状态', () => {
    expect(CHARACTER_GRAPH_EVENT_TYPES).toHaveLength(7);
    const events: CharacterGraphSseEvent[] = [];
    const states: string[] = [];
    const errors: number[] = [];
    const stream = subscribeCharacterGraphEvents(workId, viewId, {
      sinceSeq: 4,
      onEvent: (event) => events.push(event),
      onStateChange: (state) => states.push(state),
      onError: () => errors.push(1)
    });
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toContain('since_seq=4');
    expect(source.withCredentials).toBe(true);

    source.open();
    source.emit('node_upsert', sseEvent(5, 'node_upsert', { character_id: characterId }), 5);
    source.error();

    expect(states).toEqual(['open', 'connecting']);
    expect(errors).toHaveLength(1);
    expect(events.map((event) => event.seq)).toEqual([5]);

    stream.close();
    expect(source.closed).toBe(true);
    expect(stream.getState()).toBe('closed');
    expect(states.at(-1)).toBe('closed');
  });
});
