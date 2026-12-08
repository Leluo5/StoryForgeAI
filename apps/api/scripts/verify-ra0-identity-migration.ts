/**
 * RA-0 T02 迁移双跑验证：1762200000000-ra0-character-identity
 *
 * 在一次性临时库（storyforge_ra0_identity_mig_test）内闭环验证：
 *   [1] 空库全量 up 成功，新增列/约束/索引齐备
 *   [2] 插入存量样旧行（role_id 指向 characters 的 ai_agents、merged 角色、legacy_id_map 样例、预置 character_id）
 *   [3] down 成功（列/约束/索引被移除）
 *   [4] 再 up 成功并完成回填：直接 / legacy_id_map / merged→merged_into；不覆盖已有值；未匹配清单可导出
 *   [5] 核对 SQL：SELECT count(*) FROM ai_agents WHERE role_id IS NOT NULL AND character_id IS NULL
 *   [6] down→up→down→up 重复循环不报错
 *   [7] 约束负例：非法 profile_mode / detached+source / 非对象 overrides / 非法 applied_mode 均被拒
 *
 * 用法（PowerShell，DATABASE_URL 在 shell 层显式注入；脚本仅取其 origin 自建临时库，不碰 DATABASE_URL 指向的库）：
 *   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge'
 *   pnpm --filter @storyforge/api exec tsx scripts/verify-ra0-identity-migration.ts
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { DataSource, QueryRunner } from 'typeorm';
import { createDataSource } from '../src/database/data-source';
import {
  Ra0CharacterIdentityMigration1762200000000,
  backfillAgentCharacterId
} from '../src/database/migrations/1762200000000-ra0-character-identity';

const DB_NAME = 'storyforge_ra0_identity_mig_test';
const DEFAULT_ORIGIN = 'postgresql://storyforge:storyforge@127.0.0.1:5433';
const MIGRATION_NAME = 'Ra0CharacterIdentityMigration1762200000000';

/** 从 DATABASE_URL 中取 origin（协议 + 账号 + 主机端口），临时库由本脚本自建 */
function originOf(url: string): string {
  const parsed = new URL(url);
  const auth = parsed.password ? `${parsed.username}:${parsed.password}@` : `${parsed.username}@`;
  return `${parsed.protocol}//${auth}${parsed.host}`;
}

const ORIGIN = originOf(process.env.DATABASE_URL ?? `${DEFAULT_ORIGIN}/postgres`);
const DB_URL = `${ORIGIN}/${DB_NAME}`;
const passed: string[] = [];

function check(label: string, condition: boolean, detail = ''): void {
  if (!condition) {
    throw new Error(`FAIL ${label}${detail ? `：${detail}` : ''}`);
  }
  passed.push(label);
  console.log(`PASS ${label}${detail ? `（${detail}）` : ''}`);
}

async function resetDatabase(admin: Client): Promise<void> {
  await admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [DB_NAME]
  );
  await admin.query(`DROP DATABASE IF EXISTS "${DB_NAME}"`);
  // template1 的 collation 版本与本机 OS libc 不一致时会报 XX000，template0 恒可用
  await admin.query(`CREATE DATABASE "${DB_NAME}" TEMPLATE template0`);
}

async function runAllMigrations(): Promise<void> {
  const dataSource: DataSource = createDataSource(DB_URL);
  await dataSource.initialize();
  try {
    await dataSource.runMigrations();
  } finally {
    await dataSource.destroy();
  }
}

/** 连接自管地执行一段逻辑 */
async function withQueryRunner<T>(fn: (qr: QueryRunner) => Promise<T>): Promise<T> {
  const dataSource = createDataSource(DB_URL);
  await dataSource.initialize();
  const qr = dataSource.createQueryRunner();
  try {
    return await fn(qr);
  } finally {
    await qr.release();
    await dataSource.destroy();
  }
}

/** 直接 down 本迁移并删除 migrations 记录，模拟「该迁移可再跑一遍」 */
async function rollbackRa0Migration(): Promise<void> {
  await withQueryRunner(async (qr) => {
    await new Ra0CharacterIdentityMigration1762200000000().down(qr);
    await qr.query(`DELETE FROM migrations WHERE name = $1`, [MIGRATION_NAME]);
  });
}

