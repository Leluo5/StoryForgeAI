// M-Rec-1 T05 · generation-extras-store 单测（上限 / 去重 / 双向协调 / 标签）
import { describe, expect, it } from 'vitest';
import type { GenerationExtras, RecommendItem } from '@storyforge/contracts';
import { emptyGenerationExtras } from '@storyforge/contracts';
import {
  GENERATION_EXTRAS_LIMIT,
  buildGenerationExtrasPayload,
  createGenerationExtrasStore,
  isExtrasFull,
  isInExtras
} from './generation-extras-store';
import { generationSelectionStore } from '../generation-selection';

function item(id: string, kind: RecommendItem['kind'] = 'entry'): RecommendItem {
  return {
    id,
    kind,
    type: '设定',
    title: `条目${id}`,
    preview: '',
    score: 0.7,
    reason: '相关',
    reason_detail: { primary: '主理由', signals: [] },
    actions: ['cite', 'add_to_generation', 'open'],
    in_generation: false,
downranked: false
  };
}

describe('generationExtrasStore · 加入与上限', () => {
  it('ADD_ENTRY 加入 extra_entry_ids 并写 label', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    const { extras } = store.getState();
    expect(extras.extra_entry_ids).toEqual(['a']);
    expect(extras.labels['a']).toBe('条目a');
    expect(isInExtras(extras, 'a')).toBe(true);
  });

  it('ADD_ENTRY 去重：重复加入不翻倍', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    expect(store.getState().extras.extra_entry_ids).toEqual(['a']);
  });

  it('超限进入 rejected（上限 3）', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    store.dispatch({ type: 'ADD_ENTRY', item: item('b') });
    store.dispatch({ type: 'ADD_ENTRY', item: item('c') });
    expect(isExtrasFull(store.getState().extras)).toBe(true);
    store.dispatch({ type: 'ADD_ENTRY', item: item('d') });
    expect(store.getState().extras.extra_entry_ids).toEqual(['a', 'b', 'c']);
    expect(store.getState().rejected).toContain('d');
  });

  it('focus 与 entry 共享上限', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_FOCUS', id: 'c1', label: '角色1' });
    store.dispatch({ type: 'ADD_FOCUS', id: 'c2', label: '角色2' });
    store.dispatch({ type: 'ADD_ENTRY', item: item('e1') });
    expect(isExtrasFull(store.getState().extras)).toBe(true);
    store.dispatch({ type: 'ADD_ENTRY', item: item('e2') });
    expect(store.getState().extras.extra_entry_ids).not.toContain('e2');
    expect(store.getState().rejected).toContain('e2');
  });

  it('REMOVE 清 entry 与 label，双向协调清确认条', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    store.dispatch({ type: 'ADD_FOCUS', id: 'c1', label: '角色1' });
    store.dispatch({ type: 'REMOVE', id: 'a' });
    const { extras } = store.getState();
    expect(extras.extra_entry_ids).not.toContain('a');
    expect(extras.labels['a']).toBeUndefined();
    expect(generationSelectionStore.getState().items.some((entry) => entry.entry_id === 'a')).toBe(false);
  });

  it('ADD_TAG 去重且不上限', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_TAG', tag: '奇幻' });
    store.dispatch({ type: 'ADD_TAG', tag: '奇幻' });
    expect(store.getState().extras.extra_context_tags).toEqual(['奇幻']);
  });

  it('CLEAR 全部重置并清确认条', () => {
    const store = createGenerationExtrasStore();
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    store.dispatch({ type: 'CLEAR' });
    expect(store.getState().extras.extra_entry_ids).toEqual([]);
    expect(store.getState().extras.labels).toEqual({});
    expect(generationSelectionStore.getState().items).toEqual([]);
  });

  it('subscribe 收到变更通知', () => {
    const store = createGenerationExtrasStore();
    let calls = 0;
    const unsubscribe = store.subscribe(() => { calls += 1; });
    store.dispatch({ type: 'ADD_ENTRY', item: item('a') });
    expect(calls).toBe(1);
    unsubscribe();
    store.dispatch({ type: 'ADD_ENTRY', item: item('b') });
    expect(calls).toBe(1);
  });
});

// 卷 F 第五部：extras 进入 createAiTask 的 input_summary（字段名与 subgraphRequestSchema 一致）
describe('buildGenerationExtrasPayload · 生成载荷片段', () => {
  function extras(focusIds: string[], entryIds: string[]): GenerationExtras {
    return { extra_focus_ids: focusIds, extra_entry_ids: entryIds, extra_context_tags: [], labels: {} };
  }

  it('焦点与条目分别落到 extra_focus_ids / extra_entry_ids', () => {
    expect(buildGenerationExtrasPayload(extras(['c1'], ['e1']))).toEqual({
      extra_focus_ids: ['c1'],
      extra_entry_ids: ['e1']
    });
  });

  it('去重且保持首次出现顺序', () => {
    expect(buildGenerationExtrasPayload(extras(['c2', 'c1', 'c2'], ['e1', 'e2', 'e1']))).toEqual({
      extra_focus_ids: ['c2', 'c1'],
      extra_entry_ids: ['e1', 'e2']
    });
  });

  it('各字段独立截断到上限 3', () => {
    const payload = buildGenerationExtrasPayload(extras(['c1', 'c2', 'c3', 'c4'], ['e1', 'e2', 'e3', 'e4', 'e5']));
    expect(payload.extra_focus_ids).toEqual(['c1', 'c2', 'c3']);
    expect(payload.extra_entry_ids).toEqual(['e1', 'e2', 'e3']);
    expect(payload.extra_focus_ids).toHaveLength(GENERATION_EXTRAS_LIMIT);
    expect(payload.extra_entry_ids).toHaveLength(GENERATION_EXTRAS_LIMIT);
  });

  it('空 extras 不新增字段（与原载荷一致）', () => {
    expect(buildGenerationExtrasPayload(extras([], []))).toEqual({});
    expect(buildGenerationExtrasPayload(emptyGenerationExtras())).toEqual({});
  });

  it('只有一侧有内容时只带该字段', () => {
    expect(buildGenerationExtrasPayload(extras([], ['e1']))).toEqual({ extra_entry_ids: ['e1'] });
    expect(buildGenerationExtrasPayload(extras(['c1'], []))).toEqual({ extra_focus_ids: ['c1'] });
  });
});
