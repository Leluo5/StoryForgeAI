import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { WorkModelSettingsDialog } from './work-model-settings-dialog';
import { listModels } from '../agent/model-client';
import { deleteBinding, getEffective, listBindings, upsertBinding } from '../agent/model-binding-client';

vi.mock('../agent/model-client', () => ({ listModels: vi.fn() }));
vi.mock('../agent/model-binding-client', () => ({
  listBindings: vi.fn(),
  upsertBinding: vi.fn(),
  deleteBinding: vi.fn(),
  getEffective: vi.fn()
}));

const WORK = '22222222-2222-4222-8222-222222222222';
const MODEL = '44444444-4444-4444-8444-444444444444';
const BINDING_ID = '55555555-5555-4555-8555-555555555555';

const model = {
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
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listModels).mockResolvedValue({ models: [model], total: 1, page: 1, page_size: 100 });
  vi.mocked(listBindings).mockResolvedValue({ bindings: [], total: 0, page: 1, page_size: 20 });
  vi.mocked(upsertBinding).mockResolvedValue({
    id: BINDING_ID,
    author_id: '11111111-1111-4111-8111-111111111111',
    scope: 'work',
    work_id: WORK,
    function_key: null,
    target_id: null,
    model_catalog_id: MODEL,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z'
  });
  vi.mocked(deleteBinding).mockResolvedValue({ deleted: true, id: BINDING_ID });
  vi.mocked(getEffective).mockResolvedValue({
    model_catalog_id: null,
    provider: 'openai',
    model_id: 'gpt-4o',
    connection_type: 'provider',
    source_scope: 'global',
    source_ref: null,
    fallback_reasons: [{ scope: 'work', reason: 'binding_missing' }]
  });
});

describe('WorkModelSettingsDialog', () => {
  it('renders the dialog title and work-level select', async () => {
    render(<WorkModelSettingsDialog workId={WORK} workTitle="测试作品" onClose={() => {}} />);
    expect(await screen.findByText(/模型设置 · 测试作品/)).toBeVisible();
    expect(screen.getByText('作品默认模型')).toBeVisible();
    expect(screen.getByText(/未设置则继承全局默认/)).toBeVisible();
  });

  it('queries effective with work_id only (作品级链)', async () => {
    render(<WorkModelSettingsDialog workId={WORK} workTitle="测试作品" onClose={() => {}} />);
    await waitFor(() => expect(getEffective).toHaveBeenCalledWith({ work_id: WORK }));
  });

  it('shows inherited source and fallback reason', async () => {
    render(<WorkModelSettingsDialog workId={WORK} workTitle="测试作品" onClose={() => {}} />);
    expect(await screen.findByText('全局级')).toBeVisible();
    expect(await screen.findByText(/跳过作品级：无本级绑定/)).toBeVisible();
  });

  it('saves a work-level binding on model select', async () => {
    render(<WorkModelSettingsDialog workId={WORK} workTitle="测试作品" onClose={() => {}} />);
    await screen.findByRole('option', { name: /GPT-4o Mini/ });
    await userEvent.selectOptions(screen.getByRole('combobox'), MODEL);
    await waitFor(() => expect(upsertBinding).toHaveBeenCalledWith({
      scope: 'work',
      work_id: WORK,
      model_catalog_id: MODEL
    }));
    expect(await screen.findByText('绑定已保存')).toBeVisible();
  });
});
