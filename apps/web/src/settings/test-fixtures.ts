import {
  FEATURE_SETTING_CATEGORIES,
  FEATURE_SETTING_CATEGORY_LABELS,
  FEATURE_SETTINGS,
  type FeatureSettingValue,
  type FeatureSettingsSnapshot
} from '@storyforge/contracts';

// 测试夹具：按注册表生成完整快照（65 项），可注入作者覆盖值。
// 仅测试使用，避免每个用例手写 65 项定义。

export function buildTestSnapshot(overrides: Record<string, FeatureSettingValue> = {}): FeatureSettingsSnapshot {
  const values: Record<string, FeatureSettingValue> = {};
  for (const definition of FEATURE_SETTINGS) {
    values[definition.key] = overrides[definition.key] ?? definition.default;
  }
  return {
    categories: FEATURE_SETTING_CATEGORIES.map((key) => ({
      key,
      label: FEATURE_SETTING_CATEGORY_LABELS[key],
      items: FEATURE_SETTINGS
        .filter((definition) => definition.category === key)
        .map((definition) => ({
          ...definition,
          value: values[definition.key] ?? definition.default,
          overridden: definition.key in overrides
        }))
    })),
    values,
    overrides
  };
}
