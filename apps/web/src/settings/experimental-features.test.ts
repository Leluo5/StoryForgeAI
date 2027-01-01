import { describe, expect, it } from 'vitest';
import { RUNTIME_FLAG_BINDINGS } from '@storyforge/contracts';
import { DEFAULT_FEATURE_FLAGS, type FeatureFlagKey } from '../editor/feature-flags';
import { EXPERIMENTAL_FEATURES } from './experimental-features';

// R-2 注册表不变量：入口只能列纯前端默认关键，且范围钉死为批次 1–3 的 23 项
describe('EXPERIMENTAL_FEATURES 注册表', () => {
  const keys = EXPERIMENTAL_FEATURES.map((feature) => feature.key);

  it('恰 23 项（批次 1 十七 / 批次 2 四 / 批次 3 两），键唯一且按批次升序排列', () => {
    expect(EXPERIMENTAL_FEATURES).toHaveLength(23);
    expect(new Set(keys).size).toBe(23);
    expect(EXPERIMENTAL_FEATURES.filter((feature) => feature.batch === 1)).toHaveLength(17);
    expect(EXPERIMENTAL_FEATURES.filter((feature) => feature.batch === 2)).toHaveLength(4);
    expect(EXPERIMENTAL_FEATURES.filter((feature) => feature.batch === 3)).toHaveLength(2);
    const batches = EXPERIMENTAL_FEATURES.map((feature) => feature.batch);
    expect(batches).toEqual([...batches].sort((left, right) => left - right));
  });

  it('全部默认关，且都不是 dual 键（有服务端快照时本机值无效，列出来开了也不生效）', () => {
    const dualWebFlags = new Set<string>(
      RUNTIME_FLAG_BINDINGS.flatMap((binding) =>
        binding.kind === 'dual' && binding.webFlag !== null ? [binding.webFlag] : []
      )
    );
    for (const feature of EXPERIMENTAL_FEATURES) {
      expect(dualWebFlags.has(feature.key), feature.key).toBe(false);
      expect(DEFAULT_FEATURE_FLAGS[feature.key], feature.key).toBe(false);
    }
  });

  it('批次 4 的选区菜单键（白名单放量）不在列表', () => {
    const batch4: FeatureFlagKey[] = [
      'editor.selectionBar',
      'editor.selectionSemantic',
      'editor.selectionEntity',
      'editor.selectionGranularity',
      'editor.selectionDiscoverability',
    ];
    for (const key of batch4) {
      expect(keys, key).not.toContain(key);
    }
  });

  it('能力名、说明与区域均为非空文本', () => {
    for (const feature of EXPERIMENTAL_FEATURES) {
      expect(feature.label.trim().length, feature.key).toBeGreaterThan(0);
      expect(feature.description.trim().length, feature.key).toBeGreaterThan(0);
      expect(feature.group.trim().length, feature.key).toBeGreaterThan(0);
    }
  });
});
