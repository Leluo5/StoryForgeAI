import { describe, expect, it } from 'vitest';
import { resolveSettingsKey, settingsHref, SETTINGS_PATH } from './open-settings';

// W28 T07：open_settings 迁移后的深链口径。
describe('settings 深链', () => {
  it('已知键生成 /settings?key=<key>', () => {
    expect(settingsHref('writing.autosave_delay_ms')).toBe('/settings?key=writing.autosave_delay_ms');
  });

  it('未知键与空值回落到设置首页', () => {
    expect(settingsHref('not.a.key')).toBe(SETTINGS_PATH);
    expect(settingsHref('')).toBe(SETTINGS_PATH);
    expect(settingsHref(null)).toBe(SETTINGS_PATH);
    expect(settingsHref(undefined)).toBe(SETTINGS_PATH);
  });

  it('解析 ?key= 时只接受注册表内的键', () => {
    expect(resolveSettingsKey('interface.reduce_motion')).toBe('interface.reduce_motion');
    expect(resolveSettingsKey('  interface.reduce_motion  ')).toBe('interface.reduce_motion');
    expect(resolveSettingsKey('unknown.key')).toBeNull();
    expect(resolveSettingsKey('')).toBeNull();
    expect(resolveSettingsKey(null)).toBeNull();
  });
});
