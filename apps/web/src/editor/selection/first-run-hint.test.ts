import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMAND_DURATION,
  DURATION_TIER_LABELS,
  SELECTION_HINT_KEY,
  durationTierForMs,
  formatDurationHint,
  markSelectionHintSeen,
  medianDuration,
  resolveDurationTier,
  shouldShowSelectionHint,
  type HintStorage,
} from './first-run-hint';

// ───────────── M3c-14 T06：首次提示只一次、耗时档位与历史 P50（SEL-09/SEL-10） ─────────────

function storage(seed: Record<string, string> = {}): HintStorage & { data: Record<string, string> } {
  const data = { ...seed };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => { data[key] = value; },
  };
}

describe('首次提示（SEL-09）', () => {
  it('未标记时展示一次，写入标记后不再展示', () => {
    const store = storage();
    expect(shouldShowSelectionHint(store)).toBe(true);
    markSelectionHintSeen(store);
    expect(store.data[SELECTION_HINT_KEY]).toBe('1');
    expect(shouldShowSelectionHint(store)).toBe(false);
    // 幂等：重复写入不改变结果
    markSelectionHintSeen(store);
    expect(shouldShowSelectionHint(store)).toBe(false);
  });

  it('存储不可用时保守不展示（不打扰）', () => {
    expect(shouldShowSelectionHint(undefined)).toBe(typeof localStorage === 'undefined' ? false : true);
  });
});

describe('耗时档位（O4：短 <5s、中 5–20s、长 >20s）', () => {
  it('按毫秒映射档位，边界归入较长一档', () => {
    expect(durationTierForMs(0)).toBe('short');
    expect(durationTierForMs(4999)).toBe('short');
    expect(durationTierForMs(5000)).toBe('medium');
    expect(durationTierForMs(20_000)).toBe('medium');
    expect(durationTierForMs(20_001)).toBe('long');
  });

  it('档位文案与标签表一致', () => {
    for (const tier of ['short', 'medium', 'long'] as const) {
      expect(formatDurationHint(tier)).toBe(DURATION_TIER_LABELS[tier]);
    }
  });

  it('历史 P50：奇数取中位、偶数取均值、空历史为 null', () => {
    expect(medianDuration([])).toBeNull();
    expect(medianDuration([3000])).toBe(3000);
    expect(medianDuration([3000, 9000, 6000])).toBe(6000);
    expect(medianDuration([2000, 4000])).toBe(3000);
    expect(medianDuration([Number.NaN, -1])).toBeNull();
  });

  it('有历史按 P50，无历史按命令默认档（无默认档返回 undefined）', () => {
    expect(resolveDurationTier('ai.polish', [3000])).toBe('short');
    expect(resolveDurationTier('ai.polish')).toBe('medium');
    expect(resolveDurationTier('ai.expand')).toBe('long');
    expect(resolveDurationTier('edit.copy')).toBeUndefined();
    expect(DEFAULT_COMMAND_DURATION['selection.tone']).toBe('medium');
  });
});