/** 在列存在的前提下直接重跑三段回填，随后读取指定行的回填结果 */
async function rerunBackfill(ids: string[]): Promise<Map<string, string | null>> {
  const dataSource = createDataSource(DB_URL);
  await dataSource.initialize();
  const qr = dataSource.createQueryRunner();
  try {
    await backfillAgentCharacterId(qr);
    return await agentCharacters(qr, ids);
  } finally {
    await qr.release();
    await dataSource.destroy();
  }
}

async function ra0ColumnsPresent(qr: QueryRunner): Promise<boolean> {
  const rows = (await qr.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND (
       (table_name = 'characters' AND column_name IN
         ('source_character_id', 'profile_mode', 'profile_overrides', 'profile_linked_at'))
       OR (table_name = 'ai_agents' AND column_name = 'character_id')
       OR (table_name = 'role_profile_writebacks' AND column_name = 'applied_mode')
     )`
  )) as Array<{ table_name: string; column_name: string }>;
  return rows.length === 6;
}

async function constraintExists(qr: QueryRunner, name: string): Promise<boolean> {
  const rows = (await qr.query(
    `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = $1) AS exists`,
    [name]
  )) as Array<{ exists: boolean }>;
  return rows[0]?.exists === true;
}

async function indexExists(qr: QueryRunner, name: string): Promise<boolean> {
  const rows = (await qr.query(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  )) as Array<{ exists: boolean }>;
  return rows[0]?.exists === true;
}

/** 断言 SQL 被指定错误码拒绝（PG CHECK 违反 = 23514） */
async function expectPgErrorCode(
  qr: QueryRunner,
  label: string,
  sql: string,
  params: unknown[],
  expected: string
): Promise<void> {
  try {
    await qr.query(sql, params);
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'unknown';
    check(label, code === expected, `期望 ${expected} / 实际 ${code}`);
    return;
  }
  throw new Error(`FAIL ${label}：期望被拒绝但执行成功`);
}

interface SeedResult {
  authorId: string;
  workId: string;
  crossWorkId: string;
  characterIds: { c1: string; c2: string; c3: string; c4: string };
  agentIds: { a1: string; a2: string; a3: string; a4: string; a5: string; a6: string; a7: string };
  knowledgeEntryId: string;
  taskIds: string[];
}

/** 存量样旧行：模拟生产回填前数据（含 merged 角色、legacy_id_map、预置 character_id、跨作品、无对应角色） */
async function seedLegacyRows(qr: QueryRunner): Promise<SeedResult> {
  const authorRows = (await qr.query(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'ra0-verify', 'x') RETURNING id`,
    [`ra0-verify-${randomUUID()}@test.local`]
  )) as Array<{ id: string }>;
  const authorId = authorRows[0]?.id;
  if (!authorId) throw new Error('种子 author 失败');

  const insertWork = async (title: string): Promise<string> => {
    const id = randomUUID();
    await qr.query(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, $3)`, [id, authorId, title]);
    return id;
  };
  const workId = await insertWork('验证作品 W1');
  const crossWorkId = await insertWork('验证作品 W2');

  const insertCharacter = async (
    work: string,
    name: string,
    opts: { status?: string; mergedInto?: string } = {}
  ): Promise<string> => {
    const id = randomUUID();
    await qr.query(
      `INSERT INTO characters (id, work_id, name, name_key, status, merged_into_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, work, name, name.toLowerCase(), opts.status ?? 'active', opts.mergedInto ?? null]
    );
    return id;
  };
  const c1 = await insertCharacter(workId, '直配角色');
  const c3 = await insertCharacter(workId, '合并目标角色');
  const c2 = await insertCharacter(workId, '被合并角色', { status: 'merged', mergedInto: c3 });
  const c4 = await insertCharacter(workId, '历史映射角色');

  const legacyRoleId = randomUUID();
  await qr.query(`INSERT INTO legacy_id_map (domain, legacy_id, new_id) VALUES ('character', $1, $2)`, [
    legacyRoleId,
    c4
  ]);

  const insertAgent = async (
    name: string,
    project: string,
    roleId: string | null,
    characterId: string | null = null
  ): Promise<string> => {
    const id = randomUUID();
    await qr.query(
      `INSERT INTO ai_agents (id, author_id, name, model_id, project_id, role_id, character_id)
       VALUES ($1, $2, $3, 'mock-model-v1', $4, $5, $6)`,
      [id, authorId, name, project, roleId, characterId]
    );
    return id;
  };
  const a1 = await insertAgent('a-直配', workId, c1);
  const a2 = await insertAgent('a-历史映射', workId, legacyRoleId);
  const a3 = await insertAgent('a-已合并', workId, c2);
  const a4 = await insertAgent('a-跨作品', crossWorkId, c1);
  const a5 = await insertAgent('a-无对应角色', workId, randomUUID());
  const a6 = await insertAgent('a-已有新身份', workId, c1, c3); // 预置值与回填结果不同，验证不覆盖
  const a7 = await insertAgent('a-无旧角色', workId, null);

  // 约束负例所需链条：全局知识库条目 / 卷 / 章 / AI 任务
  const knowledgeEntryId = randomUUID();
  await qr.query(
    `INSERT INTO knowledge_entries
       (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash)
     VALUES ($1, $2, 'global', 'character', '验证全局角色', $3, '角色原始资料', $4)`,
    [knowledgeEntryId, authorId, `verify-${randomUUID()}`, 'a'.repeat(64)]
  );
  const volumeId = randomUUID();
  await qr.query(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [
    volumeId,
    workId
  ]);
  const chapterId = randomUUID();
  await qr.query(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
     VALUES ($1, $2, $3, '第一章', 0, '{}'::jsonb, $4)`,
    [chapterId, workId, volumeId, 'b'.repeat(64)]
  );
  const taskIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const taskId = randomUUID();
    await qr.query(
      `INSERT INTO ai_tasks (id, idempotency_key, work_id, chapter_id, tool, input_summary, base_version, created_by)
       VALUES ($1, $2, $3, $4, 'polish', '{}'::jsonb, 0, $5)`,
      [taskId, `ra0-verify-${randomUUID()}`, workId, chapterId, authorId]
    );
    taskIds.push(taskId);
  }

  return {
    authorId,
    workId,
    crossWorkId,
    characterIds: { c1, c2, c3, c4 },
    agentIds: { a1, a2, a3, a4, a5, a6, a7 },
    knowledgeEntryId,
    taskIds
  };
}

async function agentCharacters(qr: QueryRunner, ids: string[]): Promise<Map<string, string | null>> {
  const rows = (await qr.query(
    `SELECT id, character_id FROM ai_agents WHERE id = ANY($1::uuid[])`,
    [ids]
  )) as Array<{ id: string; character_id: string | null }>;
  return new Map(rows.map((row) => [row.id, row.character_id]));
}

async function unmatchedCount(qr: QueryRunner, authorId: string): Promise<string> {
  const rows = (await qr.query(
    `SELECT count(*)::text AS count FROM ai_agents
     WHERE author_id = $1 AND role_id IS NOT NULL AND character_id IS NULL`,
    [authorId]
  )) as Array<{ count: string }>;
  return rows[0]?.count ?? '?';
}

async function exportUnmatched(
  qr: QueryRunner,
  authorId: string
): Promise<Array<{ id: string; project_id: string | null; role_id: string }>> {
  return (await qr.query(
    `SELECT id, project_id, role_id FROM ai_agents
     WHERE author_id = $1 AND role_id IS NOT NULL AND character_id IS NULL ORDER BY name`,
    [authorId]
  )) as Array<{ id: string; project_id: string | null; role_id: string }>;
}

async function main(): Promise<void> {
  const admin = new Client({ connectionString: `${ORIGIN}/postgres` });
  await admin.connect();
  try {
    await resetDatabase(admin);
    console.log(`[0] 临时库已重建：${ORIGIN}/${DB_NAME}`);

    // [1] 空库全量 up
    await runAllMigrations();
    await withQueryRunner(async (qr) => {
      check('[1] 空库全量 up 成功，RA-0 六列齐备', await ra0ColumnsPresent(qr));
      const constraints = await Promise.all([
        constraintExists(qr, 'fk_characters_source_character'),
        constraintExists(qr, 'ck_characters_profile_mode'),
        constraintExists(qr, 'ck_characters_profile_overrides_object'),
        constraintExists(qr, 'fk_ai_agents_character'),
        constraintExists(qr, 'ck_role_profile_writebacks_applied_mode')
      ]);
      check('[1] 5 个外键/CHECK 齐备', constraints.every(Boolean));
      const indexes = await Promise.all([
        indexExists(qr, 'idx_characters_source_character'),
        indexExists(qr, 'idx_characters_work_source')
      ]);
      check('[1] 2 个索引齐备', indexes.every(Boolean));
    });

    // [2] 存量样旧行
    const seed = await withQueryRunner((qr) => seedLegacyRows(qr));
    console.log(
      '[2] 已插入存量样旧行：7 个 ai_agents（直配 / legacy 映射 / merged / 跨作品 / 无对应 / 预置已有值 / 无旧角色）'
    );

    // [3] down
    await rollbackRa0Migration();
    await withQueryRunner(async (qr) => {
      check('[3] down 成功，RA-0 六列全部移除', !(await ra0ColumnsPresent(qr)));
      const residues = await Promise.all([
        constraintExists(qr, 'fk_ai_agents_character'),
        constraintExists(qr, 'ck_characters_profile_mode'),
        indexExists(qr, 'idx_characters_work_source'),
        indexExists(qr, 'idx_characters_source_character')
      ]);
      check('[3] down 后约束/索引无残留', residues.every((exists) => !exists));
    });

    // [4] 再 up（含回填）
    await runAllMigrations();
    await withQueryRunner(async (qr) => {
      check('[4] 再 up 成功，RA-0 六列恢复', await ra0ColumnsPresent(qr));
      const { c1, c3, c4 } = seed.characterIds;
      const { a1, a2, a3, a4, a5, a6, a7 } = seed.agentIds;
      const map = await agentCharacters(qr, [a1, a2, a3, a4, a5, a6, a7]);
      check('[4] 直接匹配：a.role_id = c.id 且同作品', map.get(a1) === c1);
      check('[4] legacy_id_map 补历史角色', map.get(a2) === c4);
      check('[4] merged 角色指向 merged_into_id', map.get(a3) === c3);
      // 注：down 删除 character_id 列时，种子 a6 的预置值随之消失，再 up 后按回填规则落到 c1
      check('[4] 原预置值 a6（down 后按回填规则落到 c1）', map.get(a6) === c1, `a6 实际=${map.get(a6) ?? 'null'}`);
      check('[4] 跨作品 / 无对应角色保持 NULL（进入未匹配清单）', map.get(a4) === null && map.get(a5) === null);
      check('[4] role_id 为 NULL 的行不参与回填', map.get(a7) === null);
    });

    // 「回填不覆盖已有 character_id」需在列未被 down 删除的状态下验证：
    // 新增一行预置 character_id=c3 但 role_id=c1（按回填规则应指向 c1），重跑回填必须保持 c3
    const guardId = randomUUID();
    await withQueryRunner((qr) =>
      qr.query(
        `INSERT INTO ai_agents (id, author_id, name, model_id, project_id, role_id, character_id)
         VALUES ($1, $2, 'a-预置守卫', 'mock-model-v1', $3, $4, $5)`,
        [guardId, seed.authorId, seed.workId, seed.characterIds.c1, seed.characterIds.c3]
      )
    );
    const guardMap = await rerunBackfill([guardId]);
    check(
      '[4] 回填不覆盖已有 character_id（预置值 c3 保持不变）',
      guardMap.get(guardId) === seed.characterIds.c3,
      `guard 实际=${guardMap.get(guardId) ?? 'null'}`
    );

    // [5] 核对 SQL 实际返回值 + 未匹配清单导出
    const count = await withQueryRunner((qr) => unmatchedCount(qr, seed.authorId));
    console.log(
      `[5] 核对 SQL 实际返回值：SELECT count(*) FROM ai_agents WHERE role_id IS NOT NULL AND character_id IS NULL => ${count}`
    );
    check('[5] 核对结果 = 未匹配清单长度 2（跨作品 + 无对应角色）', count === '2');
    const list = await withQueryRunner((qr) => exportUnmatched(qr, seed.authorId));
    check(
      '[5] 未匹配清单可导出（2 行）',
      list.length === 2,
      list.map((row) => `${row.id}@project=${row.project_id ?? 'null'}`).join(' | ')
    );

    // [6] down→up→down→up 重复循环
    await rollbackRa0Migration();
    await withQueryRunner(async (qr) => check('[6] 第 2 轮 down 成功（列移除）', !(await ra0ColumnsPresent(qr))));
    await runAllMigrations();
    await withQueryRunner(async (qr) => {
      const present = await ra0ColumnsPresent(qr);
      const map = await agentCharacters(qr, [seed.agentIds.a1, seed.agentIds.a2, seed.agentIds.a3]);
      const deterministic =
        map.get(seed.agentIds.a1) === seed.characterIds.c1 &&
        map.get(seed.agentIds.a2) === seed.characterIds.c4 &&
        map.get(seed.agentIds.a3) === seed.characterIds.c3;
      check('[6] 第 2 轮 up 成功且回填结果确定', present && deterministic);
    });
    await rollbackRa0Migration();
    await runAllMigrations();
    await withQueryRunner(async (qr) => {
      check('[6] 第 3 轮 down→up 成功，列已恢复', await ra0ColumnsPresent(qr));
      check('[5] 循环后核对 SQL 仍为 2（回填幂等）', (await unmatchedCount(qr, seed.authorId)) === '2');
    });

    // [7] 约束负例（最终 up 状态）
    await withQueryRunner(async (qr) => {
      await expectPgErrorCode(
        qr,
        '[7] CHECK 拒绝非法 profile_mode',
        `INSERT INTO characters (id, work_id, name, name_key, profile_mode)
         VALUES ($1, $2, '非法模式', 'illegal-mode', 'both')`,
        [randomUUID(), seed.workId],
        '23514'
      );
      await expectPgErrorCode(
        qr,
        '[7] CHECK 拒绝 detached 且 source_character_id 非空',
        `INSERT INTO characters (id, work_id, name, name_key, source_character_id, profile_mode)
         VALUES ($1, $2, '矛盾模式', 'conflict-mode', $3, 'detached')`,
        [randomUUID(), seed.workId, seed.knowledgeEntryId],
        '23514'
      );
      await expectPgErrorCode(
        qr,
        '[7] CHECK 拒绝 profile_overrides 非对象',
        `INSERT INTO characters (id, work_id, name, name_key, profile_overrides)
         VALUES ($1, $2, '非法覆盖', 'bad-overrides', '[1,2]'::jsonb)`,
        [randomUUID(), seed.workId],
        '23514'
      );

      const insertWriteback = (taskId: string, mode: string | null): Promise<unknown> =>
        qr.query(
          `INSERT INTO role_profile_writebacks
             (id, task_id, work_id, character_id, channel, status, applied_version, applied_by, applied_mode)
           VALUES ($1, $2, $3, $4, 'flowise', 'applied', 1, $5, $6)`,
          [randomUUID(), taskId, seed.workId, seed.characterIds.c1, seed.authorId, mode]
        );
      try {
        await insertWriteback(seed.taskIds[0] as string, 'overrides');
        await insertWriteback(seed.taskIds[1] as string, null);
        check('[7] applied_mode 合法值与 NULL（历史行）可写入', true);
      } catch (error) {
        throw new Error(`FAIL applied_mode 合法值写入失败：${String(error)}`);
      }
      await expectPgErrorCode(
        qr,
        '[7] CHECK 拒绝非法 applied_mode',
        `INSERT INTO role_profile_writebacks
           (id, task_id, work_id, character_id, channel, status, applied_version, applied_by, applied_mode)
         VALUES ($1, $2, $3, $4, 'flowise', 'applied', 1, $5, 'write')`,
        [randomUUID(), seed.taskIds[2] as string, seed.workId, seed.characterIds.c1, seed.authorId],
        '23514'
      );
    });

    console.log(`\n全部 ${passed.length} 项检查 PASS（临时库：${ORIGIN}/${DB_NAME}）`);
  } finally {
    try {
      await resetDatabase(admin);
      await admin.query(`DROP DATABASE IF EXISTS "${DB_NAME}"`);
    } finally {
      await admin.end();
    }
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
