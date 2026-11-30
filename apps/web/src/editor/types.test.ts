import { describe, expect, it } from 'vitest';
import {
  AI_MODE_DEFAULTS,
  MENU_GROUP_ORDER,
  resolveAvailability,
  selectionPresence,
  type EditorCommandContext,
} from './types';

function baseCtx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 10, to: 40, text: '被选中的原文', baseVersion: 3 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
    params: {},
    ...overrides,
  };
}

describe('selectionPresence', () => {
  it('returns empty when the selection is collapsed', () => {
    expect(selectionPresence({ from: 5, to: 5, text: '' })).toBe('empty');
  });

  it('returns short when the selection is under 4 characters (禁用矩阵优先级 4)', () => {
    expect(selectionPresence({ from: 10, to: 12, text: '三个字' })).toBe('short');
    // 恰好 3 个字符仍为 short
    expect(selectionPresence({ from: 10, to: 13, text: '一二三' })).toBe('short');
  });

  it('returns normal for selections of 4 characters or more', () => {
    expect(selectionPresence({ from: 10, to: 14, text: '一二三四' })).toBe('normal');
    expect(selectionPresence({ from: 10, to: 60, text: '很长的一段内容' })).toBe('normal');
  });
});

describe('resolveAvailability', () => {
  it('defaults to available when no when predicate exists', () => {
    expect(resolveAvailability(baseCtx())).toEqual({ available: true });
  });

  it('defers to the when predicate', () => {
    const when = () => ({ available: false, reason: '当前标签只读' });
    expect(resolveAvailability(baseCtx(), when)).toEqual({ available: false, reason: '当前标签只读' });
  });

  it('supports hidden (能力缺失，C7 隐藏优于禁用)', () => {
    const when = () => ({ available: false, hidden: true });
    expect(resolveAvailability(baseCtx(), when)).toEqual({ available: false, hidden: true });
  });
});

describe('menu constants', () => {
  it('defines the five groups in order (D01), with ai between annotate and knowledge', () => {
    expect(MENU_GROUP_ORDER).toEqual(['annotate', 'ai', 'knowledge', 'edit', 'export']);
  });

  it('maps each AI mode to a default param (结果前置 D25)', () => {
    expect(AI_MODE_DEFAULTS.polish).toEqual({ tone: 'webnovel' });
    expect(AI_MODE_DEFAULTS.expand).toEqual({ ratio: 2 });
    expect(AI_MODE_DEFAULTS.condense).toEqual({ ratio: 0.5 });
    expect(AI_MODE_DEFAULTS.rewrite).toEqual({ tone: 'literary' });
    expect(AI_MODE_DEFAULTS.continue).toEqual({});
  });
});
