// ============================================================================
// 06 域 T1.2（D-2=B）：存量 site_config 凭据回填 / 回滚脚本（一次性，不占迁移）
//
// 用法（在 apps/api 下，需先配置 CREDENTIAL_ENCRYPTION_KEY）：
//   # 1) 默认试跑：只统计将要改写的行数，不落库
//   npx tsx scripts/backfill-credential-encryption.ts
//   # 2) 分批落库（可重跑：已加密值不会被二次加密）
//   npx tsx scripts/backfill-credential-encryption.ts --apply --batch-size 200
//   # 3) 轮换 / 回滚演练：把库内密文解密回明文（同样需要密钥）
//   npx tsx scripts/backfill-credential-encryption.ts --decrypt --apply
//
// 边界：加密后若丢失 CREDENTIAL_ENCRYPTION_KEY（且不在 OLD_KEYS 里），密文不可逆；
//       回滚以「数据库备份恢复」或本脚本 --decrypt（有密钥）为唯一路径。
// 输出：只打印计数，不打印任何凭据值 / 密文。
// ============================================================================

import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Client } from 'pg';
import { CredentialCrypto } from '../src/site-config/credential-crypto';
import {
  assertBackfillCryptoReady,
  transformCredentialRow,
  type CredentialBackfillMode
} from '../src/site-config/credential-backfill';

config({ path: resolve(__dirname, '../../../.env') });

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

function flagValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit?.slice(prefix.length);
}

function clampBatchSize(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 200;
  return Math.min(1000, Math.max(1, Math.floor(parsed)));
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const mode: CredentialBackfillMode = process.argv.includes('--decrypt') ? 'decrypt' : 'encrypt';
  const batchSize = clampBatchSize(flagValue('batch-size'));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL 未配置，无法回填站点凭据');

  const crypto = CredentialCrypto.fromEnv(process.env);
  assertBackfillCryptoReady(crypto);

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const stats = { mode, apply, scanned: 0, changed: 0, updated: 0, batches: 0 };
  try {
    let cursor = ZERO_UUID;
    for (;;) {
      const { rows } = await client.query<{
        id: string;
        llm_config: Record<string, unknown> | null;
        platform_credentials: Record<string, unknown> | null;
      }>(
        `SELECT id, llm_config, platform_credentials
           FROM site_config
          WHERE id > $1
          ORDER BY id
          LIMIT $2`,
        [cursor, batchSize]
      );
      if (rows.length === 0) break;
      stats.batches += 1;
      stats.scanned += rows.length;
      for (const row of rows) {
        cursor = row.id;
        const result = transformCredentialRow(row, crypto, mode);
        if (!result.changed) continue;
        stats.changed += 1;
        if (!apply) continue;
        await client.query(
          `UPDATE site_config
              SET llm_config = $2::jsonb,
                  platform_credentials = $3::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [row.id, JSON.stringify(result.llm_config), JSON.stringify(result.platform_credentials)]
        );
        stats.updated += 1;
      }
    }
  } finally {
    await client.end();
  }
  // 只输出计数：不打印任何凭据 / 密文
  console.log(JSON.stringify(stats));
  if (!apply) console.log('试跑模式：未落库。确认计数后加 --apply 执行。');
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
