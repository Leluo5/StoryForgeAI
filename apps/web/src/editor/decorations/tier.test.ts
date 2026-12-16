import { describe, expect, it } from 'vitest';
import { DECORATION_CONFIG } from './config';
import {
  initialTierState,
  isAutoTierWarmup,
  planForTier,
  reduceTier,
  type DecorationTierEvent,
  type DecorationTierState
} from './tier';

function run(events: readonly DecorationTierEvent[], from: DecorationTierState = initialTierState()): DecorationTierState {
  return events.reduce((state, event) => reduceTier(state, event), from);
}

const okSample: DecorationTierEvent = { type: 'buildSample', buildMs: 5, fps: 60, elapsedMs: 1000 };
const slowFrame = (n: number): DecorationTierEvent => ({
  type: 'buildSample',
  buildMs: n,
  fps: 60,
  elapsedMs: 1000
});
const lowFps = (fps: number): DecorationTierEvent => ({
  type: 'buildSample',
  buildMs: 5,
  fps,
  elapsedMs: 1000
});

describe('planForTier', () => {
  it('L0 allows all priorities with the widget budget', () => {
    const plan = planForTier('L0');
    expect(plan.tier).toBe('L0');
    expect(plan.widgetBudget).toBe(DECORATION_CONFIG.maxWidgetsPerFrame);
    expect(plan.allowedWidgetPriorities).toEqual(['P0', 'P1', 'P2', 'P3']);
    expect(plan.hideAll).toBe(false);
  });

  it('L1 restricts widgets to P0/P1', () => {
    const plan = planForTier('L1');
    expect(plan.allowedWidgetPriorities).toEqual(['P0', 'P1']);
    expect(plan.hideAll).toBe(false);
  });

  it('L2 restricts widgets to P0 only', () => {
    const plan = planForTier('L2');
    expect(plan.allowedWidgetPriorities).toEqual(['P0']);
    expect(plan.hideAll).toBe(false);
  });

  it('L3 hides all decorations', () => {
    const plan = planForTier('L3');
    expect(plan.widgetBudget).toBe(0);
    expect(plan.allowedWidgetPriorities).toEqual([]);
    expect(plan.hideAll).toBe(true);
  });
});

describe('reduceTier threshold', () => {
  it('stays at L0 at the boundary (30000 chars / 800 anchors)', () => {
    const state = run([
      { type: 'threshold', docChars: 30_000, anchorCount: 800 }
    ]);
    expect(state.tier).toBe('L0');
  });

  it('drops to L1 past the boundary (30001 chars)', () => {
    const state = run([
      { type: 'threshold', docChars: 30_001, anchorCount: 100 }
    ]);
    expect(state.tier).toBe('L1');
  });

  it('drops to L1 past the boundary (801 anchors)', () => {
    const state = run([
      { type: 'threshold', docChars: 100, anchorCount: 801 }
    ]);
    expect(state.tier).toBe('L1');
  });
});

describe('reduceTier build/fps', () => {
  it('drops to L2 after l2ConsecutiveFrames slow frames', () => {
    const slow = Array.from({ length: DECORATION_CONFIG.l2ConsecutiveFrames }, () => slowFrame(25));
    const state = run([...slow]);
    expect(state.tier).toBe('L2');
  });

  it('does not drop with fewer than l2ConsecutiveFrames slow frames', () => {
    const state = run([slowFrame(25), slowFrame(25)]);
    expect(state.tier).toBe('L0');
  });

  it('drops to L2 when FPS is below l2Fps', () => {
    const state = run([lowFps(DECORATION_CONFIG.l2Fps - 1)]);
    expect(state.tier).toBe('L2');
  });

  it('keeps L2 and recovers to L1 after l2RecoverMs without anomalies', () => {
    const start: DecorationTierState = { ...initialTierState(), tier: 'L2' };
    // 一次异常确认 L2 处于活跃状态，再累计无异常达到 l2RecoverMs
    const state = run(
      [
        { type: 'buildSample', buildMs: 25, fps: 60, elapsedMs: 0 },
        ...Array.from({ length: 61 }, () => okSample)
      ],
      start
    );
    expect(state.tier).toBe('L1');
  });

  it('resets recovery timer on an anomaly while in L2', () => {
    const start: DecorationTierState = { ...initialTierState(), tier: 'L2', l2CleanMs: 50_000 };
    const state = run([slowFrame(25)], start);
    expect(state.tier).toBe('L2');
    expect(state.l2CleanMs).toBe(0);
  });

  it('escalates to L3 after l3AutoMs in L2', () => {
    const start: DecorationTierState = { ...initialTierState(), tier: 'L2' };
    const state = run(
      Array.from({ length: 4 }, () => ({ type: 'tick' as const, elapsedMs: DECORATION_CONFIG.l3AutoMs / 2 })),
      start
    );
    expect(state.tier).toBe('L3');
  });
});

describe('reduceTier manual & lock', () => {
  it('manualSet to L3 from L0/L1', () => {
    expect(run([{ type: 'manualSet', tier: 'L3' }]).tier).toBe('L3');
    expect(run([{ type: 'manualSet', tier: 'L3' }]).manualLocked).toBe(true);
  });

  it('restore returns to L0 and unlocks', () => {
    const locked = run([{ type: 'manualSet', tier: 'L3' }]);
    const state = run([{ type: 'restore' }], locked);
    expect(state.tier).toBe('L0');
    expect(state.manualLocked).toBe(false);
  });

  it('manual lock blocks automatic downgrade past L0', () => {
    const locked = run([{ type: 'manualSet', tier: 'L0' }]);
    const state = run([{ type: 'threshold', docChars: 99_999, anchorCount: 9999 }], locked);
    expect(state.tier).toBe('L0');
  });

  it('manual lock blocks slow-frame downgrade', () => {
    const locked = run([{ type: 'manualSet', tier: 'L0' }]);
    const state = run([slowFrame(25), slowFrame(25), slowFrame(25)], locked);
    expect(state.tier).toBe('L0');
  });

  it('hard floor FPS breaks the manual lock and forces L2', () => {
    const locked = run([{ type: 'manualSet', tier: 'L0' }]);
    const state = run([lowFps(DECORATION_CONFIG.fpsHardFloor - 1)], locked);
    expect(state.tier).toBe('L2');
  });

  it('FPS between hard floor and l2Fps still drops to L2 when not locked', () => {
    const state = run([lowFps(20)]);
    expect(state.tier).toBe('L2');
  });
});

describe('isAutoTierWarmup', () => {
  it('挂载后的预热窗口内为 true，窗口结束后为 false', () => {
    expect(isAutoTierWarmup(0)).toBe(true);
    expect(isAutoTierWarmup(DECORATION_CONFIG.autoTierWarmupMs - 1)).toBe(true);
    expect(isAutoTierWarmup(DECORATION_CONFIG.autoTierWarmupMs)).toBe(false);
    expect(isAutoTierWarmup(60_000)).toBe(false);
  });
});
