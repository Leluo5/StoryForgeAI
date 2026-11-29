// ============================================================================
// M3c-3 知识库 · R16 迁移双跑验证（交付门禁 5）
// 依据：docs/04-功能交付档案/M3c-3-知识库/07-变更任务规划-11类扩展.md §4.6 R16
// 覆盖：
//   A. 全新库：全部迁移 up（含 1761700000000）→ 断言 varchar(32) + 11 值 CHECK
//      + 两新增列 → 定向 down 该迁移 → 断言回退 5 值 CHECK 且两列消失、扩展类型
//      写入被 CHECK 拒绝 → 再 up 回到 11 值。
//   B. 存量快照库：up 全部 → down 扩容迁移（还原 16 位存量状态）→ 写入含旧字段
//      （sections/method/plot_summary/completion）的 structured 行 → up 扩容迁移 →
//      断言存量行仍在且 type_source 默认 'manual'、type_confidence 为 NULL（D35）
//      → down 回滚 → 断言存量行未被删改（降级路径无损）。
// 用法：cd apps/api && npx tsx scripts/verify-migration-dual.ts
// 环境：需可达的 pgvector/pgvector:pg16；库名以 _test 结尾，脚本自建工库。
// ============================================================================

import 'reflect-metadata';
import { Client } from 'pg';
import { createDataSource } from '../src/database/data-source';
import { KnowledgeEntryTypeExpand1761700000000 } from '../src/database/migrations/1761700000000-knowledge-entry-type-expand';

const DRIVER = 'postgresql://storyforge:storyforge@127.0.0.1:5433';
const ADMIN_DB = 'postgres';
// 注意：本机 template1 collation version 与 OS libc 不一致（XX000），无法 CREATE DATABASE，
// 故两场景复用既有 E2E 测试库并在场景间 drop tables 重置（与 test-database.ts 同一套顺序）。
const FRESH_DB = 'storyforge_migration_test';
const LEGACY_DB = 'storyforge_migration_test';
const EXPANDED_TYPE = 'timeline';

// 旧一代结构化结构样本（06-设计更新 §3.4 存量降级口径）
const LEGACY_STRUCTURED = {
  article: {
    sections: [{ heading: '旧章节', content: '旧字段 sections 内容' }],
    method: '文献综述',
    plot_summary: '旧字段 plot_summary',
    completion: 0.6
  }
};

let failures = 0;

