import { getFeatureSettingDefinition } from '@storyforge/contracts';

// ───────────────────────────── 设置深链（W28 T07） ─────────────────────────────
// `open_settings` 工具（旧入口指向 #admin）迁移到 `/settings`，可选 `?key=` 定位到具体设置项。
// 工具实现位于外部 Agent 工具层，本仓库提供稳定深链口径：
//   - 已知键：/settings?key=<key>，页面滚动并高亮该卡片；
//   - 未知键或空键：回落到设置首页 /settings；
//   - 面板开关关闭时 /admin 保持原样，不重定向、不假装兼容。

export const SETTINGS_PATH = '/settings';

/** 构造设置页链接；未知键回落首页，避免把脏参数带进 URL */
export function settingsHref(key?: string | null): string {
  const trimmed = key?.trim();
  if (trimmed && getFeatureSettingDefinition(trimmed)) {
    return `${SETTINGS_PATH}?key=${encodeURIComponent(trimmed)}`;
  }
  return SETTINGS_PATH;
}

/** 解析 `?key=`：注册表内的键原样返回，未知键返回 null（调用方回落到首页） */
export function resolveSettingsKey(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return getFeatureSettingDefinition(trimmed) ? trimmed : null;
}
