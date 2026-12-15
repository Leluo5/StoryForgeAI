import { describe, expect, it } from 'vitest';
import { buildFactEventOrder, type ReplayEvent } from './plot-facts-replay';
import { buildFactCheckupSummary, runFactCheckup, type FactCheckupFact } from './plot-facts-checkup';

// T06 信息差体检纯函数单测（设计 §6.2，验收 I-03 / I-04 / I-05 / I-12 / I-10 / I-11）。
// F-01 角色使用未知事实（error）/ F-02 读者早于计划揭示（warning）/
// F-03 事实从未向读者揭示（info）/ F-04 角色误信未纠正（info）/ F-05 戏剧反讽（info）。

const FACT = 'fact-1';
const FACT_ARCHIVED = 'fact-archived';
const REVEAL_CH = 'ch-reveal';
const CH = (n: number) => `ch-${n}`;
const C_ALICE = 'alice';
const C_BOB = 'bob';

let seq = 0;
function ev(overrides: Partial<ReplayEvent> & { event_type: string; chapter_id: string }): ReplayEvent {
  seq += 1;
  return {
    id: `e${seq}`,
    fact_id: FACT,
    character_id: C_ALICE,
    created_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  } as ReplayEvent;
}

function fact(overrides: Partial<FactCheckupFact> = {}): FactCheckupFact {
  return { id: FACT, status: 'active', planned_reveal_chapter_id: null, ...overrides };
}

/** 章序映射：按章节数组下标作为章序（与服务层 chapter-order 口径一致） */
function chapterOrder(chapters: string[]): Map<string, number> {
  return new Map(chapters.map((id, i) => [id, i]));
}

/** 排序后的事件（服务层传入的是原始事件，本函数仅用于测试侧核对排序结果） */
function ordered(events: ReplayEvent[], chapters: string[]): ReplayEvent[] {
  return buildFactEventOrder(events, chapterOrder(chapters));
}

function codesOf(issues: Array<{ code: string }>): string[] {
  return issues.map((i) => i.code);
}

describe('F-01 角色使用未知事实', () => {
  it('第 3 章使用、第 5 章获知 → 报 F-01，chapter_id 指向使用章（I-03）', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_use', chapter_id: CH(3), character_id: C_ALICE }),
        ev({ event_type: 'character_learn', chapter_id: CH(5), character_id: C_ALICE })
      ],
      [CH(3), CH(5)]
    );
    const issues = runFactCheckup({
      facts: [fact()],
      eventsByFact: new Map([[FACT, events]]),
      chapterOrder: chapterOrder([CH(3), CH(5)])
    });
    const f01 = issues.filter((i) => i.code === 'F-01');
    expect(f01).toHaveLength(1);
    expect(f01[0]!.severity).toBe('error');
    expect(f01[0]!.chapter_id).toBe(CH(3));
    expect(f01[0]!.character_id).toBe(C_ALICE);
    expect(f01[0]!.knowledge_state).toBe('unaware');
  });

  it('同章先获知后使用 → 不报 F-01（I-12）', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_use', chapter_id: CH(3), character_id: C_ALICE }),
        ev({ event_type: 'character_learn', chapter_id: CH(3), character_id: C_ALICE })
      ],
      [CH(3)]
    );
    const issues = runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) });
    expect(issues.filter((i) => i.code === 'F-01')).toHaveLength(0);
  });

  it('同章先使用后获知（输入顺序颠倒）→ 仍不报 F-01（排序后知识事件先应用）', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_learn', chapter_id: CH(3), character_id: C_ALICE }),
        ev({ event_type: 'character_use', chapter_id: CH(3), character_id: C_ALICE })
      ],
      [CH(3)]
    );
    expect(
      runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) }).filter(
        (i) => i.code === 'F-01'
      )
    ).toHaveLength(0);
  });

  it('遗忘后使用 → 报 F-01，knowledge_state 为 unaware', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_learn', chapter_id: CH(1), character_id: C_ALICE }),
        ev({ event_type: 'character_forget', chapter_id: CH(2), character_id: C_ALICE }),
        ev({ event_type: 'character_use', chapter_id: CH(3), character_id: C_ALICE })
      ],
      [CH(1), CH(2), CH(3)]
    );
    const f01 = runFactCheckup({
      facts: [fact()],
      eventsByFact: new Map([[FACT, events]]),
      chapterOrder: chapterOrder([CH(1), CH(2), CH(3)])
    }).filter((i) => i.code === 'F-01');
    expect(f01).toHaveLength(1);
    expect(f01[0]!.knowledge_state).toBe('unaware');
  });

  it('误信后使用 → 报 F-01，knowledge_state 区分 false_belief 文案', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_false_belief', chapter_id: CH(1), character_id: C_ALICE }),
        ev({ event_type: 'character_use', chapter_id: CH(2), character_id: C_ALICE })
      ],
      [CH(1), CH(2)]
    );
    const f01 = runFactCheckup({
      facts: [fact()],
      eventsByFact: new Map([[FACT, events]]),
      chapterOrder: chapterOrder([CH(1), CH(2)])
    }).filter((i) => i.code === 'F-01');
    expect(f01).toHaveLength(1);
    expect(f01[0]!.knowledge_state).toBe('false_belief');
    expect(f01[0]!.message).toContain('误信');
  });
});

