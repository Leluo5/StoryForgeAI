// 模型配置中心 P1b · cURL 模板凭据加密（AES-256-GCM，fail-closed）。
// 口径（与技术方案 §3.2 对齐，与 credential-crypto 同密码学族但独立密钥）：
// - 只用 Node 内置 crypto；算法 aes-256-gcm，随机 12 字节 IV，16 字节认证标签。
// - 密钥只来自 env（MODEL_CONFIG_ENC_KEY，Base64 编码的 32 字节密钥），不设源码默认值；
//   缺失时 cURL 导入/调用失败（fail-closed），普通模型目录、绑定与其他 Provider 不受影响。
// - AAD 绑定 author_id 与 model_catalog_id，防止跨条目搬移密文。
// - 密文格式：`mcurl:<key_version>:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>`。
// - 首期不自动轮换；保留 key_version 与独立解密入口，读取时按密文头部版本选择密钥。
import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const MODEL_CIPHERTEXT_PREFIX = 'mcurl';
export const MODEL_KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** 密钥来源 env 形状（便于测试注入） */
export interface ModelSecretEnv {
  /** Base64 编码的 32 字节密钥 */
  MODEL_CONFIG_ENC_KEY?: string | undefined;
  /** 当前密钥版本（数字，默认 1） */
  MODEL_CONFIG_ENC_KEY_VERSION?: string | undefined;
  /** 轮换窗口内旧密钥，格式 `2:<b64>,1:<b64>` */
  MODEL_CONFIG_ENC_OLD_KEYS?: string | undefined;
}

/** 加密未配置 / 密钥缺失（fail-closed） */
export class ModelEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelEncryptionError';
  }
}

/** 解密失败（密钥缺失 / 版本未知 / 认证标签不匹配 / AAD 不匹配） */
export class ModelDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelDecryptionError';
  }
}

/** 绑定附加认证数据（防止跨条目搬移密文） */
export interface ModelSecretAad {
  authorId: string;
  modelCatalogId: string;
}

function parseVersion(raw: string | undefined): number {
  const v = raw?.trim();
  if (!v) return 1;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new ModelEncryptionError('MODEL_CONFIG_ENC_KEY_VERSION 非法');
  return n;
}

function parseOldKeys(raw: string | undefined): Map<number, Buffer> {
  const keys = new Map<number, Buffer>();
  if (!raw || raw.trim() === '') return keys;
  for (const entry of raw.split(',')) {
    const item = entry.trim();
    if (item === '') continue;
    const sep = item.indexOf(':');
    if (sep <= 0) throw new ModelEncryptionError('MODEL_CONFIG_ENC_OLD_KEYS 格式非法（应为 <版本>:<base64>，逗号分隔）');
    const version = Number(item.slice(0, sep).trim());
    const b64 = item.slice(sep + 1).trim();
    const buf = decodeKey(b64);
    if (!Number.isInteger(version) || version < 1) throw new ModelEncryptionError('MODEL_CONFIG_ENC_OLD_KEYS 版本非法');
    if (keys.has(version)) throw new ModelEncryptionError(`MODEL_CONFIG_ENC_OLD_KEYS 版本重复：${version}`);
    keys.set(version, buf);
  }
  return keys;
}

function decodeKey(b64: string): Buffer {
  let buf: Buffer;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch {
    throw new ModelEncryptionError('MODEL_CONFIG_ENC_KEY 不是合法 Base64');
  }
  if (buf.length !== MODEL_KEY_BYTES) {
    throw new ModelEncryptionError(`MODEL_CONFIG_ENC_KEY 必须是 ${MODEL_KEY_BYTES} 字节 Base64 编码`);
  }
  return buf;
}

/** AAD 编码（固定分隔符，避免拼接歧义） */
function encodeAad(aad: ModelSecretAad): Buffer {
  return Buffer.from(`${MODEL_CIPHERTEXT_PREFIX}|${aad.authorId}|${aad.modelCatalogId}`, 'utf8');
}

export class ModelSecretService {
  private readonly currentKey: Buffer | null;
  private readonly currentVersion: number;
  private readonly oldKeys: ReadonlyMap<number, Buffer>;

  constructor(source: ModelSecretEnv) {
    const raw = source.MODEL_CONFIG_ENC_KEY?.trim();
    this.currentKey = raw ? decodeKey(raw) : null;
    this.currentVersion = parseVersion(source.MODEL_CONFIG_ENC_KEY_VERSION);
    this.oldKeys = parseOldKeys(source.MODEL_CONFIG_ENC_OLD_KEYS);
  }

  /** 是否已配置密钥（未配置时加密关闭，但 cURL 路径 fail-closed） */
  get enabled(): boolean {
    return this.currentKey !== null;
  }

  get keyVersion(): number {
    return this.currentVersion;
  }

  /** 加密明文，返回密文与使用的密钥版本 */
  encrypt(plaintext: string, aad: ModelSecretAad): { ciphertext: string; keyVersion: number } {
    if (!this.currentKey) {
      throw new ModelEncryptionError('未配置 MODEL_CONFIG_ENC_KEY，无法加密 cURL 模板');
    }
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.currentKey, iv);
    cipher.setAAD(encodeAad(aad));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      ciphertext: [
        MODEL_CIPHERTEXT_PREFIX,
        this.currentVersion,
        iv.toString('base64url'),
        tag.toString('base64url'),
        ciphertext.toString('base64url')
      ].join(':'),
      keyVersion: this.currentVersion
    };
  }

  /** 解密密文（按头部版本选密钥，校验 AAD） */
  decrypt(value: string, keyVersion: number, aad: ModelSecretAad): string {
    if (!this.currentKey) {
      throw new ModelEncryptionError('未配置 MODEL_CONFIG_ENC_KEY，无法解密 cURL 模板');
    }
    if (!value.startsWith(`${MODEL_CIPHERTEXT_PREFIX}:`)) {
      throw new ModelDecryptionError('cURL 密文格式非法');
    }
    const parts = value.split(':');
    if (parts.length !== 5) throw new ModelDecryptionError('cURL 密文格式非法');
    // parts = [prefix, keyVersion, iv, tag, ciphertext]
    const [, , ivB64, tagB64, ciphertextB64] = parts as [string, string, string, string, string];
    const key = keyVersion === this.currentVersion ? this.currentKey : this.oldKeys.get(keyVersion);
    if (!key) throw new ModelDecryptionError(`cURL 密文使用的密钥版本 ${keyVersion} 不在当前密钥环中`);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
      decipher.setAAD(encodeAad(aad));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(ciphertextB64, 'base64url')),
        decipher.final()
      ]);
      return plaintext.toString('utf8');
    } catch {
      throw new ModelDecryptionError(`cURL 模板解密失败（密钥版本 ${keyVersion}，认证校验未通过）`);
    }
  }
}
