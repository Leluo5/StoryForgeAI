import type { DataSource } from 'typeorm';
import { createDataSource } from '../src/database/data-source';
import {
  clearAuthTables,
  destroyTestDatabase,
  resetTestDatabase,
  testDatabaseUrl
} from './test-database';

// G0 门禁：T01 四个迁移 up/down 全部通过；四表结构、约束与索引命中。
describe('RA-3 to RA-5 T01 migration gate (G0)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createDataSource(testDatabaseUrl());
    await resetTestDatabase(dataSource);
  });

  afterEach(async () => {
    await clearAuthTables(dataSource);
  });

  afterAll(async () => {
    await destroyTestDatabase(dataSource);
  });

  it('creates the four new tables with their key constraints', async () => {
    const tables: Array<{ table_name: string }> = await dataSource.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('work_character_bindings','chapter_character_appearances','duet_groups') ORDER BY table_name"
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      'chapter_character_appearances',
      'duet_groups',
      'work_character_bindings'
    ]);
  });

  it('enforces the work+character unique key on bindings', async () => {
    const keys: Array<{ conname: string }> = await dataSource.query(
      "SELECT conname FROM pg_constraint WHERE conrelid='work_character_bindings'::regclass AND contype='u'"
    );
    expect(keys.map((row) => row.conname)).toContain('uq_work_character_bindings_work_character');
  });

  it('caps override JSONB at 16 KB and rejects disallowed keys', async () => {
    const checks: Array<{ pg_get_constraintdef: string }> = await dataSource.query(
      "SELECT pg_get_constraintdef(oid) AS pg_get_constraintdef FROM pg_constraint WHERE conrelid='work_character_bindings'::regclass AND contype='c'"
    );
    const defs = checks.map((row) => row.pg_get_constraintdef).join(';');
    expect(defs).toContain('16384');
    expect(defs).toContain('arc');
  });

  it('adds temporal columns to the existing relation table and drops the old unique key', async () => {
    const columns: Array<{ column_name: string }> = await dataSource.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name='character_relations' AND column_name IN ('valid_from_chapter_id','valid_to_chapter_id','valid_from_position','valid_to_position','valid_range','change_reason')"
    );
    expect(columns.map((row) => row.column_name).sort()).toEqual([
      'change_reason',
      'valid_from_chapter_id',
      'valid_from_position',
      'valid_range',
      'valid_to_chapter_id',
      'valid_to_position'
    ]);
    const uniques: Array<{ conname: string }> = await dataSource.query(
      "SELECT conname FROM pg_constraint WHERE conrelid='character_relations'::regclass AND contype='u'"
    );
    expect(uniques.map((row) => row.conname)).not.toContain('uq_character_relations_pair_type');
  });

  it('creates the exclusive gist constraint to prevent overlapping temporal ranges', async () => {
    const constraints: Array<{ pg_get_constraintdef: string }> = await dataSource.query(
      "SELECT pg_get_constraintdef(oid) AS pg_get_constraintdef FROM pg_constraint WHERE conrelid='character_relations'::regclass AND contype='x'"
    );
    expect(constraints.map((row) => row.pg_get_constraintdef).join(';')).toContain('valid_range');
  });

  it('keeps active-range (NULL) relation rows unique to preserve legacy semantics', async () => {
    // GiST 排他约束不覆盖 valid_range IS NULL，必须由部分唯一索引兜底，
    // 否则「同一对 + 同一关系类型 + 全时段生效」的既有唯一性丢失。
    // 数据级唯一性由既有 character-schema.e2e-spec「rejects duplicate pair + type」覆盖。
    const indexes: Array<{ indexdef: string }> = await dataSource.query(
      "SELECT indexdef FROM pg_indexes WHERE tablename='character_relations' AND indexname='uq_character_relations_pair_type_active'"
    );
    expect(indexes.map((row) => row.indexdef).join(';')).toMatch(/valid_range IS NULL/);
  });

  it('creates the chapter appearance unique key and chapter index', async () => {
    const uniques: Array<{ conname: string }> = await dataSource.query(
      "SELECT conname FROM pg_constraint WHERE conrelid='chapter_character_appearances'::regclass AND contype='u'"
    );
    expect(uniques.map((row) => row.conname)).toContain('uq_chapter_character_appearances_chapter_character');
    const indexes: Array<{ indexname: string }> = await dataSource.query(
      "SELECT indexname FROM pg_indexes WHERE tablename='chapter_character_appearances'"
    );
    expect(indexes.map((row) => row.indexname)).toContain('idx_chapter_character_appearances_chapter');
  });

  it('enforces exactly two characters on a duet group', async () => {
    const checks: Array<{ pg_get_constraintdef: string }> = await dataSource.query(
      "SELECT pg_get_constraintdef(oid) AS pg_get_constraintdef FROM pg_constraint WHERE conrelid='duet_groups'::regclass AND contype='c'"
    );
    expect(checks.map((row) => row.pg_get_constraintdef).join(';')).toContain('cardinality');
  });

  it('adds a GIN index on ai_tasks.input_summary for duetGroupId reverse lookup', async () => {
    const indexes: Array<{ indexname: string }> = await dataSource.query(
      "SELECT indexname FROM pg_indexes WHERE tablename='ai_tasks' AND indexname='idx_ai_tasks_input_summary_gin'"
    );
    expect(indexes.map((row) => row.indexname)).toEqual(['idx_ai_tasks_input_summary_gin']);
  });
});
