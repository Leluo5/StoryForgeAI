import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeFlagsEffectiveSchema } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { applyRuntimeFlagsEffective, resetRuntimeFlagsState } from '../editor/runtime-flags-client';
import { getFeatureSettings, resetFeatureSetting, updateFeatureSettings } from './feature-settings-client';
import { FeatureSettingsProvider } from './feature-settings-context';
import { SettingsPage } from './settings-page';
import { buildTestSnapshot } from './test-fixtures';

vi.mock('./feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

// R-2 实验功能分组：门禁（settings.experimental）、即时写本机、不进保存流程、面板关闭时不渲染

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <FeatureSettingsProvider>
        <Routes>
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </FeatureSettingsProvider>
    </MemoryRouter>
  );
}

/** 注入只含 settings.experimental 一个 dual 键的服务端生效快照 */
function seedExperimental(effectiveValue: boolean): void {
  applyRuntimeFlagsEffective(
    runtimeFlagsEffectiveSchema.parse({
      enabled: true,
      version: 1,
      generated_at: '2027-01-01T00:00:00.000Z',
      forced_env: false,
      flags: [
        {
          flag_key: 'SETTINGS_EXPERIMENTAL',
          web_flag: 'settings.experimental',
          kind: 'dual',
          sensitive: false,
          env_value: effectiveValue,
          effective_value: effectiveValue,
          scope: 'global',
          expires_at: null,
          overridden: false
        }
      ],
      warnings: []
    })
  );
}

async function waitReady() {
  await waitFor(() => expect(screen.getByRole('heading', { name: '基础可调（7）' })).toBeVisible());
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetRuntimeFlagsState();
  vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
});

afterEach(() => {
  resetRuntimeFlagsState();
  localStorage.clear();
});

describe('SettingsPage 实验功能分组', () => {
  it('开关关闭时整节不渲染', async () => {
    renderPage();
    await waitReady();

    expect(screen.getByRole('heading', { name: '锁定项（32）' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: /实验功能/ })).toBeNull();
    expect(screen.queryByText('批次 1')).toBeNull();
    expect(screen.queryByText('editor.multiTab')).toBeNull();
  });

  it('服务端快照未下发时本机开启同样渲染（对应 RUNTIME_FLAGS_ENABLED=false 环境）', async () => {
    localStorage.setItem('settings.experimental', '1');
    renderPage();
    await waitReady();

    expect(screen.getByRole('heading', { name: '实验功能（23）' })).toBeVisible();
  });

  it('服务端快照关闭时本机置 1 也不渲染（服务端 > 本机）', async () => {
    localStorage.setItem('settings.experimental', '1');
    seedExperimental(false);
    renderPage();
    await waitReady();

    expect(screen.queryByRole('heading', { name: /实验功能/ })).toBeNull();
  });

  it('开关开启：渲染 23 行，切换即时写本机且不进保存流程，恢复默认清除本机值', async () => {
    seedExperimental(true);
    renderPage();
    await waitReady();

    const section = screen.getByRole('region', { name: '实验功能（23）' });
    expect(within(section).getAllByRole('article')).toHaveLength(23);
    expect(within(section).getAllByText('批次 1')).toHaveLength(17);
    expect(within(section).getAllByText('批次 2')).toHaveLength(4);
    expect(within(section).getAllByText('批次 3')).toHaveLength(2);
    expect(within(section).getByRole('button', { name: '刷新页面' })).toBeVisible();

    const card = within(section).getByRole('article', { name: '多页签编辑' });
    expect(within(card).getByText('editor.multiTab')).toBeVisible();
    const toggle = within(card).getByRole('checkbox', { name: '多页签编辑' });
    expect(toggle).not.toBeChecked();
    expect(localStorage.getItem('editor.multiTab')).toBeNull();

    fireEvent.click(toggle);

    expect(toggle).toBeChecked();
    expect(localStorage.getItem('editor.multiTab')).toBe('1');
    expect(within(card).getByText('开启')).toBeVisible();
    expect(within(card).getByText('已修改')).toBeVisible();
    // 不进「未保存 / 保存更改」流程，也不调任何设置接口
    expect(screen.getByText('没有未保存的修改')).toBeVisible();
    expect(updateFeatureSettings).not.toHaveBeenCalled();
    expect(resetFeatureSetting).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole('button', { name: '恢复默认' }));

    expect(localStorage.getItem('editor.multiTab')).toBeNull();
    expect(toggle).not.toBeChecked();
    expect(within(card).queryByRole('button', { name: '恢复默认' })).toBeNull();
    expect(resetFeatureSetting).not.toHaveBeenCalled();
  });

  it('面板关闭时即使开关开启也不渲染', async () => {
    seedExperimental(true);
    vi.mocked(getFeatureSettings).mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', '功能设置面板未开启', { code: 'FEATURE_SETTINGS_PANEL_DISABLED' }, 'req-r2')
    );
    renderPage();

    expect(await screen.findByRole('heading', { name: '功能设置面板未开启' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: /实验功能/ })).toBeNull();
  });
});
