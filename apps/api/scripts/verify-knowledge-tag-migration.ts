// ============================================================================
// M3c-5 知识库增强 · T02 标签表重建迁移验证（空库 + 存量库）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.1 / §2.3 / §5.1
//      docs/04-功能交付档案/M3c-5-知识库增强/03-任务规划.md T02
// 覆盖：
//   A. 空库：全量 up → 断言新列 / 5 条 CHECK / 2 条部分唯一索引 / 2 条查询索引 /
//      merged_into_id 自引用 FK / 条目外键；定向 down → 断言回到旧结构；再 up。
//   B. 存量库：全量 up → down（还原旧结构）→ 灌入代表性旧数据（2 作者、3 作品、
//      8 旧标签、2 条目、5 关联）→ up → 断言分域/去重/关联重写/系统标签补齐/无孤立
//      → down → 断言旧结构、旧标签数 8、旧关联数 5 可恢复。
// 用法（在 apps/api 下）：
//   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:15432/storyforge_w11_t02_test'
//   $env:NODE_ENV='test'
//   pnpm exec tsx scripts/verify-knowledge-tag-migration.ts
// 说明：脚本按 DATABASE_URL 的服务器自建两个演练库（<db> 与 <db>_b）并在结束时销毁；
//       演练库名必须以 _test 结尾。
// ============================================================================

import 'reflect-metadata';
import { Client } from 'pg';
import { createDataSource } from '../src/database/data-source';
import { KnowledgeTagV2Migration1762100000000 } from '../src/database/migrations/1762100000000-knowledge-tag-v2';

const BASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:15432/storyforge_w11_t02_test';
const MIGRATION_NAME = 'KnowledgeTagV2Migration1762100000000';
const SYSTEM_TAG_COUNT = 42;

const FRESH_DB = new URL(BASE_URL).pathname.replace(/^\//, '');
const LEGACY_DB = `${FRESH_DB}_b`;

if (!FRESH_DB.endsWith('_test')) {
  throw new Error(`演练库名必须以 _test 结尾：${FRESH_DB}`);
}

function urlFor(db: string): string {
  const url = new URL(BASE_URL);
  url.pathname = `/${db}`;
  return url.toString();
}

function adminUrl(): string {
  const url = new URL(BASE_URL);
  url.pathname = '/postgres';
  return url.toString();
}

let failures = 0;

function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}`);
}

async function resetDatabase(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
}

async function dropDatabase(admin: Client, name: string): Promise<void> {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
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

async function rollbackTagV2(dbUrl: string): Promise<void> {
  const source = createDataSource(dbUrl);
  await source.initialize();
  try {
    // 直调迁移时无 TypeORM 外层事务，显式包裹保证单事务语义
    await source.transaction(async (manager) => {
      await new KnowledgeTagV2Migration1762100000000().down(manager.queryRunner);
      await manager.query(`DELETE FROM migrations WHERE name = $1`, [MIGRATION_NAME]);
    });
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

async function applyTagV2(dbUrl: string): Promise<void> {
  const source = createDataSource(dbUrl);
  await source.initialize();
  try {
    await source.transaction(async (manager) => {
      await new KnowledgeTagV2Migration1762100000000().up(manager.queryRunner);
    });
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

interface Structure {
  columns: Set<string>;
  constraints: Map<string, string>;
  indexes: Set<string>;
  entryTagFk: boolean;
}

async function introspect(dbUrl: string): Promise<Structure> {
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  try {
    const columns = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'knowledge_tags'`
    );
    const constraints = await client.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
        WHERE c.conrelid = 'knowledge_tags'::regclass`
    );
    const indexes = await client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'knowledge_tags'`
    );
    const fk = await client.query<{ total: string }>(
      `SELECT count(*)::text AS total
         FROM pg_constraint
        WHERE conrelid = 'knowledge_entry_tags'::regclass
          AND contype = 'f'
          AND confrelid = 'knowledge_tags'::regclass`
    );
    return {
      columns: new Set(columns.rows.map((r) => r.column_name)),
      constraints: new Map(constraints.rows.map((r) => [r.conname, r.def])),
      indexes: new Set(indexes.rows.map((r) => r.indexname)),
      entryTagFk: Number(fk.rows[0]?.total ?? 0) > 0
    };
  } finally {
    await client.end();
  }
}

