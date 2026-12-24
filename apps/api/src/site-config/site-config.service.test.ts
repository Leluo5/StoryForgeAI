import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { SiteConfigEntity } from '../database/site-config.entity';
import { CredentialCrypto, resolveCredentialCryptoConfig } from './credential-crypto';
import { SiteConfigService } from './site-config.service';

let fixture: WritingFixture;

beforeEach(async () => {
  fixture = await createWritingFixture();
});
afterEach(() => destroyWritingFixture(fixture));

describe('SiteConfigService (F4 作者级)', () => {
  it('returns defaults when no config exists', async () => {
    const service = new SiteConfigService(fixture.dataSource);
    const config = await service.getConfig(fixture.authorId);
    expect(config.site_name).toBe('我的创作站');
    expect(config.theme).toBe('light');
    expect(config.llm_config).toEqual({ api_key_configured: false });
    expect(config.platform_credentials).toEqual({});
  });

  it('upserts nested fields and never echoes secrets on read', async () => {
    const service = new SiteConfigService(fixture.dataSource);
    await service.updateConfig(fixture.authorId, {
      site_name: '我的站',
      site_description: '创作站',
      theme: 'dark',
      llm_config: { base_url: 'https://llm', api_key: 'sk-1', model: 'gpt-4o' },
      platform_credentials: {
        coze: { base_url: 'https://api.coze.cn', pat: 'pat-1' },
        flowise: { base_url: 'https://flowise', api_key: 'fk' }
      }
    });

    const config = await service.getConfig(fixture.authorId);
    expect(config.site_name).toBe('我的站');
    expect(config.llm_config).toEqual({
      base_url: 'https://llm',
      model: 'gpt-4o',
      api_key_configured: true
    });
    expect(config.platform_credentials.coze).toEqual({
      base_url: 'https://api.coze.cn',
      pat_configured: true
    });
    expect(config.platform_credentials.flowise).toEqual({
      base_url: 'https://flowise',
      api_key_configured: true
    });
    expect(config.platform_credentials.n8n).toBeUndefined();
    // 响应脱敏：任何密钥字段都不得回读
    expect(JSON.stringify(config)).not.toContain('sk-1');
    expect(JSON.stringify(config)).not.toContain('pat-1');
    expect(JSON.stringify(config)).not.toContain('fk');
  });

  it('partial update preserves other fields', async () => {
    const service = new SiteConfigService(fixture.dataSource);
    await service.updateConfig(fixture.authorId, { site_name: '原名', site_description: '原描述' });
    await service.updateConfig(fixture.authorId, { site_name: '新名' });

    const config = await service.getConfig(fixture.authorId);
    expect(config.site_name).toBe('新名');
    expect(config.site_description).toBe('原描述');
  });

  it('getPlatformCredentials returns {} when absent', async () => {
    const service = new SiteConfigService(fixture.dataSource);
    expect(await service.getPlatformCredentials(fixture.authorId)).toEqual({});
  });

  it('getPlatformCredentials returns saved credentials', async () => {
    const service = new SiteConfigService(fixture.dataSource);
    await service.updateConfig(fixture.authorId, {
      platform_credentials: { fastgpt: { base_url: 'https://fastgpt', api_key: 'fk', dataset_id: 'ds1' } }
    });
    const creds = await service.getPlatformCredentials(fixture.authorId);
    expect(creds.fastgpt?.api_key).toBe('fk');
    expect(creds.fastgpt?.dataset_id).toBe('ds1');
  });

  // 06 域 T1.2（D-2=B）：配置密钥后库内为密文、消费方读到明文、响应仍脱敏
  it('encrypts secrets at rest and decrypts only for internal consumers', async () => {
    const crypto = new CredentialCrypto(
      resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: 'test-only-service-key-0123456789' })!
    );
    const service = new SiteConfigService(fixture.dataSource, crypto);
    await service.updateConfig(fixture.authorId, {
      llm_config: { base_url: 'https://llm', api_key: 'sk-at-rest', model: 'gpt-4o' },
      platform_credentials: { coze: { base_url: 'https://api.coze.cn', pat: 'pat-at-rest' } }
    });

    const row = await fixture.dataSource
      .getRepository(SiteConfigEntity)
      .findOneByOrFail({ author_id: fixture.authorId });
    const llm = row.llm_config as Record<string, string>;
    const platform = row.platform_credentials as Record<string, Record<string, string>>;
    expect(llm.api_key).toMatch(/^sfenc:v1:/);
    expect(platform.coze!.pat).toMatch(/^sfenc:v1:/);
    expect(JSON.stringify(row.llm_config)).not.toContain('sk-at-rest');
    expect(JSON.stringify(row.platform_credentials)).not.toContain('pat-at-rest');

    // 消费方（channel / client）读取时透明解密
    const creds = await service.getPlatformCredentials(fixture.authorId);
    expect(creds.coze?.pat).toBe('pat-at-rest');

    // 读取响应仍是脱敏形状，不含明文也不含密文
    const masked = await service.getConfig(fixture.authorId);
    expect(masked.llm_config.api_key_configured).toBe(true);
    expect(masked.platform_credentials.coze?.pat_configured).toBe(true);
    expect(JSON.stringify(masked)).not.toContain('sk-at-rest');
    expect(JSON.stringify(masked)).not.toContain('sfenc:');
  });

  it('partial update keeps encrypted value without re-encrypting', async () => {
    const crypto = new CredentialCrypto(
      resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: 'test-only-service-key-0123456789' })!
    );
    const service = new SiteConfigService(fixture.dataSource, crypto);
    await service.updateConfig(fixture.authorId, { platform_credentials: { n8n: { token: 'n8n-at-rest' } } });
    await service.updateConfig(fixture.authorId, { site_name: '只改名' });

    const row = await fixture.dataSource
      .getRepository(SiteConfigEntity)
      .findOneByOrFail({ author_id: fixture.authorId });
    const token = (row.platform_credentials as Record<string, Record<string, string>>).n8n!.token!;
    expect(token).toMatch(/^sfenc:v1:/);
    expect((await service.getPlatformCredentials(fixture.authorId)).n8n?.token).toBe('n8n-at-rest');
  });
});
