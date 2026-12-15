import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { CharacterArcs1762800000300 } from './migrations/1762800000300-character-arcs';

// M3c-6 T14 数据库级测试：角色弧光迁移 1762800000300
// 覆盖：up 建 character_arcs / character_arc_stages、active 部分唯一索引、
//       position CHECK、可延迟唯一约束、character_growth_events.arc_stage_id 外键 SET NULL；
//       down 可回滚、再 up 可重建。走隔离库，与共用主测试库互不影响。

const ISOLATED_DB_NAME = 'storyforge_character_arcs_test';
const migration = new CharacterArcs1762800000300();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(displayName: string): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [`m3c6-t14-${randomUUID()}@test.local`, displayName]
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

async function insertCharacter(workId: string, name: string): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO characters (id, work_id, name, name_key) VALUES ($1, $2, $3, $4)`,
    [id, workId, name, name.toLowerCase()]
  );
  return id;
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

async function constraintIsDeferrable(name: string): Promise<boolean> {
  const rows = await queryRows<{ deferrable: boolean }>(
    `SELECT c.condeferrable AS deferrable FROM pg_constraint c WHERE c.conname = $1`,
    [name]
  );
  return rows[0]?.deferrable === true;
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('M3c-6 T14 角色弧光迁移 1762800000300', () => {
  let authorId: string;
  let workId: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    authorId = await insertAuthor('m3c6-t14-owner');
    workId = await insertWork(authorId, 'M3c-6 T14 测试作品');
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：两张表、active 唯一索引与查询索引均已建立', async () => {
    expect(await tableExists('character_arcs')).toBe(true);
    expect(await tableExists('character_arc_stages')).toBe(true);
    expect(await indexExists('uq_character_arc_active')).toBe(true);
    expect(await indexExists('idx_character_arcs_work')).toBe(true);
    expect(await indexExists('idx_growth_events_arc_stage')).toBe(true);
  });

  it('约束：FK / CHECK 齐全，position 唯一约束可延迟', async () => {
    expect(await constraintExists('fk_character_arc_work')).toBe(true);
    expect(await constraintExists('fk_character_arc_character')).toBe(true);
    expect(await constraintExists('ck_character_arc_status')).toBe(true);
    expect(await constraintExists('fk_character_arc_stage_arc')).toBe(true);
    expect(await constraintExists('ck_character_arc_stage_position')).toBe(true);
    expect(await constraintExists('uq_character_arc_stage_position')).toBe(true);
    expect(await constraintIsDeferrable('uq_character_arc_stage_position')).toBe(true);
    expect(await constraintExists('fk_growth_event_arc_stage')).toBe(true);
  });

  it('每角色最多一条 active 弧光；archived 不受限制', async () => {
    const arcId = randomUUID();
    const ownerId = await insertCharacter(workId, '唯一弧光角色');
    await queryRows(
      `INSERT INTO character_arcs (id, work_id, character_id, name, created_by) VALUES ($1, $2, $3, '主弧光', $4)`,
      [arcId, workId, ownerId, authorId]
    );
    const rows = await queryRows<{ status: string; description: string }>(
      `SELECT status, description FROM character_arcs WHERE id = $1`,
      [arcId]
    );
    expect(rows[0]?.status).toBe('active');
    expect(rows[0]?.description).toBe('');

    await expectPgError(
      queryRows(
        `INSERT INTO character_arcs (id, work_id, character_id, name, created_by) VALUES ($1, $2, $3, '第二条', $4)`,
        [randomUUID(), workId, ownerId, authorId]
      ),
      '23505'
    );
    await queryRows(
      `INSERT INTO character_arcs (id, work_id, character_id, name, status, created_by)
       VALUES ($1, $2, $3, '旧弧光', 'archived', $4)`,
      [randomUUID(), workId, ownerId, authorId]
    );
  });

  it('阶段 position 必须在 1–7，且同弧光 position 唯一', async () => {
    const arcId = randomUUID();
    const ownerId = await insertCharacter(workId, '阶段角色');
    await queryRows(
      `INSERT INTO character_arcs (id, work_id, character_id, name, created_by) VALUES ($1, $2, $3, '阶段弧光', $4)`,
      [arcId, workId, ownerId, authorId]
    );
    const stageId = randomUUID();
    await queryRows(
      `INSERT INTO character_arc_stages (id, arc_id, name, position) VALUES ($1, $2, '起点', 1)`,
      [stageId, arcId]
    );
    await expectPgError(
      queryRows(`INSERT INTO character_arc_stages (id, arc_id, name, position) VALUES ($1, $2, '越界', 8)`, [
        randomUUID(),
        arcId
      ]),
      '23514'
    );
    await expectPgError(
      queryRows(`INSERT INTO character_arc_stages (id, arc_id, name, position) VALUES ($1, $2, '重复', 1)`, [
        randomUUID(),
        arcId
      ]),
      '23505'
    );
  });

  it('成长事件绑定阶段：删除阶段后 arc_stage_id 置空（SET NULL）', async () => {
    const arcId = randomUUID();
    const stageId = randomUUID();
    const ownerId = await insertCharacter(workId, '绑定角色');
    await queryRows(
      `INSERT INTO character_arcs (id, work_id, character_id, name, created_by) VALUES ($1, $2, $3, '绑定弧光', $4)`,
      [arcId, workId, ownerId, authorId]
    );
    await queryRows(
      `INSERT INTO character_arc_stages (id, arc_id, name, position) VALUES ($1, $2, '起点', 1)`,
      [stageId, arcId]
    );
    const eventId = randomUUID();
    await queryRows(
      `INSERT INTO character_growth_events (id, work_id, character_id, title, arc_stage_id)
       VALUES ($1, $2, $3, '觉醒', $4)`,
      [eventId, workId, ownerId, stageId]
    );
    await queryRows(`DELETE FROM character_arc_stages WHERE id = $1`, [stageId]);
    const rows = await queryRows<{ arc_stage_id: string | null }>(
      `SELECT arc_stage_id FROM character_growth_events WHERE id = $1`,
      [eventId]
    );
    expect(rows[0]?.arc_stage_id).toBeNull();
  });

  it('down 可回滚，再 up 可重建', async () => {
    await migration.down(qr);
    expect(await tableExists('character_arcs')).toBe(false);
    expect(await tableExists('character_arc_stages')).toBe(false);
    const columns = await queryRows<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_name = 'character_growth_events' AND column_name = 'arc_stage_id'
       ) AS exists`
    );
    expect(columns[0]?.exists).toBe(false);

    await migration.up(qr);
    expect(await tableExists('character_arcs')).toBe(true);
    expect(await tableExists('character_arc_stages')).toBe(true);
  });
});
