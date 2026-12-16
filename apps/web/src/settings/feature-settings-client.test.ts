import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  getFeatureSettings,
  resetFeatureSetting,
  updateFeatureSettings
} from './feature-settings-client';
import { buildTestSnapshot } from './test-fixtures';

const snapshot = buildTestSnapshot({ 'writing.autosave_delay_ms': 900 });

function stubFetch(payload: unknown, ok = true, status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => ({ ok, status, json: async () => payload }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('功能设置客户端', () => {
  it('GET 返回带凭证的快照请求', async () => {
    const fetchMock = stubFetch({ data: snapshot, request_id: 'r1' });
    const result = await getFeatureSettings();
    expect(result.values['writing.autosave_delay_ms']).toBe(900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/feature-settings');
    expect(init.credentials).toBe('include');
  });

  it('PUT 提交 values 并带 CSRF 头', async () => {
    const fetchMock = stubFetch({ data: snapshot, request_id: 'r2' });
    await updateFeatureSettings({ values: { 'writing.autosave_delay_ms': 900 } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/feature-settings');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ values: { 'writing.autosave_delay_ms': 900 } });
    expect((init.headers as Record<string, string>)['x-csrf-token']).toBeDefined();
  });

  it('DELETE 对键做 URL 编码', async () => {
    const fetchMock = stubFetch({ data: snapshot, request_id: 'r3' });
    await resetFeatureSetting('writing.autosave_delay_ms');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/feature-settings/writing.autosave_delay_ms');
    expect(init.method).toBe('DELETE');
  });

  it('业务错误码保留在 details.code 供页面映射', async () => {
    stubFetch({
      error: {
        code: 'CONFLICT',
        message: '设置项已锁定',
        details: { code: 'FEATURE_SETTING_READONLY' }
      },
      request_id: 'r4'
    }, false, 409);
    await expect(updateFeatureSettings({ values: { 'character.alias_max': 12 } })).rejects.toMatchObject({
      status: 409,
      details: { code: 'FEATURE_SETTING_READONLY' }
    });
    await expect(updateFeatureSettings({ values: { 'character.alias_max': 12 } })).rejects.toBeInstanceOf(ApiError);
  });
});
