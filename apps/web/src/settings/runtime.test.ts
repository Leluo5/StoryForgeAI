import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FEATURE_SETTING_VALUES,
  getRuntimeFeatureBoolean,
  getRuntimeFeatureNumber,
  resetRuntimeFeatureSettings,
  setRuntimeFeatureSettings
} from './runtime';
import { dismissToast, showToast, subscribeToast, type ToastMessage } from '../editor/lib/toast';

beforeEach(() => {
  resetRuntimeFeatureSettings();
  dismissToast();
});

describe('运行时设置镜像', () => {
  it('未加载时使用注册表默认值', () => {
    expect(DEFAULT_FEATURE_SETTING_VALUES['writing.autosave_delay_ms']).toBe(300);
    expect(getRuntimeFeatureNumber('writing.autosave_delay_ms', 0)).toBe(300);
    expect(getRuntimeFeatureBoolean('interface.reduce_motion', true)).toBe(false);
    expect(getRuntimeFeatureNumber('not.registered', 42)).toBe(42);
  });

  it('写入后覆盖生效，缺失键回落默认值', () => {
    setRuntimeFeatureSettings({ 'interface.toast_duration_ms': 5000 });
    expect(getRuntimeFeatureNumber('interface.toast_duration_ms', 2200)).toBe(5000);
    expect(getRuntimeFeatureNumber('writing.autosave_delay_ms', 0)).toBe(300);
  });

  it('Toast 默认停留时长来自 interface.toast_duration_ms', () => {
    setRuntimeFeatureSettings({ 'interface.toast_duration_ms': 4000 });
    const messages: Array<ToastMessage | null> = [];
    const unsubscribe = subscribeToast((message) => messages.push(message));
    showToast('已保存');
    expect(messages.at(-1)?.durationMs).toBe(4000);
    unsubscribe();
  });
});