const NEW_COLUMNS = [
  'id',
  'owner_id',
  'scope',
  'work_id',
  'slug',
  'name',
  'category',
  'description',
  'is_system',
  'is_pinned',
  'status',
  'merged_into_id',
  'created_at',
  'updated_at'
];

const NEW_CHECKS = [
  'ck_knowledge_tag_scope',
  'ck_knowledge_tag_scope_work',
  'ck_knowledge_tag_system_scope',
  'ck_knowledge_tag_category',
  'ck_knowledge_tag_status'
];

function assertNewStructure(label: string, s: Structure): void {
  for (const column of NEW_COLUMNS) {
    check(`${label} 新列 ${column} 存在`, s.columns.has(column));
  }
  check(`${label} 旧列 library_scope 已移除`, !s.columns.has('library_scope'));
  check(`${label} 旧列 name_key 已移除`, !s.columns.has('name_key'));

  for (const name of NEW_CHECKS) {
    check(`${label} CHECK ${name} 存在`, s.constraints.has(name), s.constraints.get(name) ?? '缺失');
  }
  const merged = s.constraints.get('fk_knowledge_tag_merged') ?? '';
  check(
    `${label} merged_into_id 自引用 FK + ON DELETE SET NULL`,
    merged.includes('knowledge_tags') && merged.includes('SET NULL'),
    merged
  );
  check(
    `${label} 部分唯一索引 uq_knowledge_tag_author`,
    s.indexes.has('uq_knowledge_tag_author')
  );
  check(`${label} 部分唯一索引 uq_knowledge_tag_work`, s.indexes.has('uq_knowledge_tag_work'));
  check(
    `${label} 查询索引 idx_knowledge_tag_owner_scope`,
    s.indexes.has('idx_knowledge_tag_owner_scope')
  );
  check(`${label} 查询索引 idx_knowledge_tag_work_status`, s.indexes.has('idx_knowledge_tag_work_status'));
  check(`${label} knowledge_entry_tags 外键指向 knowledge_tags`, s.entryTagFk);
}

function assertOldStructure(label: string, s: Structure): void {
  check(`${label} 旧列 library_scope 存在`, s.columns.has('library_scope'));
  check(`${label} 旧列 name_key 存在`, s.columns.has('name_key'));
  check(`${label} 新列 scope 已移除`, !s.columns.has('scope'));
  check(`${label} 新列 slug 已移除`, !s.columns.has('slug'));
  check(`${label} 旧索引 uq_knowledge_tag_global`, s.indexes.has('uq_knowledge_tag_global'));
  check(`${label} 旧索引 uq_knowledge_tag_work`, s.indexes.has('uq_knowledge_tag_work'));
  check(`${label} 旧索引 idx_knowledge_tags_list`, s.indexes.has('idx_knowledge_tags_list'));
  check(`${label} knowledge_entry_tags 外键指向 knowledge_tags`, s.entryTagFk);
}

async function expectCheckViolation(client: Client, sql: string, params: unknown[] = []): Promise<boolean> {
  try {
    await client.query(sql, params);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === '23514';
  }
}

