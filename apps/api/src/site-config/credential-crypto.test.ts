import { describe, expect, it } from 'vitest';
import {
  CREDENTIAL_CIPHERTEXT_PREFIX,
  CredentialCrypto,
  CredentialCryptoError,
  CredentialDecryptionError,
  isEncryptedCredential,
  parseCredentialOldKeys,
  resolveCredentialCryptoConfig
} from './credential-crypto';

// 06 域 T1.2：AES-256-GCM 应用层加密（不触库，纯单测）。测试只用假密钥。
const KEY_V1 = 'test-only-key-v1-0123456789abcdef';
const KEY_V2 = 'test-only-key-v2-fedcba9876543210';

const v1 = () => new CredentialCrypto(resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: KEY_V1 })!);

describe('credential-crypto', () => {
  it('未配置密钥时加密关闭，读写原样透传（开发/测试与改造前一致）', () => {
    const crypto = new CredentialCrypto(resolveCredentialCryptoConfig({}));
    expect(crypto.enabled).toBe(false);
    expect(crypto.encrypt('sk-plain')).toBe('sk-plain');
    expect(crypto.decrypt('sk-plain')).toBe('sk-plain');
  });

  it('密文带版本前缀，可解密回原值', () => {
    const crypto = v1();
    const ciphertext = crypto.encrypt('sk-plain-value');
    expect(isEncryptedCredential(ciphertext)).toBe(true);
    expect(ciphertext.startsWith(`${CREDENTIAL_CIPHERTEXT_PREFIX}:v1:`)).toBe(true);
    // 密文里不得出现明文
    expect(ciphertext).not.toContain('sk-plain-value');
    expect(crypto.decrypt(ciphertext)).toBe('sk-plain-value');
  });

  it('每次加密使用随机 IV（同明文两次密文不同）', () => {
    const crypto = v1();
    expect(crypto.encrypt('same')).not.toBe(crypto.encrypt('same'));
  });

  it('加密幂等：已加密值不会被二次加密', () => {
    const crypto = v1();
    const once = crypto.encrypt('sk-once');
    expect(crypto.encrypt(once)).toBe(once);
  });

  it('密钥轮换：旧版本密文在切换窗口内仍可解，新写入用新版本', () => {
    const old = v1();
    const ciphertext = old.encrypt('pat-rotate');
    const rotated = new CredentialCrypto(
      resolveCredentialCryptoConfig({
        CREDENTIAL_ENCRYPTION_KEY: KEY_V2,
        CREDENTIAL_ENCRYPTION_KEY_VERSION: 'v2',
        CREDENTIAL_ENCRYPTION_OLD_KEYS: `v1:${KEY_V1}`
      })!
    );
    expect(rotated.currentVersion).toBe('v2');
    expect(rotated.decrypt(ciphertext)).toBe('pat-rotate');
    expect(rotated.encrypt('new-value').startsWith(`${CREDENTIAL_CIPHERTEXT_PREFIX}:v2:`)).toBe(true);
  });

  it('错误密钥 / 未知版本 / 无密钥解密都抛错，且错误信息不含明文', () => {
    const ciphertext = v1().encrypt('sk-secret-should-not-leak');
    const wrongKey = new CredentialCrypto(
      resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: KEY_V2 })!
    );
    expect(() => wrongKey.decrypt(ciphertext)).toThrow(CredentialDecryptionError);
    const disabled = new CredentialCrypto(null);
    expect(() => disabled.decrypt(ciphertext)).toThrow(/未配置 CREDENTIAL_ENCRYPTION_KEY/);
    const unknownVersion = new CredentialCrypto(
      resolveCredentialCryptoConfig({
        CREDENTIAL_ENCRYPTION_KEY: KEY_V1,
        CREDENTIAL_ENCRYPTION_KEY_VERSION: 'v9'
      })!
    );
    expect(() => unknownVersion.decrypt(ciphertext)).toThrow(/v1/);
    for (const crypto of [wrongKey, unknownVersion]) {
      try {
        crypto.decrypt(ciphertext);
      } catch (error) {
        expect((error as Error).message).not.toContain('sk-secret-should-not-leak');
      }
    }
  });

  it('密文格式非法直接抛错（不把原文当明文返回）', () => {
    const crypto = v1();
    expect(() => crypto.decrypt('sfenc:v1:only-three-parts')).toThrow(CredentialDecryptionError);
    expect(() => crypto.decrypt('sfenc:v1:aaaa:bbbb:cccc')).toThrow(CredentialDecryptionError);
  });

  it('密钥配置校验：长度不足 / 版本非法 / 旧密钥重复都拒绝', () => {
    expect(() => resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: 'short-key' })).toThrow(
      CredentialCryptoError
    );
    expect(() =>
      resolveCredentialCryptoConfig({ CREDENTIAL_ENCRYPTION_KEY: KEY_V1, CREDENTIAL_ENCRYPTION_KEY_VERSION: '1' })
    ).toThrow(/KEY_VERSION/);
    expect(() => parseCredentialOldKeys('v1')).toThrow(/OLD_KEYS/);
    expect(() => parseCredentialOldKeys(`v1:${KEY_V1},v1:${KEY_V2}`)).toThrow(/重复/);
    expect(parseCredentialOldKeys(`v1:${KEY_V1},v0:${KEY_V2}`).get('v0')).toBe(KEY_V2);
  });
});
