import type { DataSource } from 'typeorm';
import { createDataSource } from '../src/database/data-source';
import { WorkCharacterBindingSnapshot1762600000400 } from '../src/database/migrations/1762600000400-work-character-binding-snapshot';
import {
  clearAuthTables,
  createIsolatedTestDatabase,
  destroyTestDatabase,
  dropIsolatedTestDatabase,
  resetTestDatabase,
  testDatabaseUrl
} from './test-database';

// G2 门禁：T03 迁移（work_character_bindings.previous_snapshot 列）up/down 对称。
// 在隔离库上验证：up 后列存在且可空；down 后列消失；再次 up 恢复。
describe('RA-3 to RA-5 T03 migration gate (G2)', () => {
  let dataSource: DataSource;
  let isolatedUrl: string;

  beforeAll(async () => {
    isolatedUrl = await createIsolatedTestDatabase('storyforge_ra3_t03_migration_test');
    dataSource = createDataSource(isolatedUrl);
    await resetTestDatabase(dataSource);
  }, 300_000);

  afterEach(async () => {
    await clearAuthTables(dataSource);
  });

  afterAll(async () => {
    await destroyTestDatabase(dataSource);
    await dropIsolatedTestDatabase('storyforge_ra3_t03_migration_test');
  }, 300_000);

  it('up: adds previous_snapshot jsonb nullable column to work_character_bindings', async () => {
    const columns: Array<{ column_name: string; data_type: string; is_nullable: string }> =
      await dataSource.query(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_name = 'work_character_bindings' AND column_name = 'previous_snapshot'`
      );
    expect(columns).toHaveLength(1);
    expect(columns[0]!.data_type).toBe('jsonb');
    expect(columns[0]!.is_nullable).toBe('YES');
  });

  it('up/down symmetric: rollback drops the column, re-run restores it', async () => {
    // down（只回滚被测迁移）
    // 不能再用 undoLastMigration：后续功能域会继续追加迁移，最后一条已不是本迁移。
    // 直接执行该迁移的 down() 并删除其迁移记录，效果等价于 undoLastMigration 作用于本迁移。
    const [migration] = [new WorkCharacterBindingSnapshot1762600000400()];
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    try {
      await migration.down(runner);
      await dataSource.query('DELETE FROM migrations WHERE name = $1', [migration.name]);
    } finally {
      await runner.release();
    }
    let after = await dataSource.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'work_character_bindings' AND column_name = 'previous_snapshot'`
    );
    expect(after).toHaveLength(0);

    // up（重新执行）
    await dataSource.runMigrations();
    after = await dataSource.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'work_character_bindings' AND column_name = 'previous_snapshot'`
    );
    expect(after).toHaveLength(1);
    expect(after[0]!.column_name).toBe('previous_snapshot');
  });
});