describe('F-02 读者早于计划揭示获知', () => {
  it('读者第 5 章获知、计划第 8 章揭示 → 报 F-02，chapter_id 指向计划揭示章（I-04）', () => {
    const events = ordered(
      [ev({ event_type: 'reader_learn', chapter_id: CH(5), character_id: null })],
      [CH(5), REVEAL_CH]
    );
    const issues = runFactCheckup({
      facts: [fact({ planned_reveal_chapter_id: REVEAL_CH })],
      eventsByFact: new Map([[FACT, events]]),
      chapterOrder: chapterOrder([CH(5), REVEAL_CH])
    });
    const f02 = issues.filter((i) => i.code === 'F-02');
    expect(f02).toHaveLength(1);
    expect(f02[0]!.severity).toBe('warning');
    expect(f02[0]!.chapter_id).toBe(REVEAL_CH);
  });

  it('读者获知章不早于计划揭示章 → 不报 F-02', () => {
    const events = ordered(
      [ev({ event_type: 'reader_learn', chapter_id: REVEAL_CH, character_id: null })],
      [CH(5), REVEAL_CH]
    );
    const issues = runFactCheckup({
      facts: [fact({ planned_reveal_chapter_id: REVEAL_CH })],
      eventsByFact: new Map([[FACT, events]])
    });
    expect(issues.filter((i) => i.code === 'F-02')).toHaveLength(0);
  });

  it('无计划揭示章节 → 不报 F-02；读者获知章缺章序 → 不参与跨章判断', () => {
    const events = ordered(
      [ev({ event_type: 'reader_learn', chapter_id: 'ch-unknown', character_id: null })],
      [REVEAL_CH]
    );
    const issues = runFactCheckup({
      facts: [fact({ planned_reveal_chapter_id: REVEAL_CH })],
      eventsByFact: new Map([[FACT, events]])
    });
    expect(issues.filter((i) => i.code === 'F-02')).toHaveLength(0);
  });
});

describe('F-03 事实从未向读者揭示', () => {
  it('active 且无 reader_learn → 报 F-03（info）；archived 不报', () => {
    const issues = runFactCheckup({
      facts: [fact({ id: FACT }), fact({ id: FACT_ARCHIVED, status: 'archived' })],
      eventsByFact: new Map([
        [FACT, []],
        [FACT_ARCHIVED, []]
      ])
    });
    const f03 = issues.filter((i) => i.code === 'F-03');
    expect(f03).toHaveLength(1);
    expect(f03[0]!.severity).toBe('info');
    expect(f03[0]!.fact_id).toBe(FACT);
  });

  it('有 reader_learn → 不报 F-03', () => {
    const events = ordered(
      [ev({ event_type: 'reader_learn', chapter_id: CH(1), character_id: null })],
      [CH(1)]
    );
    const issues = runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) });
    expect(issues.filter((i) => i.code === 'F-03')).toHaveLength(0);
  });
});

