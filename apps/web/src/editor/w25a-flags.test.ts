import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_FLAGS, readAllFeatureFlags, readFeatureFlag, type FlagStorage } from './feature-flags';

const storage = (entries: Record<string, string>): FlagStorage => ({
  getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null)
});

// W25a 三开关前端默认值与读取（剧情强化设计 §〇：默认关闭；关闭时入口不渲染，API 404 优雅降级）
describe('W25a feature flags', () => {
  it('默认全部关闭', () => {
    for (const key of ['plot.foreshadow', 'plot.timeline', 'plot.consistency'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readFeatureFlag(key, storage({}))).toBe(false);
    }
  });

  it('显式开启后 readAll 快照同步为 true，且互不影响', () => {
    const all = readAllFeatureFlags(storage({ 'plot.foreshadow': '1' }));
    expect(all['plot.foreshadow']).toBe(true);
    expect(all['plot.timeline']).toBe(false);
    expect(all['plot.consistency']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.consistency': 'on' }))['plot.consistency']).toBe(true);
  });
});
