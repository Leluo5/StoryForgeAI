// 06 域 T1.2（D-2=B）：存量 site_config 凭据的一次性回填（脚本与单测共用的纯逻辑）。
// 口径：可重跑（已加密值不会被二次加密）、按行处理、先试跑后落库；
// 解密方向用于「轮换 / 回滚演练」，没有密钥时不可逆（见部署手册与数据库迁移记录的边界说明）。
import { CredentialCrypto } from './credential-crypto';
import {
  decryptLlmSecrets,
  decryptPlatformSecrets,
  encryptLlmSecrets,
  encryptPlatformSecrets
} from './credential-fields';

export type CredentialBackfillMode = 'encrypt' | 'decrypt';

export interface SiteConfigCredentialRow {
  id: string;
  llm_config: Record<string, unknown> | null;
  platform_credentials: Record<string, unknown> | null;
}

export interface CredentialBackfillResult {
  /** 该行是否有字段被改写（false 表示已处理过，重跑安全） */
  changed: boolean;
  llm_config: Record<string, unknown>;
  platform_credentials: Record<string, unknown>;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 单行转换：encrypt 加密明文，decrypt 解密密文；空对象 / 非密钥字段保持不变 */
export function transformCredentialRow(
  row: SiteConfigCredentialRow,
  crypto: CredentialCrypto,
  mode: CredentialBackfillMode
): CredentialBackfillResult {
  const llm = row.llm_config ?? {};
  const platform = row.platform_credentials ?? {};
  const nextLlm = mode === 'encrypt' ? encryptLlmSecrets(llm, crypto) : decryptLlmSecrets(llm, crypto);
  const nextPlatform =
    mode === 'encrypt' ? encryptPlatformSecrets(platform, crypto) : decryptPlatformSecrets(platform, crypto);
  return {
    changed: !sameJson(llm, nextLlm) || !sameJson(platform, nextPlatform),
    llm_config: nextLlm,
    platform_credentials: nextPlatform
  };
}

/** 回填前的硬性前置：加密需要密钥；解密同样需要密钥（无密钥不可逆） */
export function assertBackfillCryptoReady(crypto: CredentialCrypto): void {
  if (!crypto.enabled) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY 未配置：凭据回填需要密钥（生产缺失会启动失败）；无密钥时密文不可逆'
    );
  }
}
