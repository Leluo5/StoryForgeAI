import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../config/env';
import { isPlotFeatureEnabled, PLOT_GRAY_FLAGS } from './plot-flag';

// M3c-6 五开关按作者灰度闸门单测（env.PLOT_GRAY_AUTHOR_IDS）。
// isolate:false 单进程共享 env：每个用例前重置五个开关与名单，结束后还原。

let savedFlags: Record<string, boolean>;
let savedIds: string[];

beforeEach(() => {
  savedFlags = Object.fromEntries(PLOT_GRAY_FLAGS.map((flag) => [flag, env[flag]]));
  savedIds = [...env.PLOT_GRAY_AUTHOR_IDS];
  for (const flag of PLOT_GRAY_FLAGS) env[flag] = false;
  env.PLOT_GRAY_AUTHOR_IDS = [];
});

afterEach(() => {
  for (const flag of PLOT_GRAY_FLAGS) env[flag] = savedFlags[flag]!;
  env.PLOT_GRAY_AUTHOR_IDS = savedIds;
});

describe('isPlotFeatureEnabled', () => {
  it('全局开关打开时对全部作者可用，与名单无关', () => {
    env.PLOT_CAUSAL = true;
    expect(isPlotFeatureEnabled('PLOT_CAUSAL', 'any-author')).toBe(true);
    expect(isPlotFeatureEnabled('PLOT_CAUSAL')).toBe(true);
  });

  it('全局关闭时仅名单内作者可用', () => {
    env.PLOT_GRAY_AUTHOR_IDS = ['author-a'];
    expect(isPlotFeatureEnabled('PLOT_CAUSAL', 'author-a')).toBe(true);
    expect(isPlotFeatureEnabled('PLOT_CAUSAL', 'author-b')).toBe(false);
  });

  it('名单为空时全部作者不可用（默认关闭基线）', () => {
    expect(isPlotFeatureEnabled('PLOT_CAUSAL', 'author-a')).toBe(false);
  });

  it('缺少作者 id 时全局关闭即不可用', () => {
    env.PLOT_GRAY_AUTHOR_IDS = ['author-a'];
    expect(isPlotFeatureEnabled('PLOT_CAUSAL')).toBe(false);
    expect(isPlotFeatureEnabled('PLOT_CAUSAL', null)).toBe(false);
  });

  it('五个开关共用同一份名单', () => {
    env.PLOT_GRAY_AUTHOR_IDS = ['author-a'];
    for (const flag of PLOT_GRAY_FLAGS) {
      expect(isPlotFeatureEnabled(flag, 'author-a')).toBe(true);
      expect(isPlotFeatureEnabled(flag, 'author-b')).toBe(false);
    }
  });
});
