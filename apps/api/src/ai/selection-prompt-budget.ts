// W28 P1 首批：选区提示词预算类高级参数的解析与钳制。
// 口径来源：功能常量与设置面板技术方案 v0.2 §6.1（默认 + 覆盖，按范围钳制）、
// §6.3 第 1 条（写作批次：选区上限、候选数、续写前文、提示词预算）。
//
// 本模块只做「配置解析」，不读 DB：调用方（AiTaskProcessor）用 FeatureSettingsService
// 取到作者的生效值后传入；缺值 / 脏值 / 越界一律回落到注册表默认，保证默认行为不变。
import { getFeatureSettingDefinition, type FeatureSettingValue } from '@storyforge/contracts';

/** 已接线的选区预算键（其余高级项仍为 pending_wire，服务端不读其覆盖值） */
export const SELECTION_PROMPT_BUDGET_KEYS = [
  'writing.continue_before_limit',
  'writing.prompt_budget_chars'
] as const;
export type SelectionPromptBudgetKey = (typeof SELECTION_PROMPT_BUDGET_KEYS)[number];

/** 选区上下文裁剪参数（字） */
export interface SelectionPromptBudget {
  /** 续写最多带入的前文字数 */
  continueBeforeLimit: number;
  /** 提示词总预算（前文 + 后文 + 标题 + 选区） */
  promptBudgetChars: number;
}

function registryNumberDefault(key: SelectionPromptBudgetKey): number {
  const definition = getFeatureSettingDefinition(key);
  return typeof definition?.default === 'number' ? definition.default : 0;
}

/** 注册表默认值（与契约单一事实源对齐，避免服务端第二份常量漂移） */
export const DEFAULT_SELECTION_PROMPT_BUDGET: SelectionPromptBudget = {
  continueBeforeLimit: registryNumberDefault('writing.continue_before_limit'),
  promptBudgetChars: registryNumberDefault('writing.prompt_budget_chars')
};

/**
 * 解析单项：非数字 / 非有限数 / 缺失 → 注册表默认；数字按注册表 min–max 钳制并取整。
 * 脏值不抛错（面板可容忍历史脏数据），与 buildFeatureSettingsSnapshot 的口径一致。
 */
function resolveCharCount(key: SelectionPromptBudgetKey, raw: FeatureSettingValue | undefined): number {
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
    continueBeforeLimit: resolveCharCount('writing.continue_before_limit', values['writing.continue_before_limit']),
    promptBudgetChars: resolveCharCount('writing.prompt_budget_chars', values['writing.prompt_budget_chars'])
  };
}
