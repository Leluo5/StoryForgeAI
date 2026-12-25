// 06 域 T1.2（D-2=B）：站点配置中的「密钥字段」清单与批量加解密。
// 只加密真正的密钥（api_key / pat / token）；base_url、model、dataset_id、webhook_url 属非密钥字段，保持明文可读。
// 服务写入路径、消费方读取路径与存量回填脚本共用本模块，避免三处各写一份字段清单。
import { CredentialCrypto } from './credential-crypto';

/** llm_config 中的密钥字段 */
export const LLM_SECRET_FIELDS = ['api_key'] as const;

/** platform_credentials 各平台中的密钥字段 */
export const PLATFORM_SECRET_FIELDS = {
  coze: ['pat'],
  flowise: ['api_key'],
  fastgpt: ['api_key'],
  n8n: ['token']
} as const;

type PlatformKey = keyof typeof PLATFORM_SECRET_FIELDS;
type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 对单个对象里的指定字段应用 transform（空串 / 非字符串原样保留） */
function mapSecretFields(
  source: RecordValue,
  fields: readonly string[],
  transform: (value: string) => string
): RecordValue {
  const next: RecordValue = { ...source };
  for (const field of fields) {
    const value = next[field];
    if (typeof value === 'string' && value.trim() !== '') {
      next[field] = transform(value);
    }
  }
  return next;
}

/** 加密 llm_config 中的密钥字段（幂等：已加密值不会被二次加密） */
export function encryptLlmSecrets(config: RecordValue, crypto: CredentialCrypto): RecordValue {
  return mapSecretFields(config, LLM_SECRET_FIELDS, (value) => crypto.encrypt(value));
}

/** 解密 llm_config 中的密钥字段（内部消费方使用；响应脱敏不经过这里） */
export function decryptLlmSecrets(config: RecordValue, crypto: CredentialCrypto): RecordValue {
  return mapSecretFields(config, LLM_SECRET_FIELDS, (value) => crypto.decrypt(value));
}

/** 加密 platform_credentials 中各平台的密钥字段（幂等） */
export function encryptPlatformSecrets(
  credentials: RecordValue,
  crypto: CredentialCrypto
): RecordValue {
  const next: RecordValue = { ...credentials };
  for (const platform of Object.keys(PLATFORM_SECRET_FIELDS) as PlatformKey[]) {
    const entry = next[platform];
    if (isRecord(entry)) {
      next[platform] = mapSecretFields(entry, PLATFORM_SECRET_FIELDS[platform], (value) =>
        crypto.encrypt(value)
      );
    }
  }
  return next;
}

/** 解密 platform_credentials 中各平台的密钥字段（消费方读取完整凭据时使用） */
export function decryptPlatformSecrets(
  credentials: RecordValue,
  crypto: CredentialCrypto
): RecordValue {
  const next: RecordValue = { ...credentials };
  for (const platform of Object.keys(PLATFORM_SECRET_FIELDS) as PlatformKey[]) {
    const entry = next[platform];
    if (isRecord(entry)) {
      next[platform] = mapSecretFields(entry, PLATFORM_SECRET_FIELDS[platform], (value) =>
        crypto.decrypt(value)
      );
    }
  }
  return next;
}
