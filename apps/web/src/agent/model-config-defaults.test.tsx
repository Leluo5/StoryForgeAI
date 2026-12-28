import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { EffectiveModelResponse, ModelListItem, Work } from '@storyforge/contracts';
import { ModelConfigDefaults } from './model-config-defaults';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { listWorks } from '../works/writing-client';
import { listModels } from './model-client';
import {
  deleteBinding,
  getEffective,
  getLegacyReport,
  listBindings,
  upsertBinding
} from './model-binding-client';

vi.mock('../editor/runtime-flags-client', () => ({
  readServiceOnlyFlag: vi.fn()
}));
vi.mock('../works/writing-client', () => ({ listWorks: vi.fn() }));
vi.mock('./model-client', () => ({ listModels: vi.fn() }));
vi.mock('./model-binding-client', () => ({
  listBindings: vi.fn(),
  upsertBinding: vi.fn(),
  deleteBinding: vi.fn(),
  getEffective: vi.fn(),
  getLegacyReport: vi.fn()
}));

const WORK = '22222222-2222-4222-8222-222222222222';
const MODEL = '44444444-4444-4444-8444-444444444444';

const work: Work = {
  id: WORK,
  author_id: '11111111-1111-4111-8111-111111111111',
  title: '测试作品',
  description: '',
  status: 'active',
  word_count: 0,
  is_public: true,
  access_code: '',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z'
};

const model: ModelListItem = {
  id: MODEL,
  author_id: '11111111-1111-4111-8111-111111111111',
  name: 'GPT-4o Mini',
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  context_window: 128000,
  supports_tools: true,
  supports_vision: true,
  input_price: 0.15,
  output_price: 0.6,
  currency: 'USD',
  status: 'active',
  sort_order: 10,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-03T00:00:00.000Z'
};

const effective: EffectiveModelResponse = {
  model_catalog_id: MODEL,
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  connection_type: 'provider',
  source_scope: 'global',
  source_ref: null,
  fallback_reasons: []
};

function setFlag(enabled: boolean): void {
  vi.mocked(readServiceOnlyFlag).mockImplementation((envKey: string) =>
    envKey === 'MODEL_CONFIG_CENTER' ? enabled : false
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setFlag(false);
  vi.mocked(listWorks).mockResolvedValue([work]);
  vi.mocked(listModels).mockResolvedValue({ models: [model], total: 1, page: 1, page_size: 100 });
  vi.mocked(listBindings).mockResolvedValue({ bindings: [], total: 0, page: 1, page_size: 20 });
  vi.mocked(getEffective).mockResolvedValue(effective);
  vi.mocked(getLegacyReport).mockResolvedValue({ items: [], matched_count: 0, unmatched_count: 0 });
});

describe('ModelConfigDefaults', () => {
  it('renders nothing and issues no requests when the flag is off', async () => {
    const { container } = render(<ModelConfigDefaults />);
    expect(container.innerHTML).toBe('');
    expect(listWorks).not.toHaveBeenCalled();
    expect(listModels).not.toHaveBeenCalled();
  });

  it('renders global and knowledge agent entries when the flag is on', async () => {
    setFlag(true);
    render(<ModelConfigDefaults />);
    expect(await screen.findByText('默认与覆盖')).toBeVisible();
    expect(screen.getByText('全局默认模型')).toBeVisible();
    expect(screen.getByText('知识库库务模型')).toBeVisible();
    expect(screen.getByText(/不继承作品级与功能级/)).toBeVisible();
  });

  it('lists built-in function entries after selecting a work', async () => {
    setFlag(true);
    render(<ModelConfigDefaults />);
    // 等作品 option 渲染完成（listWorks promise 已 resolve）
    await screen.findByRole('option', { name: '测试作品' });
    await userEvent.selectOptions(screen.getByLabelText('选择作品'), WORK);

    // 7 个内置功能键逐个渲染（agent / workflow 为实例级，不在作品页配置）
    for (const label of ['章节生成', '剧情生成', '角色生成', '角色版图', '正文编辑', '角色画像', 'AI 聊天室']) {
      expect(await screen.findByText(label)).toBeVisible();
    }
  });

  it('shows the placeholder hint before a work is selected', async () => {
    setFlag(true);
    render(<ModelConfigDefaults />);
    expect(await screen.findByText(/选择作品后可为该作品的 AI 功能单独指定模型/)).toBeVisible();
  });
});
