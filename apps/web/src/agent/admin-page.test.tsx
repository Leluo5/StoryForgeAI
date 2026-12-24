import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { SiteConfigResponse } from '@storyforge/contracts';
import { AdminPage } from './admin-page';
import { getSiteConfig, updateSiteConfig } from './site-config-client';

vi.mock('./site-config-client', () => ({
  getSiteConfig: vi.fn(),
  updateSiteConfig: vi.fn()
}));

const defaultConfig: SiteConfigResponse = {
  site_name: '我的创作站',
  site_description: '',
  theme: 'light',
  llm_config: { api_key_configured: false },
  platform_credentials: {}
};

const maskedConfig: SiteConfigResponse = {
  site_name: '我的故事站',
  site_description: '创作与发布平台',
  theme: 'dark',
  llm_config: { base_url: 'https://llm.example.com', model: 'gpt-4o-mini', api_key_configured: true },
  platform_credentials: {
    coze: { base_url: 'https://api.coze.cn', pat_configured: true },
    flowise: { base_url: 'https://flowise.example.com', api_key_configured: true },
    fastgpt: { base_url: 'https://fastgpt.example.com', dataset_id: 'ds-1', api_key_configured: true },
    n8n: { webhook_url: 'https://n8n.example.com/webhook', token_configured: true }
  }
};

function renderPage() {
  return render(<MemoryRouter initialEntries={['/admin']}><Routes>
    <Route path="/admin" element={<AdminPage />} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSiteConfig).mockResolvedValue({ config: defaultConfig });
});

describe('AdminPage', () => {
  it('renders the site settings page with title and sections', async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: '站点设置' })).toBeVisible();
    expect(await screen.findByRole('heading', { name: '站点信息' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'LLM 配置' })).toBeVisible();
    expect(screen.getByRole('heading', { name: '平台凭据' })).toBeVisible();
    expect(screen.getByRole('button', { name: '保存设置' })).toBeVisible();
  });

  it('loads non-secret values and shows configured state instead of secrets', async () => {
    vi.mocked(getSiteConfig).mockResolvedValue({ config: maskedConfig });
    renderPage();

    const nameInput = await screen.findByLabelText(/站点名称/);
    expect(nameInput).toHaveValue('我的故事站');
    expect(screen.getByLabelText(/站点描述/)).toHaveValue('创作与发布平台');
    expect(screen.getByDisplayValue('https://llm.example.com')).toBeVisible();
    expect(screen.getByDisplayValue('gpt-4o-mini')).toBeVisible();
    expect(screen.getByDisplayValue('ds-1')).toBeVisible();
    // 密钥输入框一律为空，且占位文案标注「已配置、不回显」
    const llmKeyInput = document.getElementById('llm-key') as HTMLInputElement;
    expect(llmKeyInput).toHaveValue('');
    expect(llmKeyInput).toHaveAttribute('placeholder', '已配置（为安全不回显，留空则保持不变）');
    const cozePatInput = document.getElementById('coze-pat') as HTMLInputElement;
    expect(cozePatInput).toHaveValue('');
    expect(cozePatInput).toHaveAttribute('placeholder', '已配置（为安全不回显，留空则保持不变）');
    expect(document.getElementById('n8n-token')).toHaveValue('');
  });

  it('saves without submitting empty secret keys (leave-blank keeps existing)', async () => {
    vi.mocked(getSiteConfig).mockResolvedValue({ config: maskedConfig });
    vi.mocked(updateSiteConfig).mockResolvedValue({ config: maskedConfig });
    renderPage();

    await screen.findByRole('heading', { name: '站点信息' });
    await userEvent.type(screen.getByLabelText(/站点名称/), '改');
    await userEvent.click(screen.getByRole('button', { name: '保存设置' }));

    await waitFor(() => expect(updateSiteConfig).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(updateSiteConfig).mock.calls[0]![0];
    // 留空 = 不修改：密钥键不得出现在请求体里（否则会用空串覆盖原值）
    expect(payload.llm_config).not.toHaveProperty('api_key');
    expect(payload.platform_credentials?.coze).not.toHaveProperty('pat');
    expect(payload.platform_credentials?.flowise).not.toHaveProperty('api_key');
    expect(payload.platform_credentials?.fastgpt).not.toHaveProperty('api_key');
    expect(payload.platform_credentials?.n8n).not.toHaveProperty('token');
    expect(await screen.findByText('已保存')).toBeVisible();
    // 保存后仍不把密钥回填到输入框，且保留「已配置」标记
    expect(document.getElementById('llm-key')).toHaveValue('');
  });

  it('submits a newly typed secret value', async () => {
    vi.mocked(updateSiteConfig).mockResolvedValue({ config: defaultConfig });
    renderPage();

    await screen.findByRole('heading', { name: 'LLM 配置' });
    await userEvent.type(document.getElementById('llm-key') as HTMLInputElement, 'sk-new-test-value');
    await userEvent.click(screen.getByRole('button', { name: '保存设置' }));

    await waitFor(() => expect(updateSiteConfig).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateSiteConfig).mock.calls[0]![0].llm_config?.api_key).toBe('sk-new-test-value');
  });

  it('surfaces a load error', async () => {
    vi.mocked(getSiteConfig).mockRejectedValue(new Error('网络错误'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');
  });
});
