import { describe, expect, it } from 'vitest';
import { ModelSecretService } from './model-secret.service';
import { ModelEncryptionError, ModelDecryptionError } from './model-secret.service';

const KEY = Buffer.concat([Buffer.from([1]), Buffer.alloc(31, 7)]).toString('base64');
const OTHER_KEY = Buffer.concat([Buffer.from([9]), Buffer.alloc(31, 3)]).toString('base64');
const AAD = { authorId: 'a1111111-1111-4111-8111-111111111111', modelCatalogId: 'b2222222-2222-4222-8222-222222222222' };

function svc(key?: string, version = 1): ModelSecretService {
  return new ModelSecretService({ MODEL_CONFIG_ENC_KEY: key, MODEL_CONFIG_ENC_KEY_VERSION: String(version) });
}

describe('ModelSecretService', () => {
  it('encrypts and decrypts a round trip with AAD binding', () => {
    const s = svc(KEY);
    const { ciphertext, keyVersion } = s.encrypt(JSON.stringify({ url: 'https://x.com' }), AAD);
    expect(keyVersion).toBe(1);
    expect(ciphertext).not.toContain('https://x.com');
    expect(s.decrypt(ciphertext, keyVersion, AAD)).toBe(JSON.stringify({ url: 'https://x.com' }));
  });

  it('generates a unique IV per write', () => {
    const s = svc(KEY);
    const a = s.encrypt('same plaintext', AAD).ciphertext;
    const b = s.encrypt('same plaintext', AAD).ciphertext;
    expect(a).not.toBe(b);
  });

  it('rejects tampered ciphertext', () => {
    const s = svc(KEY);
    const { ciphertext, keyVersion } = s.encrypt('secret', AAD);
    expect(() => s.decrypt(ciphertext.slice(0, -2) + 'aa', keyVersion, AAD)).toThrow(ModelDecryptionError);
  });

  it('rejects AAD mismatch (cross-author / cross-entry move)', () => {
    const s = svc(KEY);
    const { ciphertext, keyVersion } = s.encrypt('secret', AAD);
    expect(() =>
      s.decrypt(ciphertext, keyVersion, { ...AAD, authorId: 'c3333333-3333-4333-8333-333333333333' })
    ).toThrow(ModelDecryptionError);
    expect(() =>
      s.decrypt(ciphertext, keyVersion, { ...AAD, modelCatalogId: 'd4444444-4444-4444-8444-444444444444' })
    ).toThrow(ModelDecryptionError);
  });

  it('fails closed when the key is missing', () => {
    const s = svc(undefined);
    expect(s.enabled).toBe(false);
    expect(() => s.encrypt('x', AAD)).toThrow(ModelEncryptionError);
    expect(() => s.decrypt('mcurl:1:a:a:a', 1, AAD)).toThrow(ModelEncryptionError);
  });

  it('fails when decryption uses a different key', () => {
    const s = svc(KEY);
    const { ciphertext, keyVersion } = s.encrypt('secret', AAD);
    const other = svc(OTHER_KEY);
    expect(() => other.decrypt(ciphertext, keyVersion, AAD)).toThrow(ModelDecryptionError);
  });

  it('reads ciphertext from a previous key version', () => {
    const old = svc(OTHER_KEY, 2);
    const { ciphertext } = old.encrypt('legacy', AAD);
    const ring = new ModelSecretService({
      MODEL_CONFIG_ENC_KEY: KEY,
      MODEL_CONFIG_ENC_KEY_VERSION: '3',
      MODEL_CONFIG_ENC_OLD_KEYS: '2:' + OTHER_KEY
    });
    expect(ring.decrypt(ciphertext, 2, AAD)).toBe('legacy');
  });

  it('rejects malformed ciphertext format', () => {
    const s = svc(KEY);
    expect(() => s.decrypt('garbage', 1, AAD)).toThrow(ModelDecryptionError);
  });
});
