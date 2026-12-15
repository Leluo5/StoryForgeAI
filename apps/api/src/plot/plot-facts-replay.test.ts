import { describe, expect, it } from 'vitest';
import {
  buildFactEventOrder,
  deriveKnowledgeState,
  type ReplayEvent
} from './plot-facts-replay';

// T06 事件重放纯函数单测（设计 §4.3 / §6.1）。
// 核心：按「卷序→章序」排序事件；同一章内先知识事件后 use；
// character_use 不改状态；reader_learn 与角色状态独立；缺章序事件不参与跨章判断。

const FACT = 'fact-1';
const CH1 = 'ch-1';
const CH2 = 'ch-2';
const CH3 = 'ch-3';
const C_ALICE = 'alice';
const C_BOB = 'bob';

function order(chapters: string[]): Map<string, number> {
  return new Map(chapters.map((id, i) => [id, i]));
}

function ev(overrides: Partial<ReplayEvent> & { event_type: string }): ReplayEvent {
  return {
    id: overrides.id ?? `${overrides.event_type}-${Math.random().toString(36).slice(2)}`,
    fact_id: FACT,
    chapter_id: CH1,
    character_id: C_ALICE,
    created_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

describe('buildFactEventOrder（事件按章序排序）', () => {
  it('按卷序→章序升序排列，无章序的事件排在末尾', () => {
    const events = [
      ev({ id: 'e1', chapter_id: CH2, event_type: 'reader_learn' }),
      ev({ id: 'e2', chapter_id: CH1, event_type: 'character_learn' }),
      ev({ id: 'e3', chapter_id: CH3, event_type: 'character_use' }),
      ev({ id: 'e4', chapter_id: 'unknown-ch', event_type: 'character_learn' })
    ];
    const sorted = buildFactEventOrder(events, order([CH1, CH2, CH3]));
    expect(sorted.map((e) => e.id)).toEqual(['e2', 'e1', 'e3', 'e4']);
  });

  it('同一章内知识事件先于 use，reader_learn 与角色事件同属知识阶段', () => {
    const events = [
      ev({ id: 'use', chapter_id: CH1, event_type: 'character_use' }),
      ev({ id: 'learn', chapter_id: CH1, event_type: 'character_learn' }),
      ev({ id: 'reader', chapter_id: CH1, event_type: 'reader_learn' })
    ];
    const sorted = buildFactEventOrder(events, order([CH1]));
    expect(sorted.map((e) => e.id)).toEqual(['learn', 'reader', 'use']);
  });
});

describe('deriveKnowledgeState（事件重放推导知识状态）', () => {
  it('无事件 → unaware', () => {
    expect(deriveKnowledgeState([], C_ALICE)).toBe('unaware');
  });

  it('character_learn → knows；character_forget → unaware；character_false_belief → false_belief', () => {
    const events = [
      ev({ event_type: 'character_learn', character_id: C_ALICE }),
      ev({ event_type: 'character_forget', character_id: C_ALICE }),
      ev({ event_type: 'character_false_belief', character_id: C_ALICE }),
      ev({ event_type: 'character_learn', character_id: C_ALICE })
    ];
    expect(deriveKnowledgeState(events, C_ALICE)).toBe('knows');
  });

  it('character_use 不改变状态', () => {
    const events = [
      ev({ event_type: 'character_use', character_id: C_ALICE }),
      ev({ event_type: 'character_use', character_id: C_ALICE })
    ];
    expect(deriveKnowledgeState(events, C_ALICE)).toBe('unaware');
  });

  it('reader_learn 与角色状态独立：reader 事件不改变角色状态', () => {
    const events = [
      ev({ event_type: 'reader_learn', character_id: null })
    ];
    expect(deriveKnowledgeState(events, C_ALICE)).toBe('unaware');
  });

  it('同一章先 learn 后 use（use 不覆盖状态）；先 use 后 learn 则最终 knows', () => {
    // 同章 learn 在 use 前（排序后）：状态应为 knows
    const sorted = buildFactEventOrder(
      [ev({ event_type: 'character_use' }), ev({ event_type: 'character_learn' })],
      order([CH1])
    );
    expect(deriveKnowledgeState(sorted, C_ALICE)).toBe('knows');
  });

  it('最后状态为 false_belief 且无后续 learn → false_belief（F-04 触发条件）', () => {
    const events = [
      ev({ event_type: 'character_false_belief' })
    ];
    expect(deriveKnowledgeState(events, C_ALICE)).toBe('false_belief');
  });
});

describe('重放到指定章节（矩阵截断）', () => {
  it('截断到目标章：目标章及之前的事件参与，之后的不参与', () => {
    const events = [
      ev({ id: 'e1', chapter_id: CH1, event_type: 'character_learn' }),
      ev({ id: 'e2', chapter_id: CH2, event_type: 'character_forget' }),
      ev({ id: 'e3', chapter_id: CH3, event_type: 'character_learn' })
    ];
    const sorted = buildFactEventOrder(events, order([CH1, CH2, CH3]));
    const truncated = sorted.filter((e) => (order([CH1, CH2, CH3]).get(e.chapter_id) ?? -1) <= 1);
    expect(deriveKnowledgeState(truncated, C_ALICE)).toBe('unaware'); // CH2 已 forget
    const truncated2 = sorted.filter((e) => (order([CH1, CH2, CH3]).get(e.chapter_id) ?? -1) <= 2);
    expect(deriveKnowledgeState(truncated2, C_ALICE)).toBe('knows'); // CH3 已 learn
  });

  it('reader_learn 截断：目标章前已知 reader，目标章后仍未知', () => {
    const events = [
      ev({ id: 'r1', chapter_id: CH1, event_type: 'reader_learn', character_id: null }),
      ev({ id: 'r2', chapter_id: CH2, event_type: 'reader_learn', character_id: null })
    ];
    const ord = order([CH1, CH2]);
    const sorted = buildFactEventOrder(events, ord);
    const truncated = sorted.filter((e) => (ord.get(e.chapter_id) ?? -1) <= 0);
    expect(truncated.some((e) => e.event_type === 'reader_learn')).toBe(true);
  });
});
