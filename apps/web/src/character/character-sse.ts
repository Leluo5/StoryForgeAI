// ============================================================================
// 角色版图 · 图事件 SSE 传输层（P1-10 后端已交付：#117）
// 端点：GET /api/v1/works/:workId/character-views/:viewId/events
// 帧：event: <type> / id: <seq> / data: <CharacterGraphChangeEvent JSON>
//
// 仅负责「连接 + 解析 + 状态」，不做业务合并：
// - 领域帧（node_upsert / node_remove / edge_upsert / edge_rebuild / alias_change）
//   交给 character-workspace 归一为 CharacterGraphChangeEvent 并按 seq 去重；
// - 传输帧 snapshot（连接基线）与 resync（重放窗口失效）由上层重拉 board；
// - 断线重连：EventSource 自动携带 Last-Event-ID；手动重连用 ?since_seq=lastSeq。
// ============================================================================

import {
  characterGraphChangeEventSchema,
  type CharacterGraphChangeEvent as CharacterGraphSseEvent,
  type CharacterGraphEventType
} from '@storyforge/contracts';
import type { CharacterGraphChangeEvent } from './character-realtime';

const root = '/api/v1/works';
const part = encodeURIComponent;

/** 后端会为每个类型发具名帧，必须逐一注册（onmessage 只收无 event 名的帧） */
export const CHARACTER_GRAPH_EVENT_TYPES: CharacterGraphEventType[] = [
  'node_upsert',
  'node_remove',
  'edge_upsert',
  'edge_rebuild',
  'alias_change',
  'snapshot',
  'resync'
];

export type CharacterGraphStreamState = 'connecting' | 'open' | 'closed';

export interface CharacterGraphEventStream {
  close: () => void;
  getState: () => CharacterGraphStreamState;
}

export interface SubscribeCharacterGraphOptions {
  /** 断线/重连补齐游标；0 或缺省表示从连接基线开始 */
  sinceSeq?: number;
  onEvent: (event: CharacterGraphSseEvent) => void;
  onStateChange?: (state: CharacterGraphStreamState) => void;
  /** 连接错误（EventSource 内置重试前回调；上层累计失败次数决定是否回落轮询） */
  onError?: () => void;
}

/** 构造 SSE 地址；sinceSeq 只在 > 0 时附带，避免首次连接无谓重放 */
export function characterGraphEventsUrl(workId: string, viewId: string, sinceSeq?: number): string {
  const query = new URLSearchParams();
  if (typeof sinceSeq === 'number' && Number.isFinite(sinceSeq) && sinceSeq > 0) {
    query.set('since_seq', String(Math.floor(sinceSeq)));
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return `${root}/${part(workId)}/character-views/${part(viewId)}/events${suffix}`;
}

/** 解析 SSE data；字段以 packages/contracts/character-graph.ts 为准 */
export function parseCharacterGraphEvent(
  rawType: string | null,
  rawId: string | null,
  data: string
): CharacterGraphSseEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    return null;
  }
  const result = characterGraphChangeEventSchema.safeParse(parsed);
  if (!result.success) return null;
  // 帧类型与 data.type 不一致视为坏帧（防止代理/多路复用串帧）
  if (rawType !== null && rawType !== '' && rawType !== result.data.type) return null;
  // id 帧与 seq 不一致时以 data.seq 为准；仅做数字格式校验
  if (rawId !== null && rawId !== '' && !rawId.includes(':')) {
    const frameSeq = Number(rawId);
    if (!Number.isFinite(frameSeq) || frameSeq !== result.data.seq) return null;
  }
  return result.data;
}

/** 契约事件 → 前端归一事件（与 character-realtime.ts 的合并口径一致） */
export function toNormalizedGraphEvent(
  event: CharacterGraphSseEvent,
  workId: string
): CharacterGraphChangeEvent | null {
  if (event.type === 'snapshot' || event.type === 'resync') return null;
  if (event.type === 'edge_rebuild') return { type: 'edge_rebuild', workId };
  const characterId = event.payload.character_id;
  if (!characterId) return null;
  return { type: event.type, characterId, workId };
}

/**
 * 建立图事件 SSE 订阅。
 * - 同源开发走 vite 代理、生产同域，均带 cookie；
 * - 关闭后忽略迟到事件与状态回调，避免「切视图后旧连接写回」。
 */
export function subscribeCharacterGraphEvents(
  workId: string,
  viewId: string,
  options: SubscribeCharacterGraphOptions
): CharacterGraphEventStream {
  const source = new EventSource(characterGraphEventsUrl(workId, viewId, options.sinceSeq), {
    withCredentials: true
  });
  let closed = false;
  let state: CharacterGraphStreamState = 'connecting';

  function setState(next: CharacterGraphStreamState): void {
    if (closed || state === next) return;
    state = next;
    options.onStateChange?.(next);
  }

  function dispatch(rawType: string | null, message: MessageEvent<string>): void {
    if (closed) return;
    const event = parseCharacterGraphEvent(rawType, message.lastEventId || null, message.data);
    if (event) options.onEvent(event);
  }

  source.onopen = () => setState('open');
  source.onerror = () => {
    if (closed) return;
    setState('connecting');
    options.onError?.();
  };
  source.onmessage = (message) => dispatch(null, message);
  for (const type of CHARACTER_GRAPH_EVENT_TYPES) {
    source.addEventListener(type, (message) => {
      dispatch(type, message as MessageEvent<string>);
    });
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      state = 'closed';
      source.close();
      options.onStateChange?.('closed');
    },
    getState: () => state
  };
}