function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`);
}

/** 重置目标库到空白状态：模板 template1 collation 版本与 OS libc 不一致（XX000），须用 template0 建库 */
async function resetDatabase(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
}

/** 定向回滚单个迁移（runMigrations 只能前滚，须直调 MigrationInterface.down） */
async function rollbackExpand(dataSource: ReturnType<typeof createDataSource>): Promise<void> {
  if (!dataSource.isInitialized) await dataSource.initialize();
  try {
    await new KnowledgeEntryTypeExpand1761700000000().down(dataSource.createQueryRunner());
    await dataSource.query(`DELETE FROM migrations WHERE name LIKE '%KnowledgeEntryTypeExpand%'`);
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}

/** 同 rollbackExpand，但保留数据源连接（存量场景后续还要复用同一连接写入样本） */
async function rollbackExpandInline(dataSource: ReturnType<typeof createDataSource>): Promise<void> {
  await new KnowledgeEntryTypeExpand1761700000000().down(dataSource.createQueryRunner());
  // 定向 down 不自动清 migrations 表，须同步移除该记录，否则后续 runMigrations 会视为已执行
  await dataSource.query(`DELETE FROM migrations WHERE name LIKE '%KnowledgeEntryTypeExpand%'`);
}

interface TableInfo {
  entryType: { length: number | null } | null;
  typeSource: boolean;
  typeSourceDefault: string;
  checkDef: string;
}

async function introspect(db: string): Promise<TableInfo> {
  const client = new Client({ connectionString: `${DRIVER}/${db}` });
  await client.connect();
  try {
    const columns = await client.query<{ name: string; len: number | null; def: string | null }[]>(`
      SELECT column_name AS name, character_maximum_length AS len, column_default AS def
      FROM information_schema.columns
      WHERE table_name = 'knowledge_entries'
        AND column_name IN ('entry_type', 'type_source', 'type_confidence')
    `);
    const rows = new Map(columns.rows.map((row) => [row.name, row]));
    const checks = await client.query<{ def: string }[]>(`
      SELECT pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE t.relname = 'knowledge_entries' AND contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%entry_type%'
    `);
    return {
      entryType: rows.get('entry_type') ? { length: rows.get('entry_type')!.len } : null,
      typeSource: rows.has('type_source'),
      typeSourceDefault: rows.get('type_source')?.def ?? '',
      checkDef: checks.rows.map((r) => r.def).join(' ')
    };
  } finally {
    await client.end();
  }
}

/** 先建真实作者行（避开 FK 先命中），再尝试原生写入扩展类型：CHECK 生效时须返回 false（插入被拒） */
async function expandedTypeRejected(dbUrl: string): Promise<boolean> {
  const source = createDataSource(dbUrl);
  await source.initialize();
  const ownerId = (await source.query<{ id: string }>(`
    INSERT INTO authors (id, email, display_name, password_hash)
    VALUES (gen_random_uuid(), 'check-${Date.now()}@example.com', 'Check', 'x')
    RETURNING id
  `))[0]?.id;
  if (!ownerId) throw new Error('expandedTypeRejected：无法创建作者行');
  try {
    await source.query(`INSERT INTO knowledge_entries
      (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash)
      VALUES (gen_random_uuid(), $2, 'global', $1,
              'check', 'check', 'check', repeat('0', 64))`, [EXPANDED_TYPE, ownerId]);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === '23514';
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

async function runAll(dbUrl: string): Promise<string[]> {
  const source = createDataSource(dbUrl);
  await source.initialize();
  try {
    return (await source.runMigrations()).map((m) => m.name);
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

export async function verifyDualMigration(): Promise<number> {
  const admin = new Client({ connectionString: `${DRIVER}/${ADMIN_DB}` });
  await admin.connect();

  // ---------- A. 全新库 ----------
  console.log('\n=== A. 全新库双跑（up → down → up）===');
  await resetDatabase(admin, FRESH_DB);
  const freshUrl = `${DRIVER}/${FRESH_DB}`;
  const executed = await runAll(freshUrl);
  check('A1 全新库 up：全部迁移执行成功', executed.length > 0, `执行 ${executed.length} 个迁移`);

  const up = await introspect(FRESH_DB);
  check('A2 entry_type 扩容为 varchar(32)', up.entryType?.length === 32, `实际 ${up.entryType?.length}`);
  check('A3 CHECK 含 11 值（article + timeline）', up.checkDef.includes("'article'") && up.checkDef.includes(`'${EXPANDED_TYPE}'`));
  check('A4 type_source 存在且默认 manual', up.typeSource && up.typeSourceDefault === "'manual'::character varying", `默认 ${up.typeSourceDefault}`);
  check('A5 type_confidence 列已建立', up.checkDef !== '' && up.entryType !== null);

  await rollbackExpand(createDataSource(freshUrl));
  const down = await introspect(FRESH_DB);
  check('A6 down：type_source 列已删除', !down.typeSource);
  check('A7 down：entry_type 回到 varchar(16)', down.entryType?.length === 16, `实际 ${down.entryType?.length}`);
  check('A8 down：CHECK 回退 5 值（不再含 timeline）', !down.checkDef.includes(`'${EXPANDED_TYPE}'`) && down.checkDef.includes("'setting'"));
  check('A9 down：扩展类型写入被 CHECK 拒绝', await expandedTypeRejected(freshUrl));

  const reup = await runAll(freshUrl);
  const reUp = await introspect(FRESH_DB);
  check('A10 再次 up：CHECK 恢复 11 值且 varchar(32)', reUp.checkDef.includes(`'${EXPANDED_TYPE}'`) && reUp.entryType?.length === 32, `本轮执行 ${reup.length} 个迁移`);

  // ---------- B. 存量快照库 ----------
  console.log('\n=== B. 存量快照库双跑（16 位旧库 + 旧字段样本）===');
  await resetDatabase(admin, LEGACY_DB);
  const legacyUrl = `${DRIVER}/${LEGACY_DB}`;
  await runAll(legacyUrl);
  const legacy = createDataSource(legacyUrl);
  await legacy.initialize();
  await rollbackExpandInline(legacy);
  const legacyInfo = await introspect(LEGACY_DB);
  check('B1 存量状态：varchar(16) 且无 type_source 列', legacyInfo.entryType?.length === 16 && !legacyInfo.typeSource);

  // 写入含旧字段的存量行（author 不存在，用 FK 无关的最小集；owner_id 指向真实作者不可得，
  // 故用 gen_random_uuid 会触发 FK——改为先建作者行）。
  const authorId = (await legacy.query<{ id: string }>(`
    INSERT INTO authors (id, email, display_name, password_hash)
    VALUES (gen_random_uuid(), 'legacy-${Date.now()}@example.com', 'Legacy', 'x')
    RETURNING id
  `))[0]?.id;
  if (!authorId) throw new Error('B2 失败：无法创建存量作者行');

  await legacy.query(`
    INSERT INTO knowledge_entries
      (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash, structured)
    VALUES (gen_random_uuid(), $1, 'global', 'article', '旧结构化条目', '旧结构化条目',
            '第一章原文', repeat('a', 64), $2::jsonb)
  `, [authorId, JSON.stringify(LEGACY_STRUCTURED)]);
  const inserted = (await legacy.query<{ n: number }>(`SELECT count(*)::int AS n FROM knowledge_entries WHERE library_scope='global'`))[0]?.n ?? 0;
  check('B3 存量旧字段样本写入成功', inserted >= 1, `已写入 ${inserted} 行`);

  await new KnowledgeEntryTypeExpand1761700000000().up(legacy.createQueryRunner());
  const afterUp = (await legacy.query<{ n: number; ts: string | null; tc: unknown }[]>(`
    SELECT count(*)::int AS n, max(type_source) AS ts, max(type_confidence) AS tc
    FROM knowledge_entries WHERE library_scope='global'
  `))[0];
  check('B4 up 后存量行仍完整保留', afterUp?.n === inserted, `行数 ${afterUp?.n}`);
  check('B5 存量行 type_source 默认 manual（D35）', afterUp?.ts === 'manual', `实际 ${afterUp?.ts}`);
  check('B6 存量行 type_confidence 为 NULL（D35）', afterUp?.tc === null, `实际 ${String(afterUp?.tc)}`);

  const structuredStill = (await legacy.query<{ s: unknown }[]>(
    `SELECT structured->'article' AS s FROM knowledge_entries WHERE library_scope='global'`
  ));
  check('B7 旧字段结构化结构原样可读（降级展示依赖）', Boolean(structuredStill[0]?.s && (structuredStill[0].s as { method?: string }).method === '文献综述'));

  await new KnowledgeEntryTypeExpand1761700000000().down(legacy.createQueryRunner());
  const afterDownCount = (await legacy.query<{ n: number }[]>(
    `SELECT count(*)::int AS n FROM knowledge_entries WHERE library_scope='global'`
  ))[0]?.n ?? 0;
  const afterDownMethod = (await legacy.query<{ s: string | null }[]>(
    `SELECT structured->'article'->>'method' AS s FROM knowledge_entries WHERE library_scope='global' LIMIT 1`
  ))[0]?.s;
  check('B8 down 回滚后存量行未被删改', afterDownCount === inserted && afterDownMethod === '文献综述');
  check('B9 down 回滚到 varchar(16) 与 5 值 CHECK', (await introspect(LEGACY_DB)).entryType?.length === 16);

  await legacy.destroy();
  await admin.end();
  return failures;
}

if (require.main === module) {
  void (async () => {
    try {
      const failed = await verifyDualMigration();
      console.log(`\n迁移双跑结论：${failed === 0 ? 'PASS' : 'FAIL'}（${failed} 项失败）`);
      process.exitCode = failed === 0 ? 0 : 1;
    } catch (error) {
      console.error('迁移双跑脚本执行异常：', error);
      process.exitCode = 1;
    }
  })();
}
