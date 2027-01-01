import { describe, expect, it } from 'vitest';
import {
  computeCharacterGraphLayout,
  GRAPH_LAYOUT_LINK_DISTANCE,
  GRAPH_LAYOUT_TICKS,
  type CharacterGraphLayoutInput
} from './character-graph-layout';

// 卷 S4 M1 · 自动布局纯函数：确定性（同输入同输出）、不改输入、隐藏节点不参与。

function buildInput(overrides: Partial<CharacterGraphLayoutInput> = {}): CharacterGraphLayoutInput {
  return {
    ids: ['a', 'b', 'c'],
    edges: [
      { source_id: 'a', target_id: 'b' },
      { source_id: 'b', target_id: 'c' }
    ],
    ...overrides
  };
}

describe('computeCharacterGraphLayout', () => {
  it('确定性：同一输入两次计算输出完全一致（含画布尺寸变体）', () => {
    const first = computeCharacterGraphLayout(buildInput());
    const second = computeCharacterGraphLayout(buildInput());
    expect([...second.entries()]).toEqual([...first.entries()]);

    const sizedFirst = computeCharacterGraphLayout(buildInput({ width: 1200, height: 800 }));
    const sizedSecond = computeCharacterGraphLayout(buildInput({ width: 1200, height: 800 }));
    expect([...sizedSecond.entries()]).toEqual([...sizedFirst.entries()]);
  });

  it('不改输入：冻结的 ids 与边对象原样保留，输出坐标是新建对象', () => {
    const ids = Object.freeze(['a', 'b', 'c']);
    const pairA = Object.freeze({ source_id: 'a', target_id: 'b' });
    const pairB = Object.freeze({ source_id: 'b', target_id: 'c' });
    const edges = Object.freeze([pairA, pairB]);
    const snapshot = JSON.stringify({ ids, edges });

    const positions = computeCharacterGraphLayout({ ids, edges, ticks: 50 });

    expect(JSON.stringify({ ids, edges })).toBe(snapshot);
    expect(positions.get('a')).not.toBe(pairA);
    expect(positions.size).toBe(3);
  });

  it('隐藏节点不参与：边两端任一不在 ids 内即忽略，自环忽略，输出键恰为输入 id 去重集', () => {
    const positions = computeCharacterGraphLayout({
      ids: ['a', 'b'],
      edges: [
        { source_id: 'a', target_id: 'hidden' },
        { source_id: 'a', target_id: 'a' },
        { source_id: 'a', target_id: 'b' }
      ]
    });
    expect([...positions.keys()].sort()).toEqual(['a', 'b']);
    // 连线力仍作用于可见边：两点距离收敛在链接距离的合理邻域内
    const a = positions.get('a')!;
    const b = positions.get('b')!;
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    expect(distance).toBeGreaterThan(0);
    expect(distance).toBeLessThanOrEqual(GRAPH_LAYOUT_LINK_DISTANCE * 1.5);
  });

  it('重复 id 以首次出现为准，输出恰好一条', () => {
    const positions = computeCharacterGraphLayout({ ids: ['a', 'a', 'b'], edges: [] });
    expect([...positions.keys()].sort()).toEqual(['a', 'b']);
  });

  it('空输入 → 空 Map；单节点 → 恰好一条有限坐标', () => {
    expect(computeCharacterGraphLayout({ ids: [], edges: [] }).size).toBe(0);
    const single = computeCharacterGraphLayout({ ids: ['only'], edges: [] });
    expect(single.size).toBe(1);
    const point = single.get('only')!;
    expect(Number.isFinite(point.x)).toBe(true);
    expect(Number.isFinite(point.y)).toBe(true);
  });

  it('ticks 与画布尺寸参与计算：ticks=0 仍在 phyllotaxis 初始位；不同宽度输出不同', () => {
    const zero = computeCharacterGraphLayout(buildInput({ ticks: 0 }));
    expect(zero.size).toBe(3);

    const narrow = computeCharacterGraphLayout(buildInput({ width: 400, height: 300 }));
    const wide = computeCharacterGraphLayout(buildInput({ width: 2000, height: 1500 }));
    expect([...narrow.entries()]).not.toEqual([...wide.entries()]);
  });

  it('缺省参数：不传 ticks / width / height 也能完成完整迭代', () => {
    const positions = computeCharacterGraphLayout(buildInput());
    expect(positions.size).toBe(3);
    for (const point of positions.values()) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
    }
    expect(GRAPH_LAYOUT_TICKS).toBeGreaterThan(0);
  });
});
