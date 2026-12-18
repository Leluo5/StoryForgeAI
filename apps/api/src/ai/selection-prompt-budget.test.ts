// W28 P1 首批 · 选区提示词预算解析单测（纯函数，不触网、不依赖数据库）
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SELECTION_PROMPT_BUDGET,
  SELECTION_PROMPT_BUDGET_KEYS,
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
