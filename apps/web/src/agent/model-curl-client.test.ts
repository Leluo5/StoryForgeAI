import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError, apiRequest } from '../api/client';
import { previewCurl, importCurl, replaceCurl } from './model-curl-client';

vi.mock('../api/client', () => ({
  apiRequest: vi.fn(),
  ApiError: class ApiError extends Error {}
}));

const mockedApiRequest = vi.mocked(apiRequest);

const MODEL_ID = '11111111-1111-4111-8111-111111111111';

/** 脱敏摘要（与真实响应形状一致，契约解析用） */
const summary = {
  method: 'POST',
  host: 'api.example-llm.com',
  path: '/v1/chat/completions',
  headers: ['Authorization', 'Content-Type'],
  body_fields: ['model', 'messages'],
  model: 'gpt-4o-mini',
  auth: 'bearer' as const,
  has_credential: true
};

const preview = {
  summary,
  suggested: { model_id: 'gpt-4o-mini', provider: 'openai' as const }
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('previewCurl', () => {
  it('posts the curl text to the preview endpoint and returns a desensitized summary', async () => {
    mockedApiRequest.mockResolvedValue(preview);

    const res = await previewCurl('curl -X POST https://api.example-llm.com/v1/chat/completions');

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-models/curl/preview',
      expect.anything(),
      expect.objectContaining({ method: 'POST' })
    );
    const body = JSON.parse((mockedApiRequest.mock.calls[0]?.[2]?.body as string) ?? '{}');
    expect(Object.keys(body)).toEqual(['curl']);
    expect(res.summary.has_credential).toBe(true);
    // 脱敏：摘要只含名称/字段名，不含请求头值或请求体值
    expect(res.summary.headers).toEqual(['Authorization', 'Content-Type']);
    expect(res.summary.body_fields).toEqual(['model', 'messages']);
  });

  it('keeps ApiError identity for transport failures', async () => {
    mockedApiRequest.mockRejectedValue(new ApiError(422, 'CURL_PARSE_FAILED', '无法解析', undefined, 'req-1'));
    await expect(previewCurl('not a curl')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('importCurl', () => {
  it('sends the full import input and returns the created entry with connection type', async () => {
    mockedApiRequest.mockResolvedValue({
      model_id: MODEL_ID,
      connection_type: 'curl_openai_chat',
      summary
    });

    const res = await importCurl({
      curl: 'curl -X POST https://api.example-llm.com/v1/chat/completions',
      name: '示例模型',
      model_id: 'gpt-4o-mini'
    });

    expect(mockedApiRequest).toHaveBeenCalledWith(
      '/api/v1/ai-models/curl',
      expect.anything(),
      expect.objectContaining({ method: 'POST' })
    );
    const body = JSON.parse((mockedApiRequest.mock.calls[0]?.[2]?.body as string) ?? '{}');
    expect(body).toEqual({
      curl: 'curl -X POST https://api.example-llm.com/v1/chat/completions',
      name: '示例模型',
      model_id: 'gpt-4o-mini'
    });
    expect(res.connection_type).toBe('curl_openai_chat');
  });
});

describe('replaceCurl', () => {
  it('puts the replacement curl against the model-scoped endpoint', async () => {
    mockedApiRequest.mockResolvedValue({ model_id: MODEL_ID, summary });

    const res = await replaceCurl(MODEL_ID, 'curl -X POST https://api.example-llm.com/v1/chat/completions');

    expect(mockedApiRequest).toHaveBeenCalledWith(
      `/api/v1/ai-models/${MODEL_ID}/curl`,
      expect.anything(),
      expect.objectContaining({ method: 'PUT' })
    );
    const body = JSON.parse((mockedApiRequest.mock.calls[0]?.[2]?.body as string) ?? '{}');
    expect(Object.keys(body)).toEqual(['curl']);
    expect(res.summary.model).toBe('gpt-4o-mini');
  });
});
