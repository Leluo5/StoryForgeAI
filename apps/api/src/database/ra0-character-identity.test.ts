import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import {
  backfillAgentCharacterId,
  Ra0CharacterIdentityMigration1762200000000
} from './migrations/1762200000000-ra0-character-identity';

// RA-0 T02 数据库级测试：角色身份迁移 1762200000000
// 覆盖：新增列默认值与约束、CHECK 拒绝非法值、回填三段语义（直接/legacy_id_map/merged→merged_into）、
//       回填不覆盖已有 character_id、未匹配清单可导出、迁移 down→up→down→up 可重复执行。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_ra0_identity_test';
const migration = new Ra0CharacterIdentityMigration1762200000000();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(displayName: string): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [`ra0-t02-${randomUUID()}@test.local`, displayName]
  );
  const row = rows[0];
  if (!row) throw new Error('insertAuthor 未返回 id');
  return row.id;
}

async function insertWork(authorId: string, title: string): Promise<string> {
  const id = randomUUID();
  await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, $3)`, [id, authorId, title]);
  return id;
}

interface InsertCharacterOptions {
  status?: string;
  mergedIntoId?: string | null;
}

async function insertCharacter(
  workId: string,
  name: string,
  options: InsertCharacterOptions = {}
): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO characters (id, work_id, name, name_key, status, merged_into_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, workId, name, name.toLowerCase(), options.status ?? 'active', options.mergedIntoId ?? null]
  );
  return id;
}

async function insertAgent(
  authorId: string,
  name: string,
  projectId: string | null,
  roleId: string | null,
  characterId: string | null = null
): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO ai_agents (id, author_id, name, model_id, project_id, role_id, character_id)
     VALUES ($1, $2, $3, 'mock-model-v1', $4, $5, $6)`,
    [id, authorId, name, projectId, roleId, characterId]
  );
  return id;
}

async function insertKnowledgeCharacter(ownerId: string, titleKey: string): Promise<string> {
  const id = randomUUID();
  // uq_knowledge_global_hash：global 条目按 content_hash 唯一，必须每行不同
  const contentHash = randomUUID().replace(/-/g, '').repeat(4).slice(0, 64);
  await queryRows(
    `INSERT INTO knowledge_entries
       (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash)
     VALUES ($1, $2, 'global', 'character', $3, $3, '角色原始资料', $4)`,
    [id, ownerId, titleKey, contentHash]
  );
  return id;
}

async function insertCharacterV2(workId: string, name: string, sourceCharacterId: string | null, profileOverrides: string): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO characters (id, work_id, name, name_key, source_character_id, profile_mode, profile_overrides)
     VALUES ($1, $2, $3, $4, $5, 'linked', $6::jsonb)`,
    [id, workId, name, name.toLowerCase(), sourceCharacterId, profileOverrides]
  );
  return id;
}

async function columnInfo(
  table: string,
  column: string
): Promise<{ is_nullable: string; column_default: string | null } | undefined> {
  const rows = await queryRows<{ is_nullable: string; column_default: string | null }>(
    `SELECT is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return rows[0];
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = $1 AND n.nspname = 'public'
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

