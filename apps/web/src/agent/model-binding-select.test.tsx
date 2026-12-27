import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { EffectiveModelResponse, ModelBinding, ModelListItem } from '@storyforge/contracts';
import { ModelBindingSelect } from './model-binding-select';
import { listModels } from './model-client';
import { deleteBinding, getEffective, listBindings, upsertBinding } from './model-binding-client';

vi.mock('./model-client', () => ({ listModels: vi.fn() }));
vi.mock('./model-binding-client', () => ({
  listBindings: vi.fn(),
  upsertBinding: vi.fn(),
  deleteBinding: vi.fn(),
  getEffective: vi.fn()
}));

const WORK = '22222222-2222-4222-8222-222222222222';
const MODEL_ACTIVE = '44444444-4444-4444-8444-444444444444';
const MODEL_DISABLED = '66666666-6666-4666-8666-666666666666';
const BINDING_ID = '55555555-5555-4555-8555-555555555555';

const activeModel: ModelListItem = {
  id: MODEL_ACTIVE,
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

const disabledModel: ModelListItem = { ...activeModel, id: MODEL_DISABLED, status: 'disabled', name: '停用模型' };

const baseBinding: ModelBinding = {
  id: BINDING_ID,
  author_id: '11111111-1111-4111-8111-111111111111',
  scope: 'function',
  work_id: WORK,
  function_key: 'chapter',
  target_id: null,
  model_catalog_id: MODEL_ACTIVE,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z'
};

const baseEffective: EffectiveModelResponse = {
  model_catalog_id: MODEL_ACTIVE,
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  connection_type: 'provider',
  source_scope: 'function',
  source_ref: 'chapter',
  fallback_reasons: []
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listModels).mockResolvedValue({ models: [activeModel, disabledModel], total: 2, page: 1, page_size: 100 });
  vi.mocked(listBindings).mockResolvedValue({ bindings: [], total: 0, page: 1, page_size: 20 });
  vi.mocked(getEffective).mockResolvedValue(baseEffective);
  vi.mocked(upsertBinding).mockResolvedValue(baseBinding);
  vi.mocked(deleteBinding).mockResolvedValue({ deleted: true, id: BINDING_ID });
});

function renderSelect() {
  return render(
    <ModelBindingSelect
      scope="function"
      work_id={WORK}
      function_key="chapter"
      effectiveQuery={{ function_key: 'chapter', work_id: WORK }}
      label="章节生成模型"
      description="用于章节生成、续写与修订"
    />
  );
}

describe('ModelBindingSelect', () => {
  it('renders the label, inherit option and enabled models only (no disabled)', async () => {
    renderSelect();
    expect(screen.getByText('章节生成模型')).toBeVisible();
    expect(await screen.findByRole('option', { name: /继承上层/ })).toBeVisible();
    expect(screen.getByRole('option', { name: /GPT-4o Mini/ })).toBeVisible();
    // 只列启用：停用模型不出现在选项中
    expect(screen.queryByRole('option', { name: /停用模型/ })).not.toBeInTheDocument();
  });

  it('shows the effective model, source scope and fallback reasons', async () => {
    vi.mocked(getEffective).mockResolvedValue({
      ...baseEffective,
      model_catalog_id: null,
      model_id: 'gpt-4o',
      source_scope: 'global',
      source_ref: null,
      fallback_reasons: [{ scope: 'function', reason: 'model_disabled' }]
    });
    renderSelect();
    expect(await screen.findByText('全局级')).toBeVisible();
    // 生效模型名来自 effective.model_id（gpt-4o 不在任何 option 文本中唯一），用 data 断言精确定位
    const value = document.querySelector('.model-binding__effective-value');
    expect(value).toHaveTextContent('gpt-4o');
    expect(await screen.findByText(/跳过功能级：模型已停用/)).toBeVisible();
  });

  it('pre-selects the bound model when a binding exists', async () => {
    vi.mocked(listBindings).mockResolvedValue({ bindings: [baseBinding], total: 1, page: 1, page_size: 20 });
    renderSelect();
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue(MODEL_ACTIVE));
  });

  it('upserts a binding when a concrete model is chosen', async () => {
    renderSelect();
    // 等模型 option 渲染完成（loading 期间 select disabled，模型数组为空）
    await screen.findByRole('option', { name: /GPT-4o Mini/ });
    await userEvent.selectOptions(screen.getByRole('combobox'), MODEL_ACTIVE);
    await waitFor(() => expect(upsertBinding).toHaveBeenCalledWith({
      scope: 'function',
      function_key: 'chapter',
      work_id: WORK,
      model_catalog_id: MODEL_ACTIVE
    }));
    expect(await screen.findByText('绑定已保存')).toBeVisible();
  });

  it('deletes the binding when switching to inherit', async () => {
    vi.mocked(listBindings).mockResolvedValue({ bindings: [baseBinding], total: 1, page: 1, page_size: 20 });
    renderSelect();
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveValue(MODEL_ACTIVE));

    await userEvent.selectOptions(screen.getByRole('combobox'), '__inherit__');
    await waitFor(() => expect(deleteBinding).toHaveBeenCalledWith(BINDING_ID));
    expect(await screen.findByText(/已解除本级绑定/)).toBeVisible();
  });

  it('surfaces a save error', async () => {
    vi.mocked(upsertBinding).mockRejectedValue(new Error('网络错误'));
    renderSelect();
    await screen.findByRole('option', { name: /GPT-4o Mini/ });
    await userEvent.selectOptions(screen.getByRole('combobox'), MODEL_ACTIVE);
    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');
  });

  it('shows unset when no model is effective', async () => {
    vi.mocked(getEffective).mockRejectedValue(new Error('MODEL_NOT_CONFIGURED'));
    renderSelect();
    expect(await screen.findByText(/未配置（使用平台默认通道）/)).toBeVisible();
  });

  it('respects the disabled flag', async () => {
    render(
      <ModelBindingSelect
        scope="global"
        label="全局默认模型"
        disabled
      />
    );
    await waitFor(() => expect(screen.getByRole('combobox')).toBeDisabled());
  });
});