async function count(client: Client, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await client.query<{ n: string }>(sql, params);
  return Number(rows.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------- 场景 A

async function scenarioA(admin: Client): Promise<void> {
  console.log('\n=== A. 空库（up → down → up）===');
  await resetDatabase(admin, FRESH_DB);
  const url = urlFor(FRESH_DB);
  const executed = await runAll(url);
  check('A1 空库全量 up 成功且包含新迁移', executed.includes(MIGRATION_NAME), `执行 ${executed.length} 个迁移`);

  assertNewStructure('A2 up 后', await introspect(url));

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    check(
      'A3 CHECK scope-work：author 带 work_id 被拒',
      await expectCheckViolation(
        client,
        `INSERT INTO knowledge_tags (id, owner_id, scope, work_id, slug, name)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'author', gen_random_uuid(), 'x', 'x')`
      )
    );
    check(
      'A4 CHECK system-scope：作品域系统标签被拒',
      await expectCheckViolation(
        client,
        `INSERT INTO knowledge_tags (id, owner_id, scope, work_id, slug, name, is_system)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'work', gen_random_uuid(), 'x', 'x', true)`
      )
    );
    check(
      'A5 CHECK category：非法分类被拒',
      await expectCheckViolation(
        client,
        `INSERT INTO knowledge_tags (id, owner_id, scope, slug, name, category)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'author', 'x', 'x', 'bad')`
      )
    );
    check(
      'A6 CHECK status：非法状态被拒',
      await expectCheckViolation(
        client,
        `INSERT INTO knowledge_tags (id, owner_id, scope, slug, name, status)
         VALUES (gen_random_uuid(), gen_random_uuid(), 'author', 'x', 'x', 'bad')`
      )
    );
  } finally {
    await client.end();
  }

  await rollbackTagV2(url);
  assertOldStructure('A7 down 后', await introspect(url));

  const reup = await runAll(url);
  check('A8 再次 up 成功', reup.includes(MIGRATION_NAME), `本轮执行 ${reup.length} 个迁移`);
  assertNewStructure('A9 再次 up 后', await introspect(url));
}

// ---------------------------------------------------------------- 场景 B

const A1 = '00000000-0000-4000-8000-0000000000a1';
const A2 = '00000000-0000-4000-8000-0000000000a2';
const W1 = '00000000-0000-4000-8000-0000000000b1';
const W2 = '00000000-0000-4000-8000-0000000000b2';
const W3 = '00000000-0000-4000-8000-0000000000b3';
const E1 = '00000000-0000-4000-8000-0000000000c1';
const E2 = '00000000-0000-4000-8000-0000000000c2';
const T1 = '00000000-0000-4000-8000-0000000000d1'; // A1 global 玄幻
const T2 = '00000000-0000-4000-8000-0000000000d2'; // A1 W1 玄幻
const T3 = '00000000-0000-4000-8000-0000000000d3'; // A1 W2 玄幻
const T4 = '00000000-0000-4000-8000-0000000000d4'; // A1 W1 我的设定
const T5 = '00000000-0000-4000-8000-0000000000d5'; // A1 W2 我的设定
const T6 = '00000000-0000-4000-8000-0000000000d6'; // A2 global 都市
const T7 = '00000000-0000-4000-8000-0000000000d7'; // A1 W3 都市
const T8 = '00000000-0000-4000-8000-0000000000d8'; // A1 W3 私有词

async function seedLegacyData(client: Client): Promise<void> {
  await client.query(
    `INSERT INTO authors (id, email, display_name, password_hash) VALUES
       ($1, 'a1-t02@example.com', '作者一', 'x'),
       ($2, 'a2-t02@example.com', '作者二', 'x')`,
    [A1, A2]
  );
  await client.query(
    `INSERT INTO works (id, author_id, title) VALUES
       ($1, $4, '作品一'), ($2, $4, '作品二'), ($3, $4, '作品三')`,
    [W1, W2, W3, A1]
  );
  await client.query(
    `INSERT INTO knowledge_entries
       (id, owner_id, library_scope, work_id, entry_type, title, title_key, original_text, content_hash)
     VALUES
       ($1, $3, 'global', NULL, 'article', '条目一', '条目一', '正文一', repeat('a', 64)),
       ($2, $3, 'work', $4, 'article', '条目二', '条目二', '正文二', repeat('b', 64))`,
    [E1, E2, A1, W1]
  );
  // 8 条旧标签；created_at 保证作者域「玄幻」去重时 T1 最早
  await client.query(
    `INSERT INTO knowledge_tags (id, owner_id, library_scope, work_id, name, name_key, created_at) VALUES
       ($1,  $9,  'global', NULL, '玄幻',   '玄幻',   '2026-01-01T00:00:00Z'),
       ($2,  $9,  'work',   $10,  '玄幻',   '玄幻',   '2026-01-02T00:00:00Z'),
       ($3,  $9,  'work',   $11,  '玄幻',   '玄幻',   '2026-01-03T00:00:00Z'),
       ($4,  $9,  'work',   $10,  '我的设定', '我的设定', '2026-01-04T00:00:00Z'),
       ($5,  $9,  'work',   $11,  '我的设定', '我的设定', '2026-01-05T00:00:00Z'),
       ($6,  $12, 'global', NULL, '都市',   '都市',   '2026-01-06T00:00:00Z'),
       ($7,  $9,  'work',   $13,  '都市',   '都市',   '2026-01-07T00:00:00Z'),
       ($8,  $9,  'work',   $13,  '私有词', '私有词', '2026-01-08T00:00:00Z')`,
    [T1, T2, T3, T4, T5, T6, T7, T8, A1, W1, W2, A2, W3]
  );
  // 5 条旧关联；其中 E1 同时绑定 T1/T2（同属作者域「玄幻」组，迁移后会合并去重 1 条）
  await client.query(
    `INSERT INTO knowledge_entry_tags (entry_id, tag_id) VALUES
       ($1, $3), ($1, $4), ($1, $5), ($2, $6), ($2, $7)`,
    [E1, E2, T1, T2, T7, T4, T5]
  );
}

async function scenarioB(admin: Client): Promise<void> {
  console.log('\n=== B. 存量库（up → down → 旧数据 → up → down）===');
  await resetDatabase(admin, LEGACY_DB);
  const url = urlFor(LEGACY_DB);
  const executed = await runAll(url);
  check('B1 存量库全量 up 成功', executed.includes(MIGRATION_NAME), `执行 ${executed.length} 个迁移`);

  // 回到旧结构，模拟迁移前存量库
  await rollbackTagV2(url);
  assertOldStructure('B2 还原旧结构', await introspect(url));

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await seedLegacyData(client);
    const tagCount = await count(client, 'SELECT count(*)::text AS n FROM knowledge_tags');
    const linkCount = await count(client, 'SELECT count(*)::text AS n FROM knowledge_entry_tags');
    check('B3 旧数据写入：8 标签 / 5 关联', tagCount === 8 && linkCount === 5, `标签 ${tagCount}／关联 ${linkCount}`);

    // 执行新迁移
    await applyTagV2(url);

    check('B4 up 后结构为新表', (await introspect(url)).columns.has('scope'));

    const total = await count(client, 'SELECT count(*)::text AS n FROM knowledge_tags');
    const authorA1 = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags WHERE owner_id = $1 AND scope = 'author'`,
      [A1]
    );
    const authorA2 = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags WHERE owner_id = $1 AND scope = 'author'`,
      [A2]
    );
    const workCount = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags WHERE scope = 'work'`
    );
    check(
      'B5 作者域 42×作者数 + 作品域 3',
      authorA1 === SYSTEM_TAG_COUNT &&
        authorA2 === SYSTEM_TAG_COUNT &&
        workCount === 3 &&
        total === SYSTEM_TAG_COUNT * 2 + 3,
      `A1 ${authorA1}／A2 ${authorA2}／work ${workCount}／total ${total}`
    );

    const xuanhuanA1 = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags
        WHERE owner_id = $1 AND scope = 'author' AND slug = '玄幻' AND is_system = true AND category = 'theme'`,
      [A1]
    );
    const dushiA1 = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags
        WHERE owner_id = $1 AND scope = 'author' AND slug = '都市' AND is_system = true`,
      [A1]
    );
    const dushiA2 = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags
        WHERE owner_id = $1 AND scope = 'author' AND slug = '都市' AND is_system = true`,
      [A2]
    );
    check(
      'B6 作者域去重：A1 玄幻/都市 各 1 条且已升级为系统标签；A2 都市 1 条',
      xuanhuanA1 === 1 && dushiA1 === 1 && dushiA2 === 1,
      `玄幻 ${xuanhuanA1}／都市A1 ${dushiA1}／都市A2 ${dushiA2}`
    );

    const w1Setting = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags
        WHERE scope = 'work' AND work_id = $1 AND slug = '我的设定'`,
      [W1]
    );
    const w3Private = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_tags
        WHERE scope = 'work' AND work_id = $1 AND slug = '私有词'`,
      [W3]
    );
    check('B7 作品域分域正确（W1 我的设定 / W3 私有词）', w1Setting === 1 && w3Private === 1);

    const linkTotal = await count(client, 'SELECT count(*)::text AS n FROM knowledge_entry_tags');
    const linkDistinct = await count(
      client,
      'SELECT count(DISTINCT (entry_id, tag_id))::text AS n FROM knowledge_entry_tags'
    );
    check(
      'B8 关联重写后无重复（5→4，冲突 1 条按设计合并）',
      linkTotal === 4 && linkDistinct === 4,
      `总数 ${linkTotal}／去重 ${linkDistinct}`
    );

    const orphan = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_entry_tags et
        LEFT JOIN knowledge_tags t ON t.id = et.tag_id WHERE t.id IS NULL`
    );
    check('B9 无孤立关联', orphan === 0, `孤立 ${orphan}`);

    const mapRows = await count(
      client,
      'SELECT count(*)::text AS n FROM knowledge_tag_v2_migration_map'
    );
    const unmapped = await count(
      client,
      `SELECT count(*)::text AS n FROM knowledge_entry_tags et
        WHERE NOT EXISTS (
          SELECT 1 FROM knowledge_tag_v2_migration_map m WHERE m.new_id = et.tag_id
        )`
    );
    check('B10 8 个旧 id 全部映射成功且关联均落新 id', mapRows === 8 && unmapped === 0, `映射 ${mapRows}／未映射关联 ${unmapped}`);
  } finally {
    await client.end();
  }

  // 再次 down，断言可回滚
  await rollbackTagV2(url);
  assertOldStructure('B11 down 后', await introspect(url));

  const client2 = new Client({ connectionString: url });
  await client2.connect();
  try {
    const tags = await count(client2, 'SELECT count(*)::text AS n FROM knowledge_tags');
    const links = await count(client2, 'SELECT count(*)::text AS n FROM knowledge_entry_tags');
    check('B12 旧结构标签数 8 可恢复', tags === 8, `实际 ${tags}`);
    check('B13 旧关联数 5 可恢复', links === 5, `实际 ${links}`);
    const orphan = await count(
      client2,
      `SELECT count(*)::text AS n FROM knowledge_entry_tags et
        LEFT JOIN knowledge_tags t ON t.id = et.tag_id WHERE t.id IS NULL`
    );
    check('B14 回滚后无孤立关联', orphan === 0, `孤立 ${orphan}`);
    const restored = await client2.query<{ library_scope: string; work_id: string | null }>(
      `SELECT library_scope, work_id FROM knowledge_tags WHERE id = $1`,
      [T6]
    );
    check(
      'B15 A2 都市 还原为 global 且 work_id 为空',
      restored.rows[0]?.library_scope === 'global' && restored.rows[0]?.work_id === null
    );
  } finally {
    await client2.end();
  }
}

async function main(): Promise<void> {
  const admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  try {
    await scenarioA(admin);
    await scenarioB(admin);
  } finally {
    await dropDatabase(admin, FRESH_DB).catch(() => undefined);
    await dropDatabase(admin, LEGACY_DB).catch(() => undefined);
    await admin.end();
  }
}

if (require.main === module) {
  void (async () => {
    try {
      await main();
      console.log(`\n迁移双跑结论：${failures === 0 ? 'PASS' : 'FAIL'}（${failures} 项失败）`);
      process.exitCode = failures === 0 ? 0 : 1;
    } catch (error) {
      console.error('迁移验证脚本执行异常：', error);
      process.exitCode = 1;
    }
  })();
}
