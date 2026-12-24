// 06 域 T1.2（D-2=B）：站点凭据应用层加密（AES-256-GCM）。
// 口径：
// - 只用 Node 内置 crypto，不自造密码学；算法 aes-256-gcm，随机 12 字节 IV，16 字节认证标签。
// - 密钥只来自 env（CREDENTIAL_ENCRYPTION_KEY，≥32 字符），不设源码默认值；
//   生产缺失由 env schema 直接启动失败（见 config/env.ts 的 superRefine）。
// - KDF：scrypt(secret, salt = `storyforge/credential:<版本>`, keylen = 32, N=16384, r=8, p=1)；
//   参数写死在代码并登记在部署手册「凭据加密密钥台账与轮换」。
// - 密文格式：`sfenc:<密钥版本>:<iv>:<tag>:<密文>`（base64url），版本号在头部，支持轮换期双读。
// - 未配置密钥（开发 / 测试）时加密开关关闭：写入保持明文、读取原样返回，行为与改造前一致；
//   生产缺密钥会启动失败，不会静默落明文。
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

export const CREDENTIAL_CIPHERTEXT_PREFIX = 'sfenc';
export const DEFAULT_CREDENTIAL_KEY_VERSION = 'v1';
export const CREDENTIAL_KEY_MIN_LENGTH = 32;

/** scrypt 参数（写进部署手册，轮换 / 排障时按此复算） */
export const CREDENTIAL_KDF_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const KDF_SALT_PREFIX = 'storyforge/credential';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_VERSION_PATTERN = /^v[0-9]{1,3}$/;

export class CredentialCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialCryptoError';
  }
}

/** 解密失败（密钥缺失 / 版本未知 / 认证标签不匹配）：不得把密文当明文返回给上游 */
export class CredentialDecryptionError extends CredentialCryptoError {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialDecryptionError';
  }
}

/** env 形状（只声明本模块需要的键，便于测试注入） */
export interface CredentialCryptoEnv {
  CREDENTIAL_ENCRYPTION_KEY?: string | undefined;
  CREDENTIAL_ENCRYPTION_KEY_VERSION?: string | undefined;
  /** 轮换窗口内的旧密钥，格式 `v1:<secret>,v0:<secret>`，split 首个冒号 */
  CREDENTIAL_ENCRYPTION_OLD_KEYS?: string | undefined;
}

export interface CredentialCryptoConfig {
  /** 当前写入使用的密钥版本 */
  currentVersion: string;
  /** 版本 → 密钥材料（含当前与旧密钥，读取时按密文头部版本选择） */
  keys: ReadonlyMap<string, string>;
}

/** 解析旧密钥串；格式非法直接抛错（配置错误不静默降级） */
export function parseCredentialOldKeys(raw: string | undefined): Map<string, string> {
  const keys = new Map<string, string>();
  if (!raw || raw.trim() === '') return keys;
  for (const entry of raw.split(',')) {
    const item = entry.trim();
    if (item === '') continue;
    const separator = item.indexOf(':');
    if (separator <= 0) {
      throw new CredentialCryptoError('CREDENTIAL_ENCRYPTION_OLD_KEYS 格式非法（应为 vX:<secret>，逗号分隔）');
    }
    const version = item.slice(0, separator).trim();
    const secret = item.slice(separator + 1).trim();
    if (!KEY_VERSION_PATTERN.test(version) || secret.length < CREDENTIAL_KEY_MIN_LENGTH) {
      throw new CredentialCryptoError('CREDENTIAL_ENCRYPTION_OLD_KEYS 含非法版本号或过短密钥');
    }
    if (keys.has(version)) {
      throw new CredentialCryptoError(`CREDENTIAL_ENCRYPTION_OLD_KEYS 版本重复：${version}`);
    }
    keys.set(version, secret);
  }
  return keys;
}

