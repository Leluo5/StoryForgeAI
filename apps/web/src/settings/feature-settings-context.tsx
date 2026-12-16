import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode
} from 'react';
import type {
  FeatureSettingValue,
  FeatureSettingsSnapshot,
  UpdateFeatureSettingsRequest
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  getFeatureSettings,
  resetFeatureSetting as resetFeatureSettingRequest,
  updateFeatureSettings as updateFeatureSettingsRequest
} from './feature-settings-client';
import { DEFAULT_FEATURE_SETTING_VALUES, setRuntimeFeatureSettings } from './runtime';

// ───────────────────────────── 功能设置上下文（W28 T05/T06） ─────────────────────────────
// 启动加载一次；保存/重置后直接用服务端返回的快照更新上下文与运行时镜像。
// 面板开关关闭（GET 404 FEATURE_SETTINGS_PANEL_DISABLED）时回落到注册表默认值，
// 基础 7 项的运行时行为照常可用，只是没有作者覆盖。

export const FEATURE_SETTINGS_PANEL_DISABLED = 'FEATURE_SETTINGS_PANEL_DISABLED';

export type FeatureSettingsStatus = 'loading' | 'ready' | 'disabled' | 'error';

export interface FeatureSettingsContextValue {
  status: FeatureSettingsStatus;
  /** 服务端快照；未加载或面板关闭时为 null */
  snapshot: FeatureSettingsSnapshot | null;
  /** 当前生效值（默认 + 覆盖）；加载失败时保留上一次的值 */
  values: Record<string, FeatureSettingValue>;
  error: string | null;
  reload(): Promise<void>;
  save(input: UpdateFeatureSettingsRequest): Promise<FeatureSettingsSnapshot>;
  reset(key: string): Promise<FeatureSettingsSnapshot>;
}

function rejectWhenUnprovided(): Promise<never> {
  return Promise.reject(new Error('功能设置上下文未挂载'));
}

const FALLBACK_CONTEXT: FeatureSettingsContextValue = {
  status: 'ready',
  snapshot: null,
  values: { ...DEFAULT_FEATURE_SETTING_VALUES },
  error: null,
  reload: async () => undefined,
  save: rejectWhenUnprovided,
  reset: rejectWhenUnprovided
};

const FeatureSettingsContext = createContext<FeatureSettingsContextValue>(FALLBACK_CONTEXT);

function isPanelDisabled(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 404) return false;
  const details = error.details as { code?: string } | undefined;
  return details?.code === FEATURE_SETTINGS_PANEL_DISABLED;
}

export function FeatureSettingsProvider({ children }: { children: ReactNode }): JSX.Element {
  const [status, setStatus] = useState<FeatureSettingsStatus>('loading');
  const [snapshot, setSnapshot] = useState<FeatureSettingsSnapshot | null>(null);
  const [values, setValues] = useState<Record<string, FeatureSettingValue>>({
    ...DEFAULT_FEATURE_SETTING_VALUES
  });
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);

  const applySnapshot = useCallback((next: FeatureSettingsSnapshot): void => {
    const merged = { ...DEFAULT_FEATURE_SETTING_VALUES, ...next.values };
    setSnapshot(next);
    setValues(merged);
    setRuntimeFeatureSettings(merged);
    setStatus('ready');
    setError(null);
  }, []);

  const reload = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const task = (async () => {
      setStatus('loading');
      setError(null);
      try {
        applySnapshot(await getFeatureSettings());
      } catch (cause) {
        // 加载失败保留上一次的生效值（首屏则是注册表默认值），只更新状态与错误提示
        if (isPanelDisabled(cause)) {
          setStatus('disabled');
          setError('功能设置面板未开启');
        } else {
          setStatus('error');
          setError(cause instanceof Error ? cause.message : '加载功能设置失败');
        }
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = task;
    return task;
  }, [applySnapshot]);

  const save = useCallback(async (input: UpdateFeatureSettingsRequest): Promise<FeatureSettingsSnapshot> => {
    const next = await updateFeatureSettingsRequest(input);
    applySnapshot(next);
    return next;
  }, [applySnapshot]);

  const reset = useCallback(async (key: string): Promise<FeatureSettingsSnapshot> => {
    const next = await resetFeatureSettingRequest(key);
    applySnapshot(next);
    return next;
  }, [applySnapshot]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // 减弱动效：挂到 <html data-reduce-motion>，由全局样式统一关闭过渡/动画
  useEffect(() => {
    const reduce = values['interface.reduce_motion'] === true;
    document.documentElement.dataset.reduceMotion = reduce ? 'true' : 'false';
  }, [values]);

  return (
    <FeatureSettingsContext.Provider value={{ status, snapshot, values, error, reload, save, reset }}>
      {children}
    </FeatureSettingsContext.Provider>
  );
}

export function useFeatureSettings(): FeatureSettingsContextValue {
  return useContext(FeatureSettingsContext);
}

/** 读取数值型设置（如自动保存延迟）；类型不符时用调用方兜底值 */
export function useFeatureSettingNumber(key: string, fallback: number): number {
  const { values } = useFeatureSettings();
  const value = values[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function useFeatureSettingBoolean(key: string, fallback: boolean): boolean {
  const { values } = useFeatureSettings();
  const value = values[key];
  return typeof value === 'boolean' ? value : fallback;
}
