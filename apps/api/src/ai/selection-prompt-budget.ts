// W28 P1 写作批次：选区提示词预算与请求受理额度（4 项高级参数）的解析与钳制。
// 口径来源：功能常量与设置面板技术方案 v0.2 §6.1（默认 + 覆盖，按范围钳制）、
// §6.3 第 1 条（写作批次：选区上限、候选数、续写前文、提示词预算）。
//
// 本模块只做「配置解析」，不读 DB：调用方（AiTaskProcessor / SelectionTaskService）用
// FeatureSettingsService 取到作者的生效值后传入；缺值 / 脏值 / 越界一律回落到注册表默认，
// 保证默认行为不变。
import { getFeatureSettingDefinition, type FeatureSettingValue } from '@storyforge/contracts';

/** 已接线的选区预算键（其余高级项仍为 pending_wire，服务端不读其覆盖值） */
export const SELECTION_PROMPT_BUDGET_KEYS = [
  'writing.continue_before_limit',
  'writing.prompt_budget_chars'
] as const;
export type SelectionPromptBudgetKey = (typeof SELECTION_PROMPT_BUDGET_KEYS)[number];

/** 已接线的选区额度键（请求受理上限） */
export const SELECTION_LIMIT_KEYS = [
  'writing.selection_max_chars',
  'writing.selection_max_candidates'
] as const;
export type SelectionLimitKey = (typeof SELECTION_LIMIT_KEYS)[number];

/** 选区上下文裁剪参数（字） */
export interface SelectionPromptBudget {
  /** 续写最多带入的前文字数 */
  continueBeforeLimit: number;
  /** 提示词总预算（前文 + 后文 + 标题 + 选区） */
  promptBudgetChars: number;
}

/** 选区请求受理额度（逐作者生效值） */
export interface SelectionLimits {
  /** 单次选区字符上限（契约 max=20000，默认 4000） */
  maxChars: number;
  /** 单次候选上限（契约 max=5，默认 3） */
  maxCandidates: number;
}

type SelectionNumericKey = SelectionPromptBudgetKey | SelectionLimitKey;

function registryNumber(key: SelectionNumericKey, field: 'default' | 'max'): number {
  const definition = getFeatureSettingDefinition(key);
  const value = definition?.[field];
  return typeof value === 'number' ? value : 0;
}

/** 注册表默认值（与契约单一事实源对齐，避免服务端第二份常量漂移） */
export const DEFAULT_SELECTION_PROMPT_BUDGET: SelectionPromptBudget = {
  continueBeforeLimit: registryNumber('writing.continue_before_limit', 'default'),
  promptBudgetChars: registryNumber('writing.prompt_budget_chars', 'default')
};

export const DEFAULT_SELECTION_LIMITS: SelectionLimits = {
  maxChars: registryNumber('writing.selection_max_chars', 'default'),
  maxCandidates: registryNumber('writing.selection_max_candidates', 'default')
};

/** 注册表上限（= 契约上限）：Provider 无逐作者上下文时用它兜底，不会高于请求受理上限 */
export const SELECTION_LIMIT_CEILINGS: SelectionLimits = {
  maxChars: registryNumber('writing.selection_max_chars', 'max'),
  maxCandidates: registryNumber('writing.selection_max_candidates', 'max')
};

/**
 * 解析单项：非数字 / 非有限数 / 缺失 → 注册表默认；数字按注册表 min–max 钳制并取整。
 * 脏值不抛错（面板可容忍历史脏数据），与 buildFeatureSettingsSnapshot 的口径一致。
 */
function resolveInt(key: SelectionNumericKey, raw: FeatureSettingValue | undefined): number {
  const definition = getFeatureSettingDefinition(key);
  const fallback = typeof definition?.default === 'number' ? definition.default : 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  let value = Math.floor(raw);
  if (definition?.min !== undefined) value = Math.max(definition.min, value);
  if (definition?.max !== undefined) value = Math.min(definition.max, value);
  return value;
}

/** 作者生效值（可缺省）→ 选区裁剪参数；缺省项按注册表默认，行为与 P0 常量一致 */
export function resolveSelectionPromptBudget(
  values: Partial<Record<SelectionPromptBudgetKey, FeatureSettingValue>> = {}
): SelectionPromptBudget {
  return {
    continueBeforeLimit: resolveInt('writing.continue_before_limit', values['writing.continue_before_limit']),
    promptBudgetChars: resolveInt('writing.prompt_budget_chars', values['writing.prompt_budget_chars'])
  };
}

/** 作者生效值（可缺省）→ 选区请求受理额度；缺省项按注册表默认（4000 / 3） */
export function resolveSelectionLimits(
  values: Partial<Record<SelectionLimitKey, FeatureSettingValue>> = {}
): SelectionLimits {
  return {
    maxChars: resolveInt('writing.selection_max_chars', values['writing.selection_max_chars']),
    maxCandidates: resolveInt('writing.selection_max_candidates', values['writing.selection_max_candidates'])
  };
}

/**
 * 候选数收敛：按作者上限截断，不报错（客户端多要时取可用上限）。
 * Provider 实际能产多少由 Provider 决定，调用方按「可用多少返多少」处理。
 */
export function clampSelectionCandidates(requested: number, limits: SelectionLimits): number {
  const wanted = Number.isFinite(requested) ? Math.floor(requested) : 1;
  return Math.max(1, Math.min(wanted, limits.maxCandidates));
}
