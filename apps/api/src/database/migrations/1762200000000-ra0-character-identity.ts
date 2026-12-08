import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-0 T02：角色身份迁移 ai_agents.role_id → ai_agents.character_id + 角色档案双层模型（作品副本 + 链接全局知识库条目）
//
// 真源：docs/02-技术与架构/角色档案双层模型与身份映射技术方案.md §4.1 / §4.2 / §七
// 前置：knowledge_entries 由 1760600000000-knowledge-base 建立，ai_agents.character_id 外键合法
//
// A. characters 加 4 列 + 1 外键 + 2 CHECK + 2 索引（方案 §4.1；§七 P1 写「三列」为笔误，以 §4.1 为准）
// B. ai_agents 加 character_id 列 + 外键 + 三段回填（方案 §7.2，同一事务，不覆盖已有值）
// C. role_profile_writebacks 加 applied_mode（方案 §六；写入语义属 T07，本迁移只加列）
//
// 回填后核对 SQL（T02 完成标准 2）：
//   SELECT count(*) FROM ai_agents WHERE role_id IS NOT NULL AND character_id IS NULL;
// —— 结果为 0，或命中行即「未匹配清单」，本迁移在日志中导出，绝不静默丢弃。

/** 回填三条 UPDATE 都匹配不上的行（= 未匹配清单，至少可从迁移日志导出） */
export interface UnmatchedAgentIdentityRow {
  id: string;
  author_id: string | null;
  project_id: string | null;
  role_id: string;
}

/** 三段回填 SQL（方案 §7.2），必须在同一个事务内执行；三段都带 character_id IS NULL 守卫以保证不覆盖已有值 */
export async function backfillAgentCharacterId(queryRunner: QueryRunner): Promise<UnmatchedAgentIdentityRow[]> {
  const ownsTransaction = !queryRunner.isTransactionActive;
  if (ownsTransaction) {
    await queryRunner.startTransaction();
  }
  try {
    // ① 直接匹配：同作品 + 角色未被合并（跳过 merged，merged 走 ③）
    await queryRunner.query(`
      UPDATE ai_agents a
      SET character_id = c.id
      FROM characters c
      WHERE a.role_id = c.id
        AND a.project_id = c.work_id
        AND c.status <> 'merged'
        AND a.character_id IS NULL
    `);
    // ② legacy_id_map（domain='character'）：同作品下补历史非 UUID 角色
    //    注意：PG 的 UPDATE ... FROM 中，JOIN 的 ON 不允许引用更新目标表，故同作品判断放 WHERE
    await queryRunner.query(`
      UPDATE ai_agents a
      SET character_id = c.id
      FROM legacy_id_map m
      JOIN characters c ON c.id = m.new_id
      WHERE m.domain = 'character'
        AND m.legacy_id = a.role_id::text
        AND c.work_id = a.project_id
        AND a.character_id IS NULL
    `);
    // ③ merged 角色：指向合并目标
    await queryRunner.query(`
      UPDATE ai_agents a
      SET character_id = c.merged_into_id
      FROM characters c
      WHERE a.role_id = c.id
        AND a.project_id = c.work_id
        AND c.status = 'merged'
        AND c.merged_into_id IS NOT NULL
        AND a.character_id IS NULL
    `);

    // 未匹配清单：三条都匹配不上的 role_id NOT NULL 行——不静默丢弃，导出到迁移日志
    const unmatched = (await queryRunner.query(`
      SELECT id, author_id, project_id, role_id
      FROM ai_agents
      WHERE role_id IS NOT NULL AND character_id IS NULL
      ORDER BY id
    `)) as UnmatchedAgentIdentityRow[];
    if (unmatched.length > 0) {
      queryRunner.connection.logger.log(
        'warn',
        `[RA-0 T02] character_id 回填未匹配 ${unmatched.length} 行（未匹配清单，需人工确认）：` +
          unmatched.map((row) => `(agent=${row.id}, project=${row.project_id}, role=${row.role_id})`).join(', '),
        queryRunner
      );
    }

    if (ownsTransaction) {
      await queryRunner.commitTransaction();
    }
    return unmatched;
  } catch (error) {
    if (ownsTransaction) {
      await queryRunner.rollbackTransaction();
    }
    throw error;
  }
}

