import { describe, expect, it } from 'vitest';
import {
  getSiteConfigResponseSchema,
  siteConfigResponseSchema,
  updateSiteConfigRequestSchema
} from './site-config';

// F4 作者级站点设置契约 + 06 域 T1.1 响应脱敏：
// 读取只回传非密钥字段与 *_configured 布尔位；写入仍接受完整值；旧字段缺失不抛错。
describe('site-config contracts', () => {
  it('produces masked defaults for empty llm_config and platform_credentials', () => {
    const parsed = siteConfigResponseSchema.parse({
      site_name: '我的创作站',
      site_description: '',
      theme: 'light'
    });
    expect(parsed.llm_config).toEqual({ api_key_configured: false });
    expect(parsed.platform_credentials).toEqual({});
  });

  it('rejects invalid theme', () => {
    expect(() =>
      siteConfigResponseSchema.parse({ site_name: 'x', site_description: '', theme: 'blue' })
    ).toThrow();
  });

  it('read shape keeps non-secret fields and configured flags only', () => {
    const parsed = siteConfigResponseSchema.parse({
      site_name: '站点',
      site_description: '描述',
      theme: 'dark',
      llm_config: { base_url: 'https://llm', model: 'gpt-4o', api_key_configured: true },
      platform_credentials: {
        coze: { base_url: 'https://api.coze.cn', pat_configured: true },
        flowise: { base_url: 'https://flowise', api_key_configured: true },
        fastgpt: { base_url: 'https://fastgpt', dataset_id: 'ds1', api_key_configured: false },
        n8n: { webhook_url: 'https://n8n', token_configured: true }
      }
    });
    expect(parsed.theme).toBe('dark');
    expect(parsed.llm_config.base_url).toBe('https://llm');
    expect(parsed.llm_config.api_key_configured).toBe(true);
    expect(parsed.platform_credentials.coze?.pat_configured).toBe(true);
    expect(parsed.platform_credentials.fastgpt?.dataset_id).toBe('ds1');
    // 读取形状不含密钥字段：即使上游误塞原值也会被 schema 丢弃
    const withLeak = siteConfigResponseSchema.parse({
      site_name: '站点',
      site_description: '',
      theme: 'light',
      llm_config: { api_key: 'sk-should-not-pass' },
      platform_credentials: { coze: { pat: 'pat-should-not-pass' } }
    });
    expect('api_key' in withLeak.llm_config).toBe(false);
    expect('pat' in (withLeak.platform_credentials.coze ?? {})).toBe(false);
  });

  it('parses legacy read response without crashing (secret fields absent, flags default false)', () => {
    // 旧服务端响应（无 *_configured）与「密钥字段缺失」都必须可解析，缺省即未配置
    const parsed = getSiteConfigResponseSchema.parse({
      config: {
        site_name: '旧站',
        site_description: '',
        theme: 'light',
        llm_config: { base_url: 'https://llm' },
        platform_credentials: { n8n: { webhook_url: 'https://n8n' } }
      }
    });
    expect((parsed.config.llm_config as Record<string, unknown>).api_key).toBeUndefined();
    expect(parsed.config.llm_config.api_key_configured).toBe(false);
    expect(parsed.config.platform_credentials.n8n?.token_configured).toBe(false);
  });

  it('update requires at least one field', () => {
    expect(() => updateSiteConfigRequestSchema.parse({})).toThrow();
  });

  it('update still accepts full secret values with partial nested objects', () => {
    const parsed = updateSiteConfigRequestSchema.parse({
      site_name: '新名',
      llm_config: { api_key: 'sk-2' },
      platform_credentials: { coze: { pat: 'pat_2' } }
    });
    expect(parsed.site_name).toBe('新名');
    expect(parsed.llm_config?.api_key).toBe('sk-2');
    expect(parsed.platform_credentials?.coze?.pat).toBe('pat_2');
  });

  it('get response requires config object', () => {
    const parsed = getSiteConfigResponseSchema.parse({
      config: { site_name: 'a', site_description: '', theme: 'light' }
    });
    expect(parsed.config.site_name).toBe('a');
  });
});
