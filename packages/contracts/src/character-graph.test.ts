import { describe, expect, it } from 'vitest';
import {
  characterGraphChangeEventSchema,
  characterGraphChangeEventTypeSchema,
  characterGraphEventTypeSchema,
  characterGraphEventsQuerySchema
} from './character-graph';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const VIEW_ID = '22222222-2222-4222-8222-222222222222';
const CHARACTER_ID = '33333333-3333-4333-8333-333333333333';
const RELATION_ID = '44444444-4444-4444-8444-444444444444';

function baseEvent(overrides: Record<string, unknown> = {}) {
  return {
    event_id: `${WORK_ID}:1`,
    seq: 1,
    work_id: WORK_ID,
    view_id: null,
    type: 'node_upsert',
    payload: { character_id: CHARACTER_ID, source: 'character' },
    at: '2026-12-22T03:00:00.000Z',
    ...overrides
  };
}

// P1-10：GraphChangeEvent 契约与前端归一字段对齐
describe('characterGraphChangeEventTypeSchema', () => {
  it('领域类型与前端 character-realtime.ts 的五类事件逐字一致', () => {
    expect(characterGraphChangeEventTypeSchema.options).toEqual([
      'node_upsert',
      'node_remove',
      'edge_upsert',
      'edge_rebuild',
      'alias_change'
    ]);
  });

  it('传输层另有 snapshot / resync，且不被领域枚举接受', () => {
    expect(characterGraphEventTypeSchema.options).toContain('snapshot');
    expect(characterGraphEventTypeSchema.options).toContain('resync');
    expect(() => characterGraphChangeEventTypeSchema.parse('snapshot')).toThrow();
  });
});

describe('characterGraphChangeEventSchema', () => {
  it('接受作品级广播（view_id=null）与视图级事件（view_id=uuid）', () => {
    expect(characterGraphChangeEventSchema.parse(baseEvent()).view_id).toBeNull();
    expect(characterGraphChangeEventSchema.parse(baseEvent({ view_id: VIEW_ID })).view_id).toBe(VIEW_ID);
  });

  it('接受 edge_upsert 携带源角色与关系 id', () => {
    const parsed = characterGraphChangeEventSchema.parse(
      baseEvent({
        type: 'edge_upsert',
        payload: { character_id: CHARACTER_ID, relation_id: RELATION_ID, source: 'relation' }
      })
    );
    expect(parsed.payload.relation_id).toBe(RELATION_ID);
  });

  it('接受 snapshot / resync 帧（same data shape）', () => {
    expect(characterGraphChangeEventSchema.parse(baseEvent({ type: 'snapshot', payload: {} })).type)
      .toBe('snapshot');
    expect(
      characterGraphChangeEventSchema.parse(
        baseEvent({ type: 'resync', payload: { reason: 'replay_window_exceeded' } })
      ).type
    ).toBe('resync');
  });

  it('拒绝未知事件类型、非正 seq、非 uuid work_id 与非法 payload 字段', () => {
    expect(() => characterGraphChangeEventSchema.parse(baseEvent({ type: 'graph_updated' }))).toThrow();
    expect(() => characterGraphChangeEventSchema.parse(baseEvent({ seq: 0 }))).toThrow();
    expect(() => characterGraphChangeEventSchema.parse(baseEvent({ work_id: 'not-uuid' }))).toThrow();
    expect(() =>
      characterGraphChangeEventSchema.parse(baseEvent({ payload: { character_id: 'not-uuid' } }))
    ).toThrow();
  });

  it('event_id 长度上限 160（work uuid + 分隔符 + seq 的稳定形态）', () => {
    expect(() =>
      characterGraphChangeEventSchema.parse(baseEvent({ event_id: 'x'.repeat(161) }))
    ).toThrow();
    expect(characterGraphChangeEventSchema.parse(baseEvent({ event_id: 'x'.repeat(160) })).event_id)
      .toHaveLength(160);
  });
});

describe('characterGraphEventsQuerySchema', () => {
  it('since_seq 可缺省，字符串数字会被 coerce 成整数', () => {
    expect(characterGraphEventsQuerySchema.parse({})).toEqual({});
    expect(characterGraphEventsQuerySchema.parse({ since_seq: '12' }).since_seq).toBe(12);
  });

  it('拒绝负数 / 小数 / 非数字', () => {
    expect(() => characterGraphEventsQuerySchema.parse({ since_seq: '-1' })).toThrow();
    expect(() => characterGraphEventsQuerySchema.parse({ since_seq: '1.5' })).toThrow();
    expect(() => characterGraphEventsQuerySchema.parse({ since_seq: 'abc' })).toThrow();
  });
});
