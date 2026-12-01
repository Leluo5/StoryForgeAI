import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-1 T02：人设压缩卡表
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §3.2
// 只增不改：同一 work + character + variant + card_version 唯一；旧版本由 T08 归档
export class CharacterProfileCards1762000000000 implements MigrationInterface {
  name = 'CharacterProfileCards1762000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE character_profile_cards (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        variant varchar(16) NOT NULL CHECK (variant IN ('normal', 'focus')),
        card_version varchar(32) NOT NULL,
        content text NOT NULL,
        meta jsonb NOT NULL DEFAULT '{}'::jsonb,
        generated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_character_profile_cards_version
          UNIQUE (work_id, character_id, variant, card_version)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_profile_cards_lookup
        ON character_profile_cards (work_id, character_id, variant, generated_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_profile_cards_work
        ON character_profile_cards (work_id, generated_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS character_profile_cards CASCADE');
  }
}