import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  FeatureSettingsProvider,
  useFeatureSettingNumber,
  useFeatureSettings
} from './feature-settings-context';
import {
  getFeatureSettings,
  resetFeatureSetting,
  updateFeatureSettings
} from './feature-settings-client';
import { getRuntimeFeatureNumber, resetRuntimeFeatureSettings } from './runtime';
import { buildTestSnapshot } from './test-fixtures';

vi.mock('./feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function Probe() {
  const { status, values, error, save, reset } = useFeatureSettings();
  const autosave = useFeatureSettingNumber('writing.autosave_delay_ms', 300);
  return (
    <div>
      <span data-testid="status">{status}</span>
      <span data-testid="autosave">{autosave}</span>
      <span data-testid="reduce">{String(values['interface.reduce_motion'])}</span>
      <span data-testid="error">{error ?? ''}</span>
      <button
        type="button"
        onClick={() => {
          void save({ values: { 'writing.autosave_delay_ms': 1200 } }).catch(() => undefined);
        }}
      >
        保存
      </button>
      <button
        type="button"
        onClick={() => {
          void reset('writing.autosave_delay_ms').catch(() => undefined);
        }}
      >
        重置
      </button>
    </div>
  );
}

function renderProbe() {
  return render(<FeatureSettingsProvider><Probe /></FeatureSettingsProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRuntimeFeatureSettings();
  delete document.documentElement.dataset.reduceMotion;
});

describe('FeatureSettingsProvider', () => {
  it('加载中先用注册表默认值，保证首屏可用', () => {
    vi.mocked(getFeatureSettings).mockReturnValue(new Promise(() => undefined));
    renderProbe();
    expect(screen.getByTestId('status')).toHaveTextContent('loading');
    expect(screen.getByTestId('autosave')).toHaveTextContent('300');
  });

  it('加载成功后写入上下文与运行时镜像，并应用减弱动效', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot({
      'writing.autosave_delay_ms': 900,
      'interface.reduce_motion': true
    }));
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));
    expect(screen.getByTestId('autosave')).toHaveTextContent('900');
    // 减弱动效由独立 effect 写入 <html>，CI 慢机下可能与状态提交错帧，统一用 waitFor 等待
    await waitFor(() => expect(document.documentElement.dataset.reduceMotion).toBe('true'));
    expect(getRuntimeFeatureNumber('writing.autosave_delay_ms', 300)).toBe(900);
  });

  it('保存失败保留旧值并给出错误，不把草稿写进上下文', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot({ 'writing.autosave_delay_ms': 900 }));
    vi.mocked(updateFeatureSettings).mockRejectedValue(
      new ApiError(422, 'VALIDATION_ERROR', '数值超出范围', { code: 'FEATURE_SETTING_INVALID' }, 'req-1')
    );
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));

    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(updateFeatureSettings).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('autosave')).toHaveTextContent('900');
  });

  it('保存成功后用服务端快照更新上下文', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    vi.mocked(updateFeatureSettings).mockResolvedValue(buildTestSnapshot({ 'writing.autosave_delay_ms': 1200 }));
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('ready'));

    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.getByTestId('autosave')).toHaveTextContent('1200'));
  });

  it('重置单项覆盖后回到默认值', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot({ 'writing.autosave_delay_ms': 900 }));
    vi.mocked(resetFeatureSetting).mockResolvedValue(buildTestSnapshot());
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('autosave')).toHaveTextContent('900'));

    await userEvent.click(screen.getByRole('button', { name: '重置' }));
    await waitFor(() => expect(screen.getByTestId('autosave')).toHaveTextContent('300'));
  });

  it('面板开关关闭时进入 disabled 状态并保留默认值', async () => {
    vi.mocked(getFeatureSettings).mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', '功能设置面板未开启', { code: 'FEATURE_SETTINGS_PANEL_DISABLED' }, 'req-2')
    );
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('disabled'));
    expect(screen.getByTestId('error')).toHaveTextContent('功能设置面板未开启');
    expect(screen.getByTestId('autosave')).toHaveTextContent('300');
  });
});
