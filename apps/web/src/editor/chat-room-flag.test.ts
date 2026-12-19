import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_FLAGS, readAllFeatureFlags, readFeatureFlag, type FlagStorage } from './feature-flags';

const storage = (entries: Record<string, string>): FlagStorage => ({
  getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null)
});

// F6 聊天室开关（默认关闭；关闭时剧情工作区入口不渲染，也不请求 chat-rooms）
describe('F6 chat room feature flag', () => {
  it('默认关闭，未登记时按关闭处理', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.chatRoom']).toBe(false);
    expect(readFeatureFlag('plot.chatRoom', storage({}))).toBe(false);
  });

  it('显式开启后 readAll 快照同步为 true，且不影响其他剧情开关', () => {
    const all = readAllFeatureFlags(storage({ 'plot.chatRoom': '1' }));
    expect(all['plot.chatRoom']).toBe(true);
    expect(all['plot.foreshadow']).toBe(false);
    expect(all['plot.timeline']).toBe(false);
  });
});
