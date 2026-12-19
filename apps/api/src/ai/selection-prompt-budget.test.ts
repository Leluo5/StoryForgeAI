// W28 P1 首批 · 选区提示词预算解析单测（纯函数，不触网、不依赖数据库）
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SELECTION_LIMITS,
  DEFAULT_SELECTION_PROMPT_BUDGET,
  SELECTION_LIMIT_CEILINGS,
  SELECTION_PROMPT_BUDGET_KEYS,
  clampSelectionCandidates,
  resolveSelectionLimits,
  resolveSelectionPromptBudget
} from './selection-prompt-budget';

describe('选区提示词预算解析', () => {
  it('缺省时与注册表默认一致，默认行为不变', () => {
    expect(DEFAULT_SELECTION_PROMPT_BUDGET).toEqual({ continueBeforeLimit: 2000, promptBudgetChars: 6000 });
    expect(resolveSelectionPromptBudget()).toEqual(DEFAULT_SELECTION_PROMPT_BUDGET);
    expect(resolveSelectionPromptBudget({})).toEqual(DEFAULT_SELECTION_PROMPT_BUDGET);
  });

  it('显式作者值原样生效', () => {
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': 1500,
        'writing.prompt_budget_chars': 9000
      })
    ).toEqual({ continueBeforeLimit: 1500, promptBudgetChars: 9000 });
  });

  it('越界值按注册表 min–max 钳制，不抛错', () => {
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': 999_999,
        'writing.prompt_budget_chars': 1
      })
    ).toEqual({ continueBeforeLimit: 20000, promptBudgetChars: 1000 });
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': 1,
        'writing.prompt_budget_chars': 999_999
      })
    ).toEqual({ continueBeforeLimit: 200, promptBudgetChars: 32000 });
  });

  it('不支持 / 脏值（字符串、NaN、Infinity、布尔）忽略并回落默认', () => {
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': '3000' as never,
        'writing.prompt_budget_chars': Number.NaN
      })
    ).toEqual(DEFAULT_SELECTION_PROMPT_BUDGET);
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': Number.POSITIVE_INFINITY,
        'writing.prompt_budget_chars': true as never
      })
    ).toEqual(DEFAULT_SELECTION_PROMPT_BUDGET);
  });

  it('小数向下取整，保证按字符裁剪', () => {
    expect(
      resolveSelectionPromptBudget({
        'writing.continue_before_limit': 1234.9,
        'writing.prompt_budget_chars': 5432.1
      })
    ).toEqual({ continueBeforeLimit: 1234, promptBudgetChars: 5432 });
  });

  it('只接线两个键：其余高级项不参与预算解析', () => {
    expect([...SELECTION_PROMPT_BUDGET_KEYS]).toEqual([
      'writing.continue_before_limit',
      'writing.prompt_budget_chars'
    ]);
  });
});

describe('选区请求额度解析（逐作者生效值）', () => {
  it('缺省时按注册表默认（4000 字 / 3 条），与契约放宽前行为一致', () => {
    expect(DEFAULT_SELECTION_LIMITS).toEqual({ maxChars: 4000, maxCandidates: 3 });
    expect(resolveSelectionLimits()).toEqual(DEFAULT_SELECTION_LIMITS);
  });

  it('作者显式值原样生效（可放宽到契约上限）', () => {
    expect(
      resolveSelectionLimits({
        'writing.selection_max_chars': 8000,
        'writing.selection_max_candidates': 5
      })
    ).toEqual({ maxChars: 8000, maxCandidates: 5 });
  });

  it('越界按注册表 min–max 钳制，脏值回落默认', () => {
    expect(
      resolveSelectionLimits({
        'writing.selection_max_chars': 999_999,
        'writing.selection_max_candidates': 99
      })
    ).toEqual({ maxChars: 20000, maxCandidates: 5 });
    expect(
      resolveSelectionLimits({
        'writing.selection_max_chars': 1,
        'writing.selection_max_candidates': 0
      })
    ).toEqual({ maxChars: 500, maxCandidates: 1 });
    expect(
      resolveSelectionLimits({
        'writing.selection_max_chars': '8000' as never,
        'writing.selection_max_candidates': Number.NaN
      })
    ).toEqual(DEFAULT_SELECTION_LIMITS);
  });

  it('注册表上限与契约放宽后的上限一致（20000 / 5）', () => {
    expect(SELECTION_LIMIT_CEILINGS).toEqual({ maxChars: 20000, maxCandidates: 5 });
  });
});

describe('候选数收敛（不报错、不硬凑）', () => {
  it('默认作者上限 3：请求 5 收敛为 3', () => {
    expect(clampSelectionCandidates(5, DEFAULT_SELECTION_LIMITS)).toBe(3);
  });

  it('作者上限 5：请求 5 原样保留；请求 2 不受影响', () => {
    const raised = resolveSelectionLimits({ 'writing.selection_max_candidates': 5 });
    expect(clampSelectionCandidates(5, raised)).toBe(5);
    expect(clampSelectionCandidates(2, raised)).toBe(2);
  });

  it('非法请求值兜底为 1', () => {
    expect(clampSelectionCandidates(0, DEFAULT_SELECTION_LIMITS)).toBe(1);
    expect(clampSelectionCandidates(Number.NaN, DEFAULT_SELECTION_LIMITS)).toBe(1);
  });
});
