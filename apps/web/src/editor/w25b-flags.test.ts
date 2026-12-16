import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_FLAGS, readAllFeatureFlags, readFeatureFlag, type FlagStorage } from './feature-flags';

const storage = (entries: Record<string, string>): FlagStorage => ({
  getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null)
});

// W25b 三开关前端默认值与读取（技术方案 §五–§七：关闭时保持旧行为）
describe('W25b feature flags', () => {
  it('默认全部关闭', () => {
    for (const key of ['plot.anchorLifecycle', 'plot.draftTrace', 'work.backup'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readFeatureFlag(key, storage({}))).toBe(false);
    }
  });

  it('显式开启后 readAll 快照同步为 true', () => {
    const all = readAllFeatureFlags(storage({ 'plot.anchorLifecycle': '1', 'plot.draftTrace': 'on', 'work.backup': 'yes' }));
    expect(all['plot.anchorLifecycle']).toBe(true);
    expect(all['plot.draftTrace']).toBe(true);
    expect(all['work.backup']).toBe(true);
  });
});
