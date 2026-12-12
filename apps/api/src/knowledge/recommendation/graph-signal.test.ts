// M-Rec-1 T02 graph 并入 character 单测（经验 100008169：就地 max，不改 character 原计算）
import { describe, expect, it } from 'vitest';
import { mergeGraphSignal } from './graph-signal';

describe('mergeGraphSignal', () => {
  it('graph 缺失 → 原样返回 character（v1.0 向后兼容）', () => {
    expect(mergeGraphSignal(0.8)).toBe(0.8);
    expect(mergeGraphSignal(0.8, undefined)).toBe(0.8);
  });

  it('graph > character → 取 graph', () => {
    expect(mergeGraphSignal(0.2, 0.9)).toBe(0.9);
    expect(mergeGraphSignal(0, 1)).toBe(1);
  });

  it('graph < character → 保持 character（graph 不反向拉低）', () => {
    expect(mergeGraphSignal(0.9, 0.75)).toBe(0.9);
  });

  it('graph === character → 不变', () => {
    expect(mergeGraphSignal(0.9, 0.9)).toBe(0.9);
  });

  it('graph = 0 时取较大者（character 为正则不变）', () => {
    expect(mergeGraphSignal(0.5, 0)).toBe(0.5);
    expect(mergeGraphSignal(0, 0)).toBe(0);
  });
});
