// M-Ed-4 T04：联动总线单测。
// 覆盖：150ms 防抖合并、clear 立即清空并取消防抖、订阅/退订、单例、失败不阻断。

import { describe, expect, it, vi } from 'vitest';
import {
  createLinkageBus,
  LINKAGE_DEBOUNCE_MS,
  resetLinkageBusForTest,
  getLinkageBus
} from './linkage-bus';
import { LINKAGE_SELECTION_CLEAR, LINKAGE_SELECTION_CONTEXT, type SelectionContext } from './types';

function ctx(overrides: Partial<SelectionContext> = {}): SelectionContext {
  return {
    type: 'name',
    text: '林晚',
    from: 1,
    to: 3,
    chapterId: 'ch-1',
    ...overrides
  };
}

/** 假时钟：手动推进 + 定时器表，避免真实 setTimeout */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { fn: () => void; due: number }>();
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.due <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    setT: (fn: () => void, ms: number) => {
      const id = ++seq;
      timers.set(id, { fn, due: now + ms });
      return id;
    },
    clearT: (id: number) => {
      timers.delete(id);
    }
  };
}

describe('createLinkageBus', () => {
  it('150ms 防抖：多次 emit 只广播最后一次（尾沿）', () => {
    const clock = fakeClock();
    const bus = createLinkageBus({
      debounceMs: LINKAGE_DEBOUNCE_MS,
      now: clock.now,
      setTimeoutFn: clock.setT,
      clearTimeoutFn: clock.clearT
    });
    const events: string[] = [];
    bus.subscribe((e) => events.push(e.type));

    bus.emitSelectionContext(ctx({ text: '第一段' }));
    bus.emitSelectionContext(ctx({ text: '第二段' }));
    bus.emitSelectionContext(ctx({ text: '最终段' }));
    expect(events).toEqual([]); // 防抖中不立即广播
    expect(bus.hasPending()).toBe(true);

    clock.advance(LINKAGE_DEBOUNCE_MS);
    expect(events).toEqual([LINKAGE_SELECTION_CONTEXT]);
    expect(bus.hasPending()).toBe(false);
  });

  it('clear 立即广播并取消待发防抖', () => {
    const clock = fakeClock();
    const bus = createLinkageBus({
      debounceMs: 150,
      now: clock.now,
      setTimeoutFn: clock.setT,
      clearTimeoutFn: clock.clearT
    });
    const events: string[] = [];
    bus.subscribe((e) => events.push(e.type));

    bus.emitSelectionContext(ctx());
    expect(bus.hasPending()).toBe(true);
    bus.emitSelectionClear();
    expect(events).toEqual([LINKAGE_SELECTION_CLEAR]);
    expect(bus.hasPending()).toBe(false);

    clock.advance(150);
    expect(events).toEqual([LINKAGE_SELECTION_CLEAR]); // 防抖已被取消，不再补发 context
  });

  it('退订后不再收到事件', () => {
    const clock = fakeClock();
    const bus = createLinkageBus({
      debounceMs: 0,
      now: clock.now,
      setTimeoutFn: clock.setT,
      clearTimeoutFn: clock.clearT
    });
    const events: string[] = [];
    const off = bus.subscribe((e) => events.push(e.type));
    off();
    bus.emitSelectionContext(ctx());
    clock.advance(0);
    expect(events).toEqual([]);
  });

  it('订阅者抛错不阻断其它订阅者', () => {
    const clock = fakeClock();
    const bus = createLinkageBus({
      debounceMs: 0,
      now: clock.now,
      setTimeoutFn: clock.setT,
      clearTimeoutFn: clock.clearT
    });
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events: string[] = [];
    bus.subscribe(() => { throw new Error('boom'); });
    bus.subscribe((e) => events.push(e.type));
    bus.emitSelectionContext(ctx());
    clock.advance(0);
    expect(events).toEqual([LINKAGE_SELECTION_CONTEXT]);
    spy.mockRestore();
  });

  it('dispose 清空待发防抖与订阅者', () => {
    const clock = fakeClock();
    const bus = createLinkageBus({
      debounceMs: 150,
      now: clock.now,
      setTimeoutFn: clock.setT,
      clearTimeoutFn: clock.clearT
    });
    const events: string[] = [];
    bus.subscribe((e) => events.push(e.type));
    bus.emitSelectionContext(ctx());
    bus.dispose();
    clock.advance(150);
    expect(events).toEqual([]);
  });
});

describe('单例', () => {
  it('getLinkageBus 返回同一实例', () => {
    resetLinkageBusForTest();
    const a = getLinkageBus();
    const b = getLinkageBus();
    expect(a).toBe(b);
    resetLinkageBusForTest();
  });
});
