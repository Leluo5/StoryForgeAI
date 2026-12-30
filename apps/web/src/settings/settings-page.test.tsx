import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeFlagsEffectiveSchema, type RuntimeFlagWarning } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  applyRuntimeFlagsEffective,
  fetchRuntimeFlags,
  resetRuntimeFlagsState
} from '../editor/runtime-flags-client';
import {
  getFeatureSettings,
  resetFeatureSetting,
  updateFeatureSettings
} from './feature-settings-client';
import { FeatureSettingsProvider } from './feature-settings-context';
import { SettingsPage } from './settings-page';
import { buildTestSnapshot } from './test-fixtures';

vi.mock('./feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderPage(initialEntry = '/settings') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <FeatureSettingsProvider>
        <LocationProbe />
        <Routes>
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/admin" element={<p>后台页面</p>} />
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
  vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
});

describe('SettingsPage', () => {
  it('展示基础 7 项、高级折叠与锁定原因', async () => {
    renderPage();
    await waitReady();

    expect(screen.getByRole('heading', { name: '高级可调（26）' })).toBeVisible();
    expect(screen.getByRole('heading', { name: '锁定项（32）' })).toBeVisible();
    expect(screen.getByRole('button', { name: '开启高级参数' })).toBeVisible();
    // 高级项默认隐藏
    expect(screen.queryByRole('article', { name: '改写候选数' })).not.toBeInTheDocument();
    // 锁定项显示原因与来源
    const aliasCard = screen.getByRole('article', { name: '角色别名上限' });
    expect(within(aliasCard).getByText('契约约束')).toBeVisible();
    expect(within(aliasCard).getByText('packages/contracts/src/character.ts')).toBeVisible();
    // 基础 7 项均可编辑
    expect(document.getElementById('setting-input-writing.autosave_delay_ms')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('setting-input-interface.reduce_motion')).toBeInstanceOf(HTMLInputElement);
  });

  it('高级参数需要二次确认，确认后 26 项全部可编辑', async () => {
    renderPage();
    await waitReady();

    await userEvent.click(screen.getByRole('button', { name: '开启高级参数' }));
    expect(screen.getByRole('alertdialog', { name: '开启高级参数确认' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '确认开启' }));

    // W28 P1 全部接线后高级 26 项均为 active：知识库分块/相似度项同样可编辑
    const advancedCard = screen.getByRole('article', { name: '自动关联相似度' });
    expect(within(advancedCard).queryByText(/现在只展示/)).toBeNull();
    expect(document.getElementById('setting-input-knowledge.link_similarity_threshold')).toBeInstanceOf(
      HTMLInputElement
    );
  });

  it('已接线高级项可编辑，保存时带二次确认标记', async () => {
    vi.mocked(updateFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.continue_before_limit': 1500 })
    );
    renderPage();
    await waitReady();

    await userEvent.click(screen.getByRole('button', { name: '开启高级参数' }));
    await userEvent.click(screen.getByRole('button', { name: '确认开启' }));

    const input = document.getElementById('setting-input-writing.continue_before_limit');
    expect(input).toBeInstanceOf(HTMLInputElement);
    fireEvent.change(input as HTMLInputElement, { target: { value: '1500' } });
    // 先等脏标记：确认快照已就绪，避免 getFeatureSettings 尚未 resolve 时变更被丢弃、保存被 early-return（TS-04）
    await waitFor(() => expect(screen.getByText('1 项未保存')).toBeVisible());

    await userEvent.click(screen.getByRole('button', { name: '保存更改' }));
    await waitFor(() => expect(updateFeatureSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateFeatureSettings).mock.calls[0]?.[0]).toEqual({
      values: { 'writing.continue_before_limit': 1500 },
      advanced: true
    });
  });

  it('编辑基础项后保存只提交变更键', async () => {
    vi.mocked(updateFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.autosave_delay_ms': 500 })
    );
    renderPage();
    await waitReady();

    const input = document.getElementById('setting-input-writing.autosave_delay_ms') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '500' } });
    // 先等脏标记：确认快照已就绪，避免 getFeatureSettings 尚未 resolve 时变更被丢弃、保存被 early-return（TS-04）
    await waitFor(() => expect(screen.getByText('1 项未保存')).toBeVisible());

    await userEvent.click(screen.getByRole('button', { name: '保存更改' }));
    await waitFor(() => expect(updateFeatureSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateFeatureSettings).mock.calls[0]?.[0]).toEqual({
      values: { 'writing.autosave_delay_ms': 500 }
    });
    expect(await screen.findByText('已保存；设置对新请求生效')).toBeVisible();
  });

  it('超出范围的输入不提交并提示具体范围', async () => {
    renderPage();
    await waitReady();

    const input = document.getElementById('setting-input-writing.autosave_delay_ms') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '50' } });
    // 先等脏标记：确认快照已就绪，避免 getFeatureSettings 尚未 resolve 时保存被 early-return（既有基线抖动）
    await waitFor(() => expect(screen.getByText('1 项未保存')).toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: '保存更改' }));

    expect(updateFeatureSettings).not.toHaveBeenCalled();
    expect(await screen.findByText('不能小于 100 毫秒')).toBeVisible();
    expect(screen.getByText('有设置项不合法，请按提示修正后再保存')).toBeVisible();
  });

  it('已修改项可恢复默认（DELETE 单项）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.autosave_delay_ms': 900 })
    );
    vi.mocked(resetFeatureSetting).mockResolvedValue(buildTestSnapshot());
    renderPage();
    await waitReady();

    const card = screen.getByRole('article', { name: '自动保存延迟' });
    expect(within(card).getByText('已修改')).toBeVisible();
    await userEvent.click(within(card).getByRole('button', { name: '恢复默认' }));

    await waitFor(() => expect(resetFeatureSetting).toHaveBeenCalledWith('writing.autosave_delay_ms'));
    expect(await screen.findByText('已恢复默认：自动保存延迟')).toBeVisible();
  });

  it('恢复默认只重置该键，不丢弃其他未保存草稿', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.autosave_delay_ms': 900 })
    );
    vi.mocked(resetFeatureSetting).mockResolvedValue(buildTestSnapshot());
    renderPage();
    await waitReady();

    const pageSizeInput = document.getElementById('setting-input-writing.knowledge_page_size') as HTMLInputElement;
    fireEvent.change(pageSizeInput, { target: { value: '30' } });

    const card = screen.getByRole('article', { name: '自动保存延迟' });
    await userEvent.click(within(card).getByRole('button', { name: '恢复默认' }));
    await waitFor(() => expect(resetFeatureSetting).toHaveBeenCalledWith('writing.autosave_delay_ms'));

    // 恢复默认后由异步状态更新回填输入框，CI 慢机下需等待 DOM 值稳定
    await waitFor(() => expect(pageSizeInput).toHaveValue(30));
    await waitFor(() => expect(screen.getByText('1 项未保存')).toBeVisible());
  });

  it('搜索按中文名过滤，并提示未展开的高级命中', async () => {
    renderPage();
    await waitReady();

    fireEvent.change(screen.getByLabelText('搜索设置'), { target: { value: '自动保存' } });
    expect(screen.getByRole('article', { name: '自动保存延迟' })).toBeVisible();
    expect(screen.queryByRole('article', { name: '知识检索每页条数' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('搜索设置'), { target: { value: '划词改写' } });
    expect(screen.getByText(/项高级参数匹配当前搜索/)).toBeVisible();
  });

  it('已知键深链定位并高亮，未知键回落到设置首页', async () => {
    const first = renderPage('/settings?key=interface.toast_duration_ms');
    await waitReady();
    await waitFor(() => {
      expect(screen.getByRole('article', { name: '轻提示停留时长' })).toHaveAttribute('data-highlighted', 'true');
    });
    first.unmount();

    renderPage('/settings?key=missing.key');
    await waitReady();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/settings'));
    await waitFor(() => expect(screen.getByTestId('location')).not.toHaveTextContent('key='));
  });

  it('有未保存修改时拦截关闭/刷新', async () => {
    renderPage();
    await waitReady();

    const input = document.getElementById('setting-input-writing.autosave_delay_ms') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '600' } });

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('面板开关关闭时展示未开启说明', async () => {
    vi.mocked(getFeatureSettings).mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', '功能设置面板未开启', { code: 'FEATURE_SETTINGS_PANEL_DISABLED' }, 'req-3')
    );
    renderPage();

    expect(await screen.findByRole('heading', { name: '功能设置面板未开启' })).toBeVisible();
    expect(screen.getByRole('link', { name: '前往后台站点设置' })).toHaveAttribute('href', '/admin');
  });
});