describe('F-04 角色误信未纠正', () => {
  it('最后状态 false_belief 且无后续 learn → 报 F-04', () => {
    const events = ordered(
      [ev({ event_type: 'character_false_belief', chapter_id: CH(1), character_id: C_ALICE })],
      [CH(1)]
    );
    const f04 = runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) }).filter(
      (i) => i.code === 'F-04'
    );
    expect(f04).toHaveLength(1);
    expect(f04[0]!.severity).toBe('info');
    expect(f04[0]!.character_id).toBe(C_ALICE);
  });

  it('误信后获知（最后状态 knows）→ 不报 F-04（I-10）', () => {
    const events = ordered(
      [
        ev({ event_type: 'character_false_belief', chapter_id: CH(1), character_id: C_ALICE }),
        ev({ event_type: 'character_learn', chapter_id: CH(2), character_id: C_ALICE })
      ],
      [CH(1), CH(2)]
    );
    const issues = runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) });
    expect(issues.filter((i) => i.code === 'F-04')).toHaveLength(0);
  });
});

describe('F-05 戏剧反讽与缺章序事件', () => {
  it('读者已知、角色未知 → 报 F-05（不判错，只标注）', () => {
    const events = ordered(
      [
        ev({ event_type: 'reader_learn', chapter_id: CH(1), character_id: null }),
        ev({ event_type: 'character_use', chapter_id: CH(1), character_id: C_ALICE })
      ],
      [CH(1)]
    );
    const f05 = runFactCheckup({ facts: [fact()], eventsByFact: new Map([[FACT, events]]) }).filter(
      (i) => i.code === 'F-05'
    );
    expect(f05.length).toBeGreaterThan(0);
    expect(f05[0]!.severity).toBe('info');
  });

  it('缺章序的事件不参与 F-01 / F-02 跨章判断，只上报为 F-05', () => {
    // 使用章与获知章均缺章序 → 不参与 F-01（无法判断先后），但事件本身上报 F-05
    const events = ordered(
      [
        ev({ event_type: 'character_use', chapter_id: 'ch-unknown', character_id: C_ALICE }),
        ev({ event_type: 'character_learn', chapter_id: 'ch-unknown-2', character_id: C_ALICE })
      ],
      [CH(1)]
    );
    const issues = runFactCheckup({
      facts: [fact()],
      eventsByFact: new Map([[FACT, events]]),
      chapterOrder: chapterOrder([CH(1)])
    });
    expect(issues.filter((i) => i.code === 'F-01')).toHaveLength(0);
    expect(issues.filter((i) => i.code === 'F-05').length).toBeGreaterThan(0);
  });
});

describe('buildFactCheckupSummary', () => {
  it('按严重度汇总，errors + warnings + infos = total', () => {
    const summary = buildFactCheckupSummary([
      { code: 'F-01', severity: 'error', fact_id: FACT, chapter_id: CH(1), character_id: C_ALICE, knowledge_state: 'unaware', message: 'a' },
      { code: 'F-02', severity: 'warning', fact_id: FACT, chapter_id: null, character_id: null, knowledge_state: null, message: 'b' },
      { code: 'F-03', severity: 'info', fact_id: FACT, chapter_id: null, character_id: null, knowledge_state: null, message: 'c' }
    ]);
    expect(summary).toEqual({ total: 3, errors: 1, warnings: 1, infos: 1 });
  });

  it('空问题 → 全 0', () => {
    expect(buildFactCheckupSummary([])).toEqual({ total: 0, errors: 0, warnings: 0, infos: 0 });
  });
});
