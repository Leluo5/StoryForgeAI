import type { MigrationInterface, QueryRunner } from 'typeorm';

// W1–W4 遗留缺口 #1/#2/#3（契约口径方案 v1.0 §二–§四，2026-12-20 拍板）——同一条迁移。
// 1) #1 `consistency_findings.entity_id` 放开 NOT NULL：角色称呼规则里「同名歧义」「未登记称呼」
//    没有唯一角色（character_id 可为 null），原列语义装不下。
// 2) #2 追加段落定位三列：paragraph_pid / "offset" / length，全部可空、旧行留 NULL；
//    非正文对象类规则（W25a 六条）一律 null，只有角色称呼规则填真实值。
// 3) #3 新建 consistency_ignores：忽略状态（ignored / resolved）与计数（consistency_ignore_stats）
//    分离；主键 (work_id, rule_code, fingerprint)，键去 offset。
//    历史 consistency_ignore_stats 行回填为「已忽略 + 未记录原因」，ON CONFLICT DO NOTHING 幂等。
//
// ⚠️ 不可逆点（down 必读）：
//    up 期间新规则会把 `entity_id IS NULL` 的 finding 落库（同名歧义 / 未登记称呼）。
//    down 要恢复 `entity_id NOT NULL`，必须先 DELETE 这些行——删掉即不可恢复（run 明细丢失，
//    ignore_stats 计数仍在）。因此 down 内含破坏性 DELETE，只能用于「确认可丢弃新规则命中明细」的回滚。
//    down 不把 consistency_ignores 回写 ignore_stats，故回滚后历史忽略计数完整。
export class ConsistencyCharacterRules1762800002600 implements MigrationInterface {
  name = 'ConsistencyCharacterRules1762800002600';

  async up(queryRunner: QueryRunner): Promise<void> {
    // #1 entity_id 放开（放宽约束，无需回填）
    await queryRunner.query(`
      ALTER TABLE consistency_findings
        ALTER COLUMN entity_id DROP NOT NULL
    `);
    // #2 段落定位三列（可空；offset 为 SQL 关键字，需引号）
    await queryRunner.query(`
      ALTER TABLE consistency_findings
        ADD COLUMN IF NOT EXISTS paragraph_pid varchar(64),
        ADD COLUMN IF NOT EXISTS "offset" integer,
        ADD COLUMN IF NOT EXISTS length integer
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'ck_consistency_finding_location'
        ) THEN
          ALTER TABLE consistency_findings
            ADD CONSTRAINT ck_consistency_finding_location
            CHECK (
              (("offset" IS NULL OR "offset" >= 0) AND (length IS NULL OR length >= 0))
              AND (paragraph_pid IS NULL OR char_length(paragraph_pid) <= 64)
            );
        END IF;
      END $$;
    `);
    // #3 忽略状态表（状态与计数分离）
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS consistency_ignores (
        work_id uuid NOT NULL,
        rule_code varchar(32) NOT NULL,
        fingerprint char(64) NOT NULL,
        reason varchar(200) NOT NULL DEFAULT '',
        status varchar(16) NOT NULL DEFAULT 'ignored',
        updated_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (work_id, rule_code, fingerprint),
        CONSTRAINT fk_consistency_ignore_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_consistency_ignore_author FOREIGN KEY (updated_by)
          REFERENCES authors(id) ON DELETE SET NULL,
        CONSTRAINT ck_consistency_ignore_status CHECK (status IN ('ignored','resolved'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_consistency_ignores_work_status
        ON consistency_ignores(work_id, status)
    `);
    // 历史计数行幂等回填（不写回 ignore_stats；重复执行不重复插）
    await queryRunner.query(`
      INSERT INTO consistency_ignores (work_id, rule_code, fingerprint, reason, status, updated_by, created_at, updated_at)
      SELECT work_id, rule_code, fingerprint, '历史忽略（未记录原因）', 'ignored', NULL, last_ignored_at, last_ignored_at
      FROM consistency_ignore_stats
      ON CONFLICT (work_id, rule_code, fingerprint) DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_consistency_ignores_work_status');
    await queryRunner.query('DROP TABLE IF EXISTS consistency_ignores');
    // 不可逆点：先删无实体行，否则 entity_id 无法恢复 NOT NULL（删掉的 run 明细不可恢复）
    await queryRunner.query('DELETE FROM consistency_findings WHERE entity_id IS NULL');
    await queryRunner.query(`
      ALTER TABLE consistency_findings
        DROP CONSTRAINT IF EXISTS ck_consistency_finding_location,
        DROP COLUMN IF EXISTS length,
        DROP COLUMN IF EXISTS "offset",
        DROP COLUMN IF EXISTS paragraph_pid
    `);
    await queryRunner.query(`
      ALTER TABLE consistency_findings
        ALTER COLUMN entity_id SET NOT NULL
    `);
  }
}
