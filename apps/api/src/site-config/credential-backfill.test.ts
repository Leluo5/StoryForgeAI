import { describe, expect, it } from 'vitest';
import { CredentialCrypto, resolveCredentialCryptoConfig } from './credential-crypto';
import {
  assertBackfillCryptoReady,
  transformCredentialRow,
  type SiteConfigCredentialRow
} from './credential-backfill';

// 06 域 T1.2：存量回填纯逻辑（不触库）。测试只用假密钥与假凭据。
const KEY = 'test-only-key-backfill-0123456789';
const crypto = new CredentialCrypto(resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: KEY })!);

const row: SiteConfigCredentialRow = {
  id: '11111111-1111-1111-1111-111111111111',
  llm_config: { base_url: 'https://llm.example.com', model: 'gpt-test', api_key: 'sk-plain' },
  platform_credentials: {
    coze: { base_url: 'https://api.coze.cn', pat: 'pat-plain' },
    flowise: { base_url: 'https://flowise.example.com', api_key: 'fl-plain' },
    fastgpt: { base_url: 'https://fastgpt.example.com', dataset_id: 'ds-1', api_key: 'fg-plain' },
    n8n: { webhook_url: 'https://n8n.example.com/webhook', token: 'n8n-plain' }
  }
};

describe('credential-backfill', () => {
  it('加密只改密钥字段，非密钥字段保持明文', () => {
    const result = transformCredentialRow(row, crypto, 'encrypt');
    expect(result.changed).toBe(true);
    const llm = result.llm_config as Record<string, string>;
    expect(llm.base_url).toBe('https://llm.example.com');
    expect(llm.model).toBe('gpt-test');
    expect(llm.api_key).toMatch(/^sfenc:v1:/);
    const platform = result.platform_credentials as Record<string, Record<string, string>>;
    expect(platform.coze!.base_url).toBe('https://api.coze.cn');
    expect(platform.coze!.pat).toMatch(/^sfenc:v1:/);
    expect(platform.fastgpt!.dataset_id).toBe('ds-1');
    expect(platform.n8n!.webhook_url).toBe('https://n8n.example.com/webhook');
    expect(JSON.stringify(result)).not.toContain('sk-plain');
    expect(JSON.stringify(result)).not.toContain('pat-plain');
  });

  it('可重跑：已加密行再次执行 changed=false', () => {
    const once = transformCredentialRow(row, crypto, 'encrypt');
    const twice = transformCredentialRow(
      { id: row.id, llm_config: once.llm_config, platform_credentials: once.platform_credentials },
      crypto,
      'encrypt'
    );
    expect(twice.changed).toBe(false);
  });

  it('解密方向可还原明文（轮换 / 回滚演练）', () => {
    const encrypted = transformCredentialRow(row, crypto, 'encrypt');
    const decrypted = transformCredentialRow(
      { id: row.id, llm_config: encrypted.llm_config, platform_credentials: encrypted.platform_credentials },
      crypto,
      'decrypt'
    );
    expect(decrypted.changed).toBe(true);
    const llm = decrypted.llm_config as Record<string, string>;
    expect(llm.api_key).toBe('sk-plain');
    const platform = decrypted.platform_credentials as Record<string, Record<string, string>>;
    expect(platform.coze!.pat).toBe('pat-plain');
    expect(platform.n8n!.token).toBe('n8n-plain');
  });

  it('空配置行不产生改动', () => {
    const result = transformCredentialRow(
      { id: row.id, llm_config: null, platform_credentials: null },
      crypto,
      'encrypt'
    );
    expect(result.changed).toBe(false);
  });

  it('无密钥时拒绝回填（显式失败，不静默落明文）', () => {
    const disabled = new CredentialCrypto(null);
    expect(() => assertBackfillCryptoReady(disabled)).toThrow(/CREDENTIAL_ENCRYPTION_KEY/);
    expect(() => assertBackfillCryptoReady(crypto)).not.toThrow();
  });
});