// 运行态开关半边开启提示（技术方案 v1.1 §5.1）：只在设置页就地展示，不做全局横幅。
describe('SettingsPage 运行态开关提示', () => {
  function seedEffective(warnings: RuntimeFlagWarning[]): void {
    applyRuntimeFlagsEffective(
      runtimeFlagsEffectiveSchema.parse({
        enabled: true,
        version: 2,
        generated_at: '2026-12-20T04:00:00.000Z',
        forced_env: false,
        flags: [
          {
            flag_key: 'PLOT_FORESHADOW',
            web_flag: 'plot.foreshadow',
            kind: 'dual',
            sensitive: false,
            env_value: false,
            effective_value: true,
            scope: 'author',
            expires_at: null,
            overridden: true
          }
        ],
        warnings
      })
    );
  }

  beforeEach(() => {
    // 在挂载前清空运行态开关状态，避免用例之间互相污染
    resetRuntimeFlagsState();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('列出半边开启项，敏感告警不铺成提示', async () => {
    seedEffective([
      {
        code: 'RUNTIME_ON_ENV_OFF',
        flag_key: 'PLOT_FORESHADOW',
        message: 'PLOT_FORESHADOW：运行态覆盖已开但 env 默认关'
      },
      {
        code: 'NO_WEB_FLAG',
        flag_key: 'CHAPTER_NAV_AGGREGATE',
        message: 'CHAPTER_NAV_AGGREGATE：前端没有同名开关，开启后需确认入口可见性'
      },
      {
        code: 'SENSITIVE_ACTIVE',
        flag_key: 'ANNOTATION_LAYER',
        message: 'ANNOTATION_LAYER（敏感开关）处于开启状态'
      }
    ]);
    renderPage();
    await waitReady();

    expect(screen.getByRole('heading', { name: '运行态开关提示（2）' })).toBeVisible();
    expect(screen.getByText('RUNTIME_ON_ENV_OFF')).toBeVisible();
    expect(screen.getByText('NO_WEB_FLAG')).toBeVisible();
    expect(screen.queryByText('SENSITIVE_ACTIVE')).toBeNull();
  });

  it('没有半边开启时不渲染提示区块', async () => {
    seedEffective([]);
    renderPage();
    await waitReady();

    expect(screen.queryByRole('heading', { name: /运行态开关提示/ })).toBeNull();
  });

  it('服务端未取到快照时提示已回落本机值与默认值', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('offline');
    }));
    await fetchRuntimeFlags();
    renderPage();

    expect(await screen.findByRole('heading', { name: '运行态开关未取到' })).toBeVisible();
    expect(screen.getByText(/已按本机开关与默认值运行/)).toBeVisible();
    expect(screen.getByRole('button', { name: '重新拉取' })).toBeVisible();
  });
});
