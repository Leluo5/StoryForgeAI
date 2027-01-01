import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeFlagLedgerRow, SessionResponse } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  fetchRuntimeFlags,
  fetchRuntimeFlagsLedger,
  reloadRuntimeFlags,
  resetRuntimeFlagsState,
  revokeRuntimeFlag
} from '../editor/runtime-flags-client';
import { getFeatureSettings, resetFeatureSetting, updateFeatureSettings } from './feature-settings-client';
import { FeatureSettingsProvider } from './feature-settings-context';
import { SettingsPage } from './settings-page';
import { buildTestSnapshot } from './test-fixtures';

vi.mock('./feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

// 只替换台账相关网络封装；effective 的 store（applyRuntimeFlagsEffective / reset）保持真实实现
vi.mock('../editor/runtime-flags-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../editor/runtime-flags-client')>();
  return {
    ...actual,
    fetchRuntimeFlagsLedger: vi.fn(),
    revokeRuntimeFlag: vi.fn(),
    reloadRuntimeFlags: vi.fn(),
    fetchRuntimeFlags: vi.fn()
  };
});

// 07 协作与治理 T3.1 / T3.4：运行态开关台账区块——owner 可见 / 非 owner 不可见且零请求、
// 吊销需 reason 且列表状态变化、reload 失败提示、reload 成功后重拉 effective 与台账。

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111';

const ROW_ACTIVE: RuntimeFlagLedgerRow = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  flag_key: 'PLOT_FORESHADOW',
  scope_type: 'work',
  scope_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  percent: null,
  enabled: true,
  reason: '试点作品开启伏笔台账',
  created_by: AUTHOR_ID,
  created_at: '2027-01-01T00:00:00.000Z',
  expires_at: null,
  revoked_at: null,
  status: 'active'
};

const ROW_REVOKED: RuntimeFlagLedgerRow = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  flag_key: 'PLOT_TIMELINE',
  scope_type: 'author',
  scope_id: AUTHOR_ID,
  percent: 30,
  enabled: true,
  reason: '台账用例二',
  created_by: AUTHOR_ID,
  created_at: '2027-01-01T00:01:00.000Z',
  expires_at: null,
  revoked_at: '2027-01-01T00:02:00.000Z',
  status: 'revoked'
};

const ROW_ACTIVE_AFTER_REVOKE: RuntimeFlagLedgerRow = {
  ...ROW_ACTIVE,
  status: 'revoked',
  revoked_at: '2027-01-01T00:03:00.000Z'
};

function buildSession(owner: boolean | undefined): SessionResponse | undefined {
  if (owner === undefined) return undefined;
  return {
    author: { id: AUTHOR_ID, email: 'owner@example.com', display_name: 'Owner' },
    csrf_token: 'c'.repeat(32),
    runtime_flags_owner: owner
  };
}

function renderPage(session?: SessionResponse) {
  // exactOptionalPropertyTypes：不显式传 undefined，按有无会话分别渲染
  const page = session ? <SettingsPage session={session} /> : <SettingsPage />;
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <FeatureSettingsProvider>
        <Routes>
          <Route path="/settings" element={page} />
        </Routes>
      </FeatureSettingsProvider>
    </MemoryRouter>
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
  vi.mocked(fetchRuntimeFlagsLedger).mockResolvedValue({ generated_at: '2027-01-01T00:05:00.000Z', rows: [ROW_ACTIVE, ROW_REVOKED] });
});

afterEach(() => {
  resetRuntimeFlagsState();
  localStorage.clear();
});

