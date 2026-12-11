import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-3 T01：作品角色绑定表
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §2.2
// 全局档案是作者级权威，本表只存作品实例的显式覆盖（白名单，≤16 KB）。
// source_character_id 可空（纯作品角色）；binding_mode 默认 merged；空值不覆盖。
export class WorkCharacterBinding1762600000000 implements MigrationInterface {
  name = 'WorkCharacterBinding1762600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE work_character_bindings (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        source_character_id uuid REFERENCES knowledge_entries(id) ON DELETE SET NULL,
        binding_mode varchar(8) NOT NULL DEFAULT 'merged'
          CHECK (binding_mode IN ('global', 'instance', 'merged')),
        overrides jsonb NOT NULL DEFAULT '{}'
          CHECK (jsonb_typeof(overrides) = 'object' AND octet_length(overrides::text) <= 16384),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_work_character_bindings_work_character UNIQUE (work_id, character_id),
        CONSTRAINT ck_work_character_bindings_overrides_keys
          CHECK (NOT (overrides ?| array['arc', 'key_quotes', 'global', 'instance']))
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS work_character_bindings CASCADE');
  }
}
