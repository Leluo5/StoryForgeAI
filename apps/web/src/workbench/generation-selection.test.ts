// ============================================================================
// M3c-5 T10 · 生成前知识注入 · 待带入条目 store 测试
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.3
//
// 覆盖：
//   - GENERATION_SELECTION_LIMIT 取自契约常量（不硬编码）
//   - addSelectionItems：按 entry_id 去重（保留原顺序）/ 超限截断进 rejected
//   - ADD / REMOVE / CLEAR 语义：REMOVE 与 CLEAR 清空 rejected
//   - subscribe 通知与退订
// ============================================================================

import { describe, expect, it, vi } from 'vitest';
import { KNOWLEDGE_INJECTION_MAX_ENTRIES } from '@storyforge/contracts';
import {
  GENERATION_SELECTION_LIMIT,
  addSelectionItems,
  createGenerationSelectionStore,
  type GenerationSelectionItem
} from './generation-selection';

const item = (entryId: string, overrides: Partial<GenerationSelectionItem> = {}): GenerationSelectionItem => ({
  entry_id: entryId,
  title: `条目 ${entryId}`,
  entry_type: 'article',
  ...overrides
});

function fill(limit: number): GenerationSelectionItem[] {
  return Array.from({ length: limit }, (_, index) => item(String(index)));
}

describe('GENERATION_SELECTION_LIMIT', () => {
  it('与契约注入上限同源', () => {
    expect(GENERATION_SELECTION_LIMIT).toBe(KNOWLEDGE_INJECTION_MAX_ENTRIES);
  });
});

describe('addSelectionItems', () => {
  it('按 entry_id 去重：已存在的条目不重复添加且保持原顺序', () => {
    const current = [item('a'), item('b')];
    const { items, rejected } = addSelectionItems(current, [item('a'), item('c'), item('b')]);
    expect(items.map((entry) => entry.entry_id)).toEqual(['a', 'b', 'c']);
    expect(rejected).toEqual([]);
  });

  it('同 entry_id 但标题不同：保留原条目信息', () => {
    const { items } = addSelectionItems([item('a', { title: '旧标题' })], [item('a', { title: '新标题' })]);
    expect(items).toEqual([item('a', { title: '旧标题' })]);
  });

  it('超过上限：按顺序丢弃多余条目并放入 rejected', () => {
    const current = fill(GENERATION_SELECTION_LIMIT - 2);
    const incoming = [item('x'), item('y'), item('z'), item('w')];
    const { items, rejected } = addSelectionItems(current, incoming);
    expect(items).toHaveLength(GENERATION_SELECTION_LIMIT);
    expect(items.slice(-2).map((entry) => entry.entry_id)).toEqual(['x', 'y']);
    expect(rejected.map((entry) => entry.entry_id)).toEqual(['z', 'w']);
  });

  it('去重不计入上限（重复项不会挤掉新条目）', () => {
    const current = fill(GENERATION_SELECTION_LIMIT);
    const { items, rejected } = addSelectionItems(current, [item('0'), item('new-one')]);
    expect(items).toHaveLength(GENERATION_SELECTION_LIMIT);
    expect(rejected).toEqual([item('new-one')]);
  });
});

describe('createGenerationSelectionStore', () => {
  it('ADD 合并条目，超出 8 条时 items 8 条 + rejected 2 条', () => {
    const store = createGenerationSelectionStore();
    const incoming = Array.from({ length: 10 }, (_, index) => item(String(index)));
    store.dispatch({ type: 'ADD', items: incoming });

    const state = store.getState();
    expect(state.items).toHaveLength(8);
    expect(state.rejected.map((entry) => entry.entry_id)).toEqual(['8', '9']);
  });

  it('REMOVE 移除单条并清空 rejected', () => {
    const store = createGenerationSelectionStore();
    store.dispatch({ type: 'ADD', items: Array.from({ length: 10 }, (_, index) => item(String(index))) });
    expect(store.getState().rejected).toHaveLength(2);

    store.dispatch({ type: 'REMOVE', entryId: '1' });
    const state = store.getState();
    expect(state.items).toHaveLength(7);
    expect(state.items.some((entry) => entry.entry_id === '1')).toBe(false);
    expect(state.rejected).toEqual([]);
  });

  it('CLEAR 清空 items 与 rejected', () => {
    const store = createGenerationSelectionStore();
    store.dispatch({ type: 'ADD', items: [item('a'), item('b')] });
    store.dispatch({ type: 'CLEAR' });
    expect(store.getState()).toEqual({ items: [], rejected: [] });
  });

  it('subscribe 在 dispatch 后收到通知，退订后不再收到', () => {
    const store = createGenerationSelectionStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.dispatch({ type: 'ADD', items: [item('a')] });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.dispatch({ type: 'ADD', items: [item('b')] });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});