export class Ra0CharacterIdentityMigration1762200000000 implements MigrationInterface {
  name = 'Ra0CharacterIdentityMigration1762200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // ── A. characters：双层档案列 + 约束 + 索引 ──
    await queryRunner.query(`ALTER TABLE characters ADD COLUMN source_character_id uuid`);
    await queryRunner.query(`ALTER TABLE characters ADD COLUMN profile_mode varchar(16) NOT NULL DEFAULT 'detached'`);
    await queryRunner.query(`ALTER TABLE characters ADD COLUMN profile_overrides jsonb NOT NULL DEFAULT '{}'`);
    await queryRunner.query(`ALTER TABLE characters ADD COLUMN profile_linked_at timestamptz`);
    await queryRunner.query(`
      ALTER TABLE characters ADD CONSTRAINT fk_characters_source_character
        FOREIGN KEY (source_character_id) REFERENCES knowledge_entries(id) ON DELETE SET NULL
    `);
    await queryRunner.query(`
      ALTER TABLE characters ADD CONSTRAINT ck_characters_profile_mode
        CHECK ((profile_mode = 'detached' AND source_character_id IS NULL) OR profile_mode = 'linked')
    `);
    await queryRunner.query(`
      ALTER TABLE characters ADD CONSTRAINT ck_characters_profile_overrides_object
        CHECK (jsonb_typeof(profile_overrides) = 'object')
    `);
    await queryRunner.query(`CREATE INDEX idx_characters_source_character ON characters(source_character_id)`);
    await queryRunner.query(`CREATE INDEX idx_characters_work_source ON characters(work_id, source_character_id)`);

    // ── B. ai_agents：新版角色身份列 + 回填（同一事务；runMigrations 默认 migrationsTransactionMode='all'，
    //    直接调 .up() 时由 backfillAgentCharacterId 自管事务）──
    await queryRunner.query(`ALTER TABLE ai_agents ADD COLUMN character_id uuid`);
    await queryRunner.query(`
      ALTER TABLE ai_agents ADD CONSTRAINT fk_ai_agents_character
        FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL
    `);
    await backfillAgentCharacterId(queryRunner);

    // ── C. role_profile_writebacks：F11 写回模式（可空，历史行不回填）──
    await queryRunner.query(`ALTER TABLE role_profile_writebacks ADD COLUMN applied_mode varchar(16)`);
    await queryRunner.query(`
      ALTER TABLE role_profile_writebacks ADD CONSTRAINT ck_role_profile_writebacks_applied_mode
        CHECK (applied_mode IS NULL OR applied_mode IN ('detached','overrides'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 逆序对称回滚；IF EXISTS 保证同一库 down→up→down 循环可重复执行
    // C
    await queryRunner.query(`ALTER TABLE role_profile_writebacks DROP CONSTRAINT IF EXISTS ck_role_profile_writebacks_applied_mode`);
    await queryRunner.query(`ALTER TABLE role_profile_writebacks DROP COLUMN IF EXISTS applied_mode`);
    // B（先删外键再删列）
    await queryRunner.query(`ALTER TABLE ai_agents DROP CONSTRAINT IF EXISTS fk_ai_agents_character`);
    await queryRunner.query(`ALTER TABLE ai_agents DROP COLUMN IF EXISTS character_id`);
    // A（索引 → CHECK → 外键 → 列；外键与 CHECK 引用列，必须先于列删除）
    await queryRunner.query(`DROP INDEX IF EXISTS idx_characters_work_source`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_characters_source_character`);
    await queryRunner.query(`ALTER TABLE characters DROP CONSTRAINT IF EXISTS ck_characters_profile_overrides_object`);
    await queryRunner.query(`ALTER TABLE characters DROP CONSTRAINT IF EXISTS ck_characters_profile_mode`);
    await queryRunner.query(`ALTER TABLE characters DROP CONSTRAINT IF EXISTS fk_characters_source_character`);
    await queryRunner.query(`ALTER TABLE characters DROP COLUMN IF EXISTS profile_linked_at`);
    await queryRunner.query(`ALTER TABLE characters DROP COLUMN IF EXISTS profile_overrides`);
    await queryRunner.query(`ALTER TABLE characters DROP COLUMN IF EXISTS profile_mode`);
    await queryRunner.query(`ALTER TABLE characters DROP COLUMN IF EXISTS source_character_id`);
  }
}