describe('SettingsPage 运行态开关台账', () => {
  it('非 owner：会话无 owner 字段 / 为 false 时区块不渲染且零请求', async () => {
    renderPage();
    await waitReady();
    expect(screen.queryByRole('region', { name: '运行态开关台账' })).toBeNull();
    expect(fetchRuntimeFlagsLedger).not.toHaveBeenCalled();
  });

  it('会话 runtime_flags_owner=false：同样不渲染、零请求', async () => {
    renderPage(buildSession(false));
    await waitReady();
    expect(screen.queryByRole('region', { name: '运行态开关台账' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重载快照' })).toBeNull();
    expect(fetchRuntimeFlagsLedger).not.toHaveBeenCalled();
    expect(reloadRuntimeFlags).not.toHaveBeenCalled();
    expect(revokeRuntimeFlag).not.toHaveBeenCalled();
  });

  it('owner：读取一次台账并渲染全部列；只有生效中的行有「吊销」', async () => {
    renderPage(buildSession(true));
    const section = await screen.findByRole('region', { name: '运行态开关台账' });

    expect(fetchRuntimeFlagsLedger).toHaveBeenCalledTimes(1);
    expect(within(section).getByRole('button', { name: '重载快照' })).toBeVisible();

    const activeRow = within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ });
    expect(within(activeRow).getByText(/^作品 · /)).toBeVisible();
    expect(within(activeRow).getByText('生效中')).toBeVisible();
    expect(within(activeRow).getByText('试点作品开启伏笔台账')).toBeVisible();
    // 到期与吊销时间均为空 → 两格「—」
    expect(within(activeRow).getAllByText('—', { selector: 'td' })).toHaveLength(2);
    expect(within(activeRow).getByRole('button', { name: '吊销' })).toBeVisible();

    const revokedRow = within(section).getByRole('row', { name: /^PLOT_TIMELINE/ });
    expect(within(revokedRow).getByText('作者 · ' + AUTHOR_ID + ' · 30%')).toBeVisible();
    expect(within(revokedRow).getByText('已吊销')).toBeVisible();
    expect(within(revokedRow).queryByRole('button', { name: '吊销' })).toBeNull();
  });

  it('功能设置面板关闭时台账仍渲染：它不依赖功能设置快照', async () => {
    vi.mocked(getFeatureSettings).mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', '功能设置面板未开启', { code: 'FEATURE_SETTINGS_PANEL_DISABLED' }, 'req-t31')
    );
    renderPage(buildSession(true));

    expect(await screen.findByRole('heading', { name: '功能设置面板未开启' })).toBeVisible();
    const section = screen.getByRole('region', { name: '运行态开关台账' });
    expect(within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ })).toBeVisible();
  });

  it('吊销：原因不足不调接口；填写后调用 revoke，行状态变为已吊销，焦点落到「重载快照」并重拉 effective', async () => {
    vi.mocked(revokeRuntimeFlag).mockResolvedValue(ROW_ACTIVE_AFTER_REVOKE);
    renderPage(buildSession(true));
    const section = await screen.findByRole('region', { name: '运行态开关台账' });
    const row = within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ });

    await userEvent.click(within(row).getByRole('button', { name: '吊销' }));
    const reason = screen.getByRole('textbox', { name: /吊销原因/ });
    expect(reason).toHaveFocus();

    // 空原因：前端按契约校验（trim 后 4–200 字），不发请求
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写吊销原因');
    expect(revokeRuntimeFlag).not.toHaveBeenCalled();

    fireEvent.change(reason, { target: { value: '试点回滚' } });
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }));
    await waitFor(() => expect(revokeRuntimeFlag).toHaveBeenCalledWith(ROW_ACTIVE.id, '试点回滚'));

    expect(await screen.findByText('已吊销 PLOT_FORESHADOW，已写入审计。')).toBeVisible();
    expect(within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ })).toHaveAttribute('data-status', 'revoked');
    expect(within(section).queryAllByRole('button', { name: '吊销' })).toHaveLength(0);
    expect(fetchRuntimeFlags).toHaveBeenCalledTimes(1);
    // 该行不再有「吊销」按钮 → 焦点落到始终存在的「重载快照」，不掉到 body
    await waitFor(() => expect(within(section).getByRole('button', { name: '重载快照' })).toHaveFocus());
  });

  it('吊销失败：回显契约子码与服务端消息，表单保留、不重拉 effective', async () => {
    vi.mocked(revokeRuntimeFlag).mockRejectedValue(
      new ApiError(409, 'CONFLICT', '版本冲突', { code: 'RUNTIME_FLAG_NOT_FOUND' }, 'req-revoke')
    );
    renderPage(buildSession(true));
    const section = await screen.findByRole('region', { name: '运行态开关台账' });
    const row = within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ });

    await userEvent.click(within(row).getByRole('button', { name: '吊销' }));
    fireEvent.change(screen.getByRole('textbox', { name: /吊销原因/ }), { target: { value: '试点回滚' } });
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('RUNTIME_FLAG_NOT_FOUND · 版本冲突');
    expect(screen.getByRole('textbox', { name: /吊销原因/ })).toBeVisible();
    expect(within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ })).toHaveAttribute('data-status', 'active');
    expect(fetchRuntimeFlags).not.toHaveBeenCalled();
  });

  it('重载快照失败：alert 提示并说明保留上一份快照，不重拉 effective 与台账', async () => {
    vi.mocked(reloadRuntimeFlags).mockResolvedValue({
      reloaded: false,
      version: 1,
      rows: 1,
      invalid_rows: 0,
      error: 'relation "runtime_flags" does not exist'
    });
    renderPage(buildSession(true));
    const section = await screen.findByRole('region', { name: '运行态开关台账' });

    await userEvent.click(within(section).getByRole('button', { name: '重载快照' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '重载失败：relation "runtime_flags" does not exist；已保留上一份快照。'
    );
    expect(fetchRuntimeFlags).not.toHaveBeenCalled();
    expect(fetchRuntimeFlagsLedger).toHaveBeenCalledTimes(1);
  });

  it('重载快照成功：status 提示版本与行数，随后重拉 effective 与台账', async () => {
    vi.mocked(reloadRuntimeFlags).mockResolvedValue({ reloaded: true, version: 2, rows: 1, invalid_rows: 0, error: null });
    renderPage(buildSession(true));
    const section = await screen.findByRole('region', { name: '运行态开关台账' });

    await userEvent.click(within(section).getByRole('button', { name: '重载快照' }));

    expect(await screen.findByText('快照已重载：版本 2，1 行覆盖，0 行非法。')).toBeVisible();
    await waitFor(() => expect(fetchRuntimeFlagsLedger).toHaveBeenCalledTimes(2));
    expect(fetchRuntimeFlags).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('台账读取失败：alert 回显错误码，重试后渲染', async () => {
    vi.mocked(fetchRuntimeFlagsLedger).mockRejectedValueOnce(
      new ApiError(403, 'FORBIDDEN', '仅 owner 可修改运行态开关', { code: 'RUNTIME_FLAG_FORBIDDEN' }, 'req-ledger')
    );
    renderPage(buildSession(true));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('台账读取失败：RUNTIME_FLAG_FORBIDDEN · 仅 owner 可修改运行态开关');

    await userEvent.click(within(alert).getByRole('button', { name: '重试' }));

    const section = await screen.findByRole('region', { name: '运行态开关台账' });
    expect(within(section).getByRole('row', { name: /^PLOT_FORESHADOW/ })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
