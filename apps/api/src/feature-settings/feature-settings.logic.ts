import {
  FEATURE_SETTINGS,
  FEATURE_SETTING_CATEGORIES,
  FEATURE_SETTING_CATEGORY_LABELS,
  FEATURE_SETTING_ERROR_CODES,
  FEATURE_SETTING_STRING_MAX,
  getFeatureSettingDefinition,
  type FeatureSettingDefinition,
  type FeatureSettingErrorCode,
  type FeatureSettingItem,
  type FeatureSettingsSnapshot,
  type FeatureSettingValue
} from '@storyforge/contracts';

// W28 T03 功能设置纯逻辑（技术方案 v0.2 §3.2 / §5.2 / §6.1）：
// 快照合并（默认 + 覆盖 + hard_max 钳制）、写入校验（未知/锁定/未接线/高级确认/类型范围）、
// 成对约束与审计用变更计算。全部无副作用，服务层只负责持久化、缓存与 HTTP 错误映射。

export interface FeatureSettingFailure {
  status: 409 | 422;
  code: FeatureSettingErrorCode;
  message: string;
}

export interface FeatureSettingChange {
  key: string;
  old: FeatureSettingValue;
  new: FeatureSettingValue;
}

const definitions = FEATURE_SETTINGS as readonly FeatureSettingDefinition[];

function fail(status: 409 | 422, code: FeatureSettingErrorCode, message: string): FeatureSettingFailure {
  return { status, code, message };
}

