import { FEATURE_SETTINGS, type FeatureSettingValue } from '@storyforge/contracts';

// ───────────────────────────── 设置运行时镜像（W28 T06） ─────────────────────────────
// Provider 加载/保存后把当前生效值写入这里；非 React 模块（Toast 默认时长等）从这里读，
// 避免为每个消费点都建一套订阅。未加载时使用注册表默认值，首屏行为与设计一致。

function buildDefaults(): Record<string, FeatureSettingValue> {
  const defaults: Record<string, FeatureSettingValue> = {};
  for (const definition of FEATURE_SETTINGS) defaults[definition.key] = definition.default;
  return defaults;
}

/** 注册表默认生效值（只读快照） */
export const DEFAULT_FEATURE_SETTING_VALUES: Readonly<Record<string, FeatureSettingValue>> = buildDefaults();

let runtimeValues: Record<string, FeatureSettingValue> = { ...DEFAULT_FEATURE_SETTING_VALUES };

/** Provider 加载/保存成功后写入；缺省键回落到注册表默认值 */
export function setRuntimeFeatureSettings(values: Record<string, FeatureSettingValue>): void {
  runtimeValues = { ...DEFAULT_FEATURE_SETTING_VALUES, ...values };
}

export function getRuntimeFeatureSetting(key: string): FeatureSettingValue | undefined {
  return runtimeValues[key];
}

/** 读取数值型设置；缺失或类型不符时用调用方兜底值 */
export function getRuntimeFeatureNumber(key: string, fallback: number): number {
  const value = runtimeValues[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function getRuntimeFeatureBoolean(key: string, fallback: boolean): boolean {
  const value = runtimeValues[key];
  return typeof value === 'boolean' ? value : fallback;
}

/** 仅测试用：清空覆盖、回到注册表默认值，避免用例之间互相污染 */
export function resetRuntimeFeatureSettings(): void {
  runtimeValues = { ...DEFAULT_FEATURE_SETTING_VALUES };
}
