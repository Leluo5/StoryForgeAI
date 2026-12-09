import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-1 T08：人设压缩卡归档冷表
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §3.2、§5
// 与热表同构 + archived_at（归档时间，可审计）；热表保留最近 5 版，更早版本搬入此表
export class CharacterProfileCardsArchive1762400000000 implements MigrationInterface {
  name = 'CharacterProfileCardsArchive1762400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE character_profile_cards_archive (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        variant varchar(16) NOT NULL CHECK (variant IN ('normal', 'focus')),
        card_version varchar(32) NOT NULL,
        content text NOT NULL,
        meta jsonb NOT NULL DEFAULT '{}'::jsonb,
        generated_at timestamptz NOT NULL DEFAULT now(),
        archived_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_character_profile_cards_archive_version
          UNIQUE (work_id, character_id, variant, card_version)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_profile_cards_archive_lookup
        ON character_profile_cards_archive (work_id, character_id, variant, generated_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_profile_cards_archive_work
        ON character_profile_cards_archive (work_id, generated_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS character_profile_cards_archive CASCADE');
  }
}
