import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError, apiRequest } from '../api/client';
import {
  listBindings,
  upsertBinding,
  deleteBinding,
  getEffective,
  getLegacyReport
} from './model-binding-client';

vi.mock('../api/client', () => ({
  apiRequest: vi.fn(),
  ApiError: class ApiError extends Error {}
}));

const mockedApiRequest = vi.mocked(apiRequest);

// 合法 UUID（十六进制）——契约 z.string().uuid() 要求严格 UUID 格式
const AUTHOR = '11111111-1111-4111-8111-111111111111';
const WORK = '22222222-2222-4222-8222-222222222222';
const AGENT = '33333333-3333-4333-8333-333333333333';
const MODEL = '44444444-4444-4444-8444-444444444444';
const BINDING_ID = '55555555-5555-4555-8555-555555555555';

const binding = {
  id: BINDING_ID,
  author_id: AUTHOR,
  scope: 'global',
  work_id: null,
  function_key: null,
  target_id: null,
  model_catalog_id: MODEL,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z'
};

const effective = {
  model_catalog_id: MODEL,
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  connection_type: 'provider',
  source_scope: 'global',
  source_ref: null,
  fallback_reasons: []
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listBindings', () => {
  it('omits empty query params and parses the bare list envelope', async () => {
    mockedApiRequest.mockResolvedValue({ bindings: [binding], total: 1, page: 1, page_size: 20 });

    const res = await listBindings({ scope: 'global' });

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-model-bindings?scope=global',
      expect.anything()
    );
    expect(res.bindings[0]?.model_catalog_id).toBe(MODEL);
  });

  it('carries work_id / function_key / target_id filters and pagination', async () => {
    mockedApiRequest.mockResolvedValue({ bindings: [], total: 0, page: 2, page_size: 10 });

    await listBindings({
      scope: 'function',
      function_key: 'chapter',
      work_id: WORK,
      page: 2,
      page_size: 10
    });

    const call = mockedApiRequest.mock.calls[0];
    expect(call?.[0]).toContain('function_key=chapter');
    expect(call?.[0]).toContain('scope=function');
    expect(call?.[0]).toContain('work_id=' + encodeURIComponent(WORK));
    expect(call?.[0]).toContain('page=2');
    expect(call?.[0]).toContain('page_size=10');
  });
});

describe('upsertBinding', () => {
  it('rejects global bindings that carry scope-specific fields', async () => {
    mockedApiRequest.mockResolvedValue(binding);

    expect(() =>
      upsertBinding({
        scope: 'global',
        work_id: WORK,
        model_catalog_id: MODEL
      } as never)
    ).toThrow();
    expect(mockedApiRequest).not.toHaveBeenCalled();
  });

  it('sends an agent instance binding with target_id and no work_id', async () => {
    mockedApiRequest.mockResolvedValue(binding);

    await upsertBinding({
      scope: 'function',
      function_key: 'agent',
      target_id: AGENT,
      model_catalog_id: MODEL
    });

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-model-bindings',
      expect.anything(),
      expect.objectContaining({ method: 'PUT' })
    );
    const body = JSON.parse((mockedApiRequest.mock.calls[0]?.[2]?.body as string) ?? '{}');
    expect(body).toEqual({
      scope: 'function',
      function_key: 'agent',
      target_id: AGENT,
      model_catalog_id: MODEL
    });
  });

  it('rejects built-in function keys without work_id and with target_id', async () => {
    mockedApiRequest.mockResolvedValue(binding);

    expect(() =>
      upsertBinding({
        scope: 'function',
        function_key: 'chapter',
        target_id: AGENT,
        model_catalog_id: MODEL
      } as never)
    ).toThrow();
    expect(mockedApiRequest).not.toHaveBeenCalled();
  });

  it('accepts a built-in function binding with work_id', async () => {
    mockedApiRequest.mockResolvedValue(binding);

    await upsertBinding({
      scope: 'function',
      function_key: 'chapter',
      work_id: WORK,
      model_catalog_id: MODEL
    });

    const body = JSON.parse((mockedApiRequest.mock.calls[0]?.[2]?.body as string) ?? '{}');
    expect(body.work_id).toBe(WORK);
    expect(body.target_id).toBeUndefined();
  });
});

describe('deleteBinding', () => {
  it('issues a DELETE against the binding id and parses the envelope', async () => {
    mockedApiRequest.mockResolvedValue({ deleted: true, id: BINDING_ID });

    const res = await deleteBinding(BINDING_ID);

    expect(mockedApiRequest).toHaveBeenCalledWith(
      `/api/v1/ai-model-bindings/${BINDING_ID}`,
      expect.anything(),
      expect.objectContaining({ method: 'DELETE' })
    );
    expect(res).toEqual({ deleted: true, id: BINDING_ID });
  });
});

describe('getEffective', () => {
  it('requests the knowledge agent chain without work context', async () => {
    mockedApiRequest.mockResolvedValue(effective);

    const res = await getEffective({ knowledge_agent: true });

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-model-bindings/effective?knowledge_agent=true',
      expect.anything()
    );
    expect(res.source_scope).toBe('global');
  });
  it('builds agent / workflow / built-in contexts', async () => {
    mockedApiRequest.mockResolvedValue({
      ...effective,
      model_catalog_id: null,
      provider: 'openai',
      model_id: 'gpt-4o',
      source_scope: 'legacy',
      fallback_reasons: [{ scope: 'function', reason: 'binding_missing' }]
    });

    const res = await getEffective({
      agent_id: AGENT,
      work_id: WORK
    });

    const url = mockedApiRequest.mock.calls[0]?.[0] ?? '';
    expect(url).toContain('agent_id=' + encodeURIComponent(AGENT));
    expect(url).toContain('work_id=' + encodeURIComponent(WORK));
    expect(res.fallback_reasons).toHaveLength(1);
    expect(res.model_catalog_id).toBeNull();
  });

  it('keeps ApiError identity for transport failures', async () => {
    mockedApiRequest.mockRejectedValue(new ApiError(503, 'MODEL_ENCRYPTION_NOT_CONFIGURED', '未配置密钥', undefined, 'req-9'));
    await expect(getEffective()).rejects.toBeInstanceOf(ApiError);
  });
});

describe('getLegacyReport', () => {
  it('requests the read-only legacy report path and parses the response', async () => {
    mockedApiRequest.mockResolvedValue({
      items: [
        {
          id: AGENT,
          source: 'agent',
          legacy_model_id: 'gpt-4o-mini',
          label: '章节 Agent',
          match_status: 'matched',
          matched_catalog_id: MODEL,
          matched_model_id: 'gpt-4o-mini',
          unmatched_reason: null
        },
        {
          id: 'global',
          source: 'global',
          legacy_model_id: '',
          label: null,
          match_status: 'unmatched',
          matched_catalog_id: null,
          matched_model_id: null,
          unmatched_reason: 'legacy_value_invalid'
        }
      ],
      matched_count: 1,
      unmatched_count: 1
    });

    const res = await getLegacyReport();

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-model-bindings/legacy-report',
      expect.anything()
    );
    expect(res.matched_count).toBe(1);
    expect(res.unmatched_count).toBe(1);
    expect(res.items[0]?.source).toBe('agent');
    expect(res.items[1]?.unmatched_reason).toBe('legacy_value_invalid');
  });
});
