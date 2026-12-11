import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-4 T01：关系时序扩列
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §3.2
// 在既有 character_relations 上扩列，不新建平行表。
// 唯一键 uq_character_relations_pair_type 必须**先删**，再建排他约束
// EXCLUDE USING gist (work_id, pair_key, type_id, valid_range WITH &&)，
// 保证同一对角色同一关系类型的有效区间不重叠。down 对称还原。
export class CharacterRelationTemporal1762600000100 implements MigrationInterface {
  name = 'CharacterRelationTemporal1762600000100';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 先删旧唯一键（否则排他约束与其冲突）
    await queryRunner.query('ALTER TABLE character_relations DROP CONSTRAINT IF EXISTS uq_character_relations_pair_type');
    // 时序区间列：valid_range 由 position 生成，供排他约束使用
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN valid_from_chapter_id uuid REFERENCES chapters(id) ON DELETE SET NULL');
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN valid_to_chapter_id uuid REFERENCES chapters(id) ON DELETE SET NULL');
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN valid_from_position integer CHECK (valid_from_position IS NULL OR valid_from_position >= 1)');
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN valid_to_position integer CHECK (valid_to_position IS NULL OR valid_to_position >= 1)');
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN valid_range int4range');
    await queryRunner.query('ALTER TABLE character_relations ADD COLUMN change_reason text CHECK (change_reason IS NULL OR char_length(change_reason) <= 100)');
    // 排他约束需要 btree_gist 扩展（对 int4range 的 && 操作）
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
    await queryRunner.query(`
      ALTER TABLE character_relations
        ADD CONSTRAINT ex_character_relations_no_overlap
        EXCLUDE USING gist (work_id WITH =, pair_key WITH =, type_id WITH =, valid_range WITH &&)
    `);
    // GiST 排他约束在 valid_range 为 NULL（全时段生效）时不触发冲突（NULL && 判定未知），
    // 故补部分唯一索引保留「同一对 + 同一关系类型 + 全时段生效」只能一条的既有语义。
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_character_relations_pair_type_active
        ON character_relations (work_id, pair_key, type_id) WHERE valid_range IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 先删部分唯一索引（依赖 valid_range 列，显式删除保证 down 顺序健壮）
    await queryRunner.query('DROP INDEX IF EXISTS uq_character_relations_pair_type_active');
    await queryRunner.query('ALTER TABLE character_relations DROP CONSTRAINT IF EXISTS ex_character_relations_no_overlap');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS change_reason');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS valid_range');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS valid_to_position');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS valid_from_position');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS valid_to_chapter_id');
    await queryRunner.query('ALTER TABLE character_relations DROP COLUMN IF EXISTS valid_from_chapter_id');
    // 还原唯一键（与 1760500000000-character-base.ts 定义一致）
    await queryRunner.query(`
      ALTER TABLE character_relations
        ADD CONSTRAINT uq_character_relations_pair_type UNIQUE (work_id, pair_key, type_id)
    `);
  }
}
