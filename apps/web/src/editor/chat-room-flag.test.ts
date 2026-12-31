import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FEATURE_FLAGS,
  readAllFeatureFlags,
  readFeatureFlag,
  setServerFeatureFlagSnapshot,
  type FlagStorage
} from './feature-flags';

const storage = (entries: Record<string, string>): FlagStorage => ({
  getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null)
});

// F6 聊天室开关（默认关闭；关闭时剧情工作区入口不渲染，也不请求 chat-rooms）
describe('F6 chat room feature flag', () => {
  afterEach(() => {
    setServerFeatureFlagSnapshot(null);
  });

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

  // 剧情 T1.3 / F-06（D-1=A 开关成对）：plot.chatRoom 成对为服务端 dual 键 PLOT_CHAT_ROOM，服务端快照优先于本机值——
  // 服务端关闭（默认）即无入口、零请求，本机 '1' 不能越过服务端门禁；服务端开启时本机未登记也读作开启
  it('服务端快照优先：快照关闭时本机 1 仍读作关闭，快照开启时读作开启', () => {
    setServerFeatureFlagSnapshot({ 'plot.chatRoom': false });
    expect(readFeatureFlag('plot.chatRoom', storage({ 'plot.chatRoom': '1' }))).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.chatRoom': '1' }))['plot.chatRoom']).toBe(false);

    setServerFeatureFlagSnapshot({ 'plot.chatRoom': true });
    expect(readFeatureFlag('plot.chatRoom', storage({}))).toBe(true);
    expect(readFeatureFlag('plot.chatRoom', storage({ 'plot.chatRoom': '0' }))).toBe(true);
  });
});