/** 从 env 形状解析密钥环；未配置当前密钥返回 null（加密关闭） */
export function resolveCredentialCryptoConfig(source: CredentialCryptoEnv): CredentialCryptoConfig | null {
  const current = source.CREDENTIAL_ENCRYPTION_KEY?.trim();
  if (!current) return null;
  if (current.length < CREDENTIAL_KEY_MIN_LENGTH) {
    throw new CredentialCryptoError(`CREDENTIAL_ENCRYPTION_KEY 长度不足 ${CREDENTIAL_KEY_MIN_LENGTH} 字符`);
  }
  const version = source.CREDENTIAL_ENCRYPTION_KEY_VERSION?.trim() || DEFAULT_CREDENTIAL_KEY_VERSION;
  if (!KEY_VERSION_PATTERN.test(version)) {
    throw new CredentialCryptoError('CREDENTIAL_ENCRYPTION_KEY_VERSION 格式非法（应为 vX，如 v1 / v2）');
  }
  const keys = parseCredentialOldKeys(source.CREDENTIAL_ENCRYPTION_OLD_KEYS);
  if (keys.has(version)) {
    throw new CredentialCryptoError(`CREDENTIAL_ENCRYPTION_OLD_KEYS 不得包含当前版本 ${version}`);
  }
  keys.set(version, current);
  return { currentVersion: version, keys };
}

/** 是否为本站加密格式（用于回填脚本判断是否需要加密 / 解密） */
export function isEncryptedCredential(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(`${CREDENTIAL_CIPHERTEXT_PREFIX}:`);
}

/** 凭据加解密器：配置为 null 时 enabled=false，读写原样透传（开发/测试行为与改造前一致） */
export class CredentialCrypto {
  private readonly keyCache = new Map<string, Buffer>();

  constructor(private readonly config: CredentialCryptoConfig | null) {}

  /** 从 env 构建（应用与脚本同一入口） */
  static fromEnv(source: CredentialCryptoEnv = process.env): CredentialCrypto {
    return new CredentialCrypto(resolveCredentialCryptoConfig(source));
  }

  get enabled(): boolean {
    return this.config !== null;
  }

  get currentVersion(): string | null {
    return this.config?.currentVersion ?? null;
  }

  /** 加密明文；空值、已加密值、未启用加密时原样返回（幂等，回填可重跑） */
  encrypt(plaintext: string): string {
    if (!plaintext || !this.config || isEncryptedCredential(plaintext)) return plaintext;
    const version = this.config.currentVersion;
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.deriveKey(version), iv);
    cipher.setAAD(Buffer.from(`${CREDENTIAL_CIPHERTEXT_PREFIX}:${version}`, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      CREDENTIAL_CIPHERTEXT_PREFIX,
      version,
      iv.toString('base64url'),
      tag.toString('base64url'),
      ciphertext.toString('base64url')
    ].join(':');
  }

  /** 解密；明文（未加密）原样返回，密文必须能解开，否则抛 CredentialDecryptionError */
  decrypt(value: string): string {
    if (!isEncryptedCredential(value)) return value;
    if (!this.config) {
      throw new CredentialDecryptionError('库内凭据为密文，但未配置 CREDENTIAL_ENCRYPTION_KEY，无法解密');
    }
    const parts = value.split(':');
    if (parts.length !== 5) {
      throw new CredentialDecryptionError('凭据密文格式非法');
    }
    const [, version, ivB64, tagB64, ciphertextB64] = parts as [string, string, string, string, string];
    const secret = this.config.keys.get(version);
    if (!secret) {
      throw new CredentialDecryptionError(`凭据密文使用的密钥版本 ${version} 不在当前密钥环中`);
    }
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.deriveKey(version, secret),
        Buffer.from(ivB64, 'base64url')
      );
      decipher.setAAD(Buffer.from(`${CREDENTIAL_CIPHERTEXT_PREFIX}:${version}`, 'utf8'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(ciphertextB64, 'base64url')),
        decipher.final()
      ]);
      return plaintext.toString('utf8');
    } catch {
      // 不把密钥、明文或底层错误细节写进错误信息（错误上报不得回显凭据）
      throw new CredentialDecryptionError(`凭据解密失败（密钥版本 ${version}，认证标签校验未通过）`);
    }
  }

  /** 派生 32 字节密钥：scrypt(secret, `storyforge/credential:<版本>`)；按版本缓存 */
  private deriveKey(version: string, secretOverride?: string): Buffer {
    const cached = this.keyCache.get(version);
    if (cached) return cached;
    const secret = secretOverride ?? this.config?.keys.get(version);
    if (!secret) throw new CredentialCryptoError(`缺少密钥版本 ${version}`);
    const key = scryptSync(secret, `${KDF_SALT_PREFIX}:${version}`, KEY_BYTES, CREDENTIAL_KDF_PARAMS);
    this.keyCache.set(version, key);
    return key;
  }
}