/** 类型、范围与字符串长度校验（不含 hard_max 钳制） */
export function isFeatureSettingValueValid(
  definition: FeatureSettingDefinition,
  value: unknown
): value is FeatureSettingValue {
  if (definition.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (definition.min !== undefined && value < definition.min) return false;
    if (definition.max !== undefined && value > definition.max) return false;
    return true;
  }
  if (definition.type === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string' && value.length <= FEATURE_SETTING_STRING_MAX;
}

/** 容量类硬顶：运行时取 min(作者值, hard_max)，不做拒绝 */
export function clampFeatureSettingValue(
  definition: FeatureSettingDefinition,
  value: FeatureSettingValue
): FeatureSettingValue {
  if (definition.type !== 'number' || definition.hard_max === undefined) return value;
  return Math.min(value as number, definition.hard_max);
}

function toItem(
  definition: FeatureSettingDefinition,
  value: FeatureSettingValue,
  overridden: boolean
): FeatureSettingItem {
  const item: FeatureSettingItem = {
    key: definition.key,
    label: definition.label,
    description: definition.description,
    impact: definition.impact,
    type: definition.type,
    default: definition.default,
    level: definition.level,
    source_kind: definition.source_kind,
    runtime_state: definition.runtime_state,
    source: definition.source,
    value,
    overridden
  };
  if (definition.min !== undefined) item.min = definition.min;
  if (definition.max !== undefined) item.max = definition.max;
  if (definition.unit !== undefined) item.unit = definition.unit;
  if (definition.contract_max !== undefined) item.contract_max = definition.contract_max;
  if (definition.hard_max !== undefined) item.hard_max = definition.hard_max;
  if (definition.lock_reason !== undefined) item.lock_reason = definition.lock_reason;
  return item;
}

/**
 * 由原始覆盖值构建面板快照。
 * - 只认 active 键的覆盖；pending_wire / display_only 的历史值忽略，继续用默认值；
 * - 未知、废弃、类型或范围非法的覆盖值忽略（面板可容忍脏数据，不阻塞整页）；
 * - values 覆盖全部 65 项，前端不需要第二份默认值。
 */
export function buildFeatureSettingsSnapshot(rawOverrides: Record<string, unknown>): FeatureSettingsSnapshot {
  const values: Record<string, FeatureSettingValue> = {};
  const overrides: Record<string, FeatureSettingValue> = {};
  const categories = FEATURE_SETTING_CATEGORIES.map((category) => ({
    key: category,
    label: FEATURE_SETTING_CATEGORY_LABELS[category],
    items: [] as FeatureSettingItem[]
  }));
  const categoryByKey = new Map(categories.map((category) => [category.key, category]));

  for (const definition of definitions) {
    if (definition.deprecated) continue;
    let value = definition.default;
    let overridden = false;
    if (definition.runtime_state === 'active') {
      const raw = rawOverrides[definition.key];
      if (isFeatureSettingValueValid(definition, raw)) {
        value = clampFeatureSettingValue(definition, raw);
        overrides[definition.key] = value;
        overridden = true;
      }
    }
    values[definition.key] = value;
    categoryByKey.get(definition.category)?.items.push(toItem(definition, value, overridden));
  }

  return { categories, values, overrides };
}

/**
 * 校验 PUT 提交的覆盖值。
 * 顺序：未知 → 锁定 → 高级未确认 → 未接线 → 类型/范围；返回规范化（已钳制）值。
 */
export function validateFeatureSettingPatch(
  values: Record<string, unknown>,
  options: { advanced: boolean }
): { ok: true; normalized: Record<string, FeatureSettingValue> } | { ok: false; failure: FeatureSettingFailure } {
  const normalized: Record<string, FeatureSettingValue> = {};
  for (const [key, raw] of Object.entries(values)) {
    const definition = getFeatureSettingDefinition(key);
    if (!definition || definition.deprecated) {
      return { ok: false, failure: fail(422, FEATURE_SETTING_ERROR_CODES.UNKNOWN, `未知设置项：${key}`) };
    }
    if (definition.level === 'locked') {
      return { ok: false, failure: fail(409, FEATURE_SETTING_ERROR_CODES.READONLY, `设置项已锁定：${key}`) };
    }
    if (definition.level === 'advanced' && !options.advanced) {
      return {
        ok: false,
        failure: fail(409, FEATURE_SETTING_ERROR_CODES.ADVANCED_REQUIRED, `高级设置需二次确认：${key}`)
      };
    }
    if (definition.runtime_state !== 'active') {
      return { ok: false, failure: fail(409, FEATURE_SETTING_ERROR_CODES.NOT_WIRED, `设置项尚未接线：${key}`) };
    }
    if (!isFeatureSettingValueValid(definition, raw)) {
      return { ok: false, failure: fail(422, FEATURE_SETTING_ERROR_CODES.INVALID, `设置项取值非法：${key}`) };
    }
    normalized[key] = clampFeatureSettingValue(definition, raw);
  }
  return { ok: true, normalized };
}

/**
 * 成对约束（设计 §3.8 高级模式规则 3）：
 * 列表单次上限 ≥ 默认条数；自动采纳阈值 > 待确认阈值。按「默认 + 覆盖」后的生效值判断。
 */
export function findFeatureSettingPairViolation(
  overrides: Record<string, FeatureSettingValue>
): FeatureSettingFailure | null {
  const effective = (key: string): FeatureSettingValue | undefined =>
    overrides[key] ?? getFeatureSettingDefinition(key)?.default;
  const listDefault = effective('character.list_default_limit');
  const listMax = effective('character.list_max_limit');
  if (typeof listDefault === 'number' && typeof listMax === 'number' && listMax < listDefault) {
    return fail(422, FEATURE_SETTING_ERROR_CODES.INVALID, '角色列表单次上限不得小于默认条数');
  }
  const autoThreshold = effective('knowledge.confidence_auto_threshold');
  const confirmThreshold = effective('knowledge.confidence_confirm_threshold');
  if (typeof autoThreshold === 'number' && typeof confirmThreshold === 'number' && autoThreshold <= confirmThreshold) {
    return fail(422, FEATURE_SETTING_ERROR_CODES.INVALID, '自动采纳阈值必须大于待确认阈值');
  }
  return null;
}

/** 计算写入前的 old → new 变更（审计 detail 用），仅返回真正变化的键 */
export function diffFeatureSettingOverrides(
  previous: Record<string, FeatureSettingValue>,
  next: Record<string, FeatureSettingValue>
): FeatureSettingChange[] {
  const changes: FeatureSettingChange[] = [];
  for (const [key, value] of Object.entries(next)) {
    const before = previous[key] ?? getFeatureSettingDefinition(key)?.default;
    if (before !== value) changes.push({ key, old: before as FeatureSettingValue, new: value });
  }
  return changes;
}
