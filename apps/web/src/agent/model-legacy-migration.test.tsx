import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ModelLegacyReportResponse } from '@storyforge/contracts';
import { ModelLegacyMigration } from './model-legacy-migration';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { getLegacyReport, upsertBinding } from './model-binding-client';

vi.mock('../editor/runtime-flags-client', () => ({
  readServiceOnlyFlag: vi.fn()
}));
vi.mock('./model-binding-client', () => ({
  getLegacyReport: vi.fn(),
  upsertBinding: vi.fn()
}));

const AGENT = '33333333-3333-4333-8333-333333333333';
const MODEL = '44444444-4444-4444-8444-444444444444';

const matchedAgent = {
  id: AGENT,
  source: 'agent' as const,
  legacy_model_id: 'gpt-4o-mini',
  label: '章节 Agent',
  match_status: 'matched' as const,
  matched_catalog_id: MODEL,
  matched_model_id: 'gpt-4o-mini',
  unmatched_reason: null
};

const unmatchedNotFound = {
  id: '66666666-6666-4666-8666-666666666666',
  source: 'workflow' as const,
  legacy_model_id: 'ghost-model',
  label: '主线工作流',
  match_status: 'unmatched' as const,
  matched_catalog_id: null,
  matched_model_id: null,
  unmatched_reason: 'model_id_not_found' as const
};

const unmatchedInactive = {
  ...unmatchedNotFound,
  id: '77777777-7777-4777-8777-777777777777',
  source: 'global' as const,
  legacy_model_id: 'disabled-model',
  label: null,
  unmatched_reason: 'model_inactive' as const
};

const unmatchedInvalid = {
  ...unmatchedNotFound,
  id: 'global',
  source: 'global' as const,
  legacy_model_id: '',
  label: null,
  unmatched_reason: 'legacy_value_invalid' as const
};

const report: ModelLegacyReportResponse = {
  items: [matchedAgent, unmatchedNotFound, unmatchedInactive, unmatchedInvalid],
  matched_count: 1,
  unmatched_count: 3
};

function setFlag(enabled: boolean): void {
  vi.mocked(readServiceOnlyFlag).mockImplementation((envKey: string) =>
    envKey === 'MODEL_CONFIG_CENTER' ? enabled : false
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setFlag(false);
  vi.mocked(getLegacyReport).mockResolvedValue(report);
  vi.mocked(upsertBinding).mockResolvedValue({
    id: '88888888-8888-4888-8888-888888888888',
    author_id: '11111111-1111-4111-8111-111111111111',
    scope: 'function',
    work_id: null,
    function_key: 'agent',
    target_id: AGENT,
    model_catalog_id: MODEL,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  });
});

describe('ModelLegacyMigration（旧配置迁移报告，P4）', () => {
  it('renders nothing and issues no requests when the flag is off', async () => {
    const { container } = render(<ModelLegacyMigration />);
    expect(container.innerHTML).toBe('');
    expect(getLegacyReport).not.toHaveBeenCalled();
  });

  it('renders the report title, summary, matched row and create-binding button when the flag is on', async () => {
    setFlag(true);
    render(<ModelLegacyMigration />);
    expect(await screen.findByText('旧配置迁移报告')).toBeVisible();
    // summary 文本被 <strong> 打断，用文本函数做跨元素匹配
    expect(screen.getByText((_, el) => el?.textContent === '可迁移 1 项 / 未匹配 3 项')).toBeVisible();
    expect(screen.getByText('章节 Agent')).toBeVisible();
    expect(screen.getByRole('button', { name: '为章节 Agent创建绑定' })).toBeVisible();
  });

  it('creates a function-scope agent binding with the matched catalog id on click', async () => {
    setFlag(true);
    const user = userEvent.setup();
    render(<ModelLegacyMigration />);
    const button = await screen.findByRole('button', { name: '为章节 Agent创建绑定' });
    await user.click(button);

    await waitFor(() => {
      expect(upsertBinding).toHaveBeenCalledWith({
        scope: 'function',
        function_key: 'agent',
        target_id: AGENT,
        model_catalog_id: MODEL
      });
    });
    expect(await screen.findByText(/已为「章节 Agent」创建模型绑定/)).toBeVisible();
  });

  it('maps each unmatched reason to readable text and hides the create-binding button', async () => {
    setFlag(true);
    render(<ModelLegacyMigration />);
    expect(await screen.findByText('旧配置迁移报告')).toBeVisible();

    expect(screen.getByText('模型目录中没有该模型')).toBeVisible();
    expect(screen.getByText('模型已停用')).toBeVisible();
    expect(screen.getByText('旧配置值无效')).toBeVisible();
    // 仅 matched 行有创建绑定按钮
    expect(screen.getAllByRole('button', { name: /创建绑定/ })).toHaveLength(1);
  });

  it('shows the empty state when there is no legacy config', async () => {
    setFlag(true);
    vi.mocked(getLegacyReport).mockResolvedValue({ items: [], matched_count: 0, unmatched_count: 0 });
    render(<ModelLegacyMigration />);
    expect(await screen.findByText('暂无可迁移的旧配置。')).toBeVisible();
  });

  it('shows an error message and does not render a table when the request fails', async () => {
    setFlag(true);
    vi.mocked(getLegacyReport).mockRejectedValue(new Error('network'));
    render(<ModelLegacyMigration />);
    expect(await screen.findByText('旧配置迁移报告加载失败')).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