/** RA-0 相关列是否全部存在（characters 4 列 + ai_agents.character_id + role_profile_writebacks.applied_mode） */
async function ra0ColumnsPresent(): Promise<boolean> {
  const rows = await queryRows<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND (
       (table_name = 'characters' AND column_name IN
         ('source_character_id', 'profile_mode', 'profile_overrides', 'profile_linked_at'))
       OR (table_name = 'ai_agents' AND column_name = 'character_id')
       OR (table_name = 'role_profile_writebacks' AND column_name = 'applied_mode')
     )`
  );
  return rows.length === 6;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('RA-0 T02 角色身份迁移 1762200000000', () => {
  let authorId: string;
  let workId: string;

  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本迁移）
    qr = source.createQueryRunner();
    authorId = await insertAuthor('ra0-t02-owner');
    workId = await insertWork(authorId, 'RA-0 T02 测试作品');
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('characters 新增 4 列，默认值与可空性符合方案 §4.1', async () => {
    const source_character_id = await columnInfo('characters', 'source_character_id');
    expect(source_character_id?.is_nullable).toBe('YES');
    expect(source_character_id?.column_default).toBeNull();

    const profile_mode = await columnInfo('characters', 'profile_mode');
    expect(profile_mode?.is_nullable).toBe('NO');
    expect(profile_mode?.column_default).toContain('detached');

    const profile_overrides = await columnInfo('characters', 'profile_overrides');
    expect(profile_overrides?.is_nullable).toBe('NO');
    expect(profile_overrides?.column_default).toContain('{}');

    const profile_linked_at = await columnInfo('characters', 'profile_linked_at');
    expect(profile_linked_at?.is_nullable).toBe('YES');
    expect(profile_linked_at?.column_default).toBeNull();
  });

  it('ai_agents.character_id 与 role_profile_writebacks.applied_mode 可空无默认（历史行不回填）', async () => {
    const characterId = await columnInfo('ai_agents', 'character_id');
    expect(characterId?.is_nullable).toBe('YES');
    expect(characterId?.column_default).toBeNull();

    const appliedMode = await columnInfo('role_profile_writebacks', 'applied_mode');
    expect(appliedMode?.is_nullable).toBe('YES');
    expect(appliedMode?.column_default).toBeNull();
  });

  it('外键 / CHECK / 索引均已建立', async () => {
    expect(await constraintExists('fk_characters_source_character')).toBe(true);
    expect(await constraintExists('ck_characters_profile_mode')).toBe(true);
    expect(await constraintExists('ck_characters_profile_overrides_object')).toBe(true);
    expect(await constraintExists('fk_ai_agents_character')).toBe(true);
    expect(await constraintExists('ck_role_profile_writebacks_applied_mode')).toBe(true);
    expect(await indexExists('idx_characters_source_character')).toBe(true);
    expect(await indexExists('idx_characters_work_source')).toBe(true);
  });

  it('CHECK 拒绝非法 profile_mode', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO characters (id, work_id, name, name_key, profile_mode)
         VALUES ($1, $2, '非法模式', 'illegal-mode', 'both')`,
        [randomUUID(), workId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝 detached 且 source_character_id 非空', async () => {
    const entryId = await insertKnowledgeCharacter(authorId, `ck-detached-${randomUUID()}`);
    await expectPgError(
      queryRows(
        `INSERT INTO characters (id, work_id, name, name_key, source_character_id, profile_mode)
         VALUES ($1, $2, '矛盾模式', 'conflict-mode', $3, 'detached')`,
        [randomUUID(), workId, entryId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝 profile_overrides 非对象（数组 / 字符串 / null）', async () => {
    for (const invalid of ['[1,2]', '"text"', 'null']) {
      await expectPgError(
        queryRows(
          `INSERT INTO characters (id, work_id, name, name_key, profile_overrides)
           VALUES ($1, $2, '非法覆盖', 'illegal-overrides', $3::jsonb)`,
          [randomUUID(), workId, invalid]
        ),
        '23514'
      );
    }
  });

  it('linked 合法写入；硬删全局条目后 source_character_id 置 NULL（D7，profile_mode 保持 linked）', async () => {
    const entryId = await insertKnowledgeCharacter(authorId, `linked-${randomUUID()}`);
    const characterId = await insertCharacterV2(workId, '链接角色', entryId, '{"identity":"覆盖"}');

    await queryRows(`DELETE FROM knowledge_entries WHERE id = $1`, [entryId]);
    const rows = await queryRows<{ source_character_id: string | null; profile_mode: string }>(
      `SELECT source_character_id, profile_mode FROM characters WHERE id = $1`,
      [characterId]
    );
    expect(rows[0]?.source_character_id).toBeNull();
    expect(rows[0]?.profile_mode).toBe('linked');
  });

  it('回填三段：直接 / legacy_id_map / merged→merged_into；不覆盖已有值；未匹配清单可导出', async () => {
    const backfillAuthor = await insertAuthor('ra0-t02-backfill');
    const w1 = await insertWork(backfillAuthor, '回填作品 W1');
    const w2 = await insertWork(backfillAuthor, '回填作品 W2');

    const c1 = await insertCharacter(w1, '直配角色');
    const c3 = await insertCharacter(w1, '合并目标角色');
    const c2 = await insertCharacter(w1, '被合并角色', { status: 'merged', mergedIntoId: c3 });
    const c4 = await insertCharacter(w1, '历史映射角色');

    const legacyRoleId = randomUUID();
    await queryRows(`INSERT INTO legacy_id_map (domain, legacy_id, new_id) VALUES ('character', $1, $2)`, [
      legacyRoleId,
      c4
    ]);

    const a1 = await insertAgent(backfillAuthor, 'a-直配', w1, c1);
    const a2 = await insertAgent(backfillAuthor, 'a-历史映射', w1, legacyRoleId);
    const a3 = await insertAgent(backfillAuthor, 'a-已合并', w1, c2);
    const a4 = await insertAgent(backfillAuthor, 'a-跨作品', w2, c1);
    const a5 = await insertAgent(backfillAuthor, 'a-无对应角色', w1, randomUUID());
    const a6 = await insertAgent(backfillAuthor, 'a-已有新身份', w1, c1, c3);
    const a7 = await insertAgent(backfillAuthor, 'a-无旧角色', w1, null);

    const unmatched = await backfillAgentCharacterId(qr);
    const unmatchedForAuthor = unmatched.filter((row) => row.author_id === backfillAuthor);
    expect(unmatchedForAuthor.map((row) => row.id).sort()).toEqual([a4, a5].sort());
    expect(unmatchedForAuthor.every((row) => typeof row.role_id === 'string' && row.role_id.length > 0)).toBe(true);

    const rows = await queryRows<{ id: string; character_id: string | null }>(
      `SELECT id, character_id FROM ai_agents WHERE id = ANY($1::uuid[])`,
      [[a1, a2, a3, a4, a5, a6, a7]]
    );
    const byId = new Map(rows.map((row) => [row.id, row.character_id]));
    expect(byId.get(a1)).toBe(c1);
    expect(byId.get(a2)).toBe(c4);
    expect(byId.get(a3)).toBe(c3);
    expect(byId.get(a4)).toBeNull();
    expect(byId.get(a5)).toBeNull();
    expect(byId.get(a6)).toBe(c3); // 不覆盖已有值
    expect(byId.get(a7)).toBeNull();

    // 回填后核对 SQL：未匹配 = 清单长度（不静默丢弃）
    const check = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM ai_agents
       WHERE author_id = $1 AND role_id IS NOT NULL AND character_id IS NULL`,
      [backfillAuthor]
    );
    expect(check[0]?.count).toBe('2');

    // 幂等：重复回填不改变结果
    const unmatchedAgain = await backfillAgentCharacterId(qr);
    expect(unmatchedAgain.filter((row) => row.author_id === backfillAuthor).map((row) => row.id).sort()).toEqual(
      [a4, a5].sort()
    );
  });

  it('role_profile_writebacks.applied_mode：NULL / detached / overrides 合法，非法值被拒', async () => {
    const work = await insertWork(authorId, '写回测试作品');
    const volumeId = randomUUID();
    await queryRows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [
      volumeId,
      work
    ]);
    const chapterId = randomUUID();
    await queryRows(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第一章', 0, '{}'::jsonb, $4)`,
      [chapterId, work, volumeId, 'b'.repeat(64)]
    );
    const characterId = await insertCharacter(work, '写回角色');

    const taskIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const taskId = randomUUID();
      await queryRows(
        `INSERT INTO ai_tasks (id, idempotency_key, work_id, chapter_id, tool, input_summary, base_version, created_by)
         VALUES ($1, $2, $3, $4, 'polish', '{}'::jsonb, 0, $5)`,
        [taskId, `ra0-t02-${randomUUID()}`, work, chapterId, authorId]
      );
      taskIds.push(taskId);
    }

    for (const mode of ['detached', 'overrides'] as const) {
      const taskId = taskIds.pop();
      if (!taskId) throw new Error('任务种子不足');
      await queryRows(
        `INSERT INTO role_profile_writebacks
           (id, task_id, work_id, character_id, channel, status, applied_version, applied_by, applied_mode)
         VALUES ($1, $2, $3, $4, 'flowise', 'applied', 1, $5, $6)`,
        [randomUUID(), taskId, work, characterId, authorId, mode]
      );
    }

    // 历史行式写入（applied_mode 为 NULL）合法
    const nullTaskId = taskIds.pop();
    if (!nullTaskId) throw new Error('任务种子不足');
    await queryRows(
      `INSERT INTO role_profile_writebacks
         (id, task_id, work_id, character_id, channel, status, applied_version, applied_by)
       VALUES ($1, $2, $3, $4, 'coze', 'applied', 1, $5)`,
      [randomUUID(), nullTaskId, work, characterId, authorId]
    );

    const invalidTaskId = taskIds.pop();
    if (!invalidTaskId) throw new Error('任务种子不足');
    await expectPgError(
      queryRows(
        `INSERT INTO role_profile_writebacks
           (id, task_id, work_id, character_id, channel, status, applied_version, applied_by, applied_mode)
         VALUES ($1, $2, $3, $4, 'flowise', 'applied', 1, $5, 'write')`,
        [randomUUID(), invalidTaskId, work, characterId, authorId]
      ),
      '23514'
    );
  });

  it('down → up → down → up 可重复执行且不报错', async () => {
    expect(await ra0ColumnsPresent()).toBe(true);

    await migration.down(qr);
    expect(await ra0ColumnsPresent()).toBe(false);
    expect(await constraintExists('fk_ai_agents_character')).toBe(false);
    expect(await indexExists('idx_characters_work_source')).toBe(false);

    await migration.up(qr);
    expect(await ra0ColumnsPresent()).toBe(true);
    expect(await constraintExists('ck_characters_profile_mode')).toBe(true);

    await migration.down(qr);
    expect(await ra0ColumnsPresent()).toBe(false);

    await migration.up(qr);
    expect(await ra0ColumnsPresent()).toBe(true);
    // 重新 up 后回填仍可执行（role_id 留存，回填结果确定）
    await backfillAgentCharacterId(qr);
  }, 60_000);
});
