import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-4 推衍会话角色接入：character_refs（角色版图引用）+ character_sources（来源标注）
// 设计见 docs/04-功能交付档案/M3c-4-剧情增强/02-技术方案.md §2.2
// 数组元素不建外键（PG 不支持数组外键），属于本作品且非 merged 由服务层校验
export class DerivationCharacterRefs1761800001000 implements MigrationInterface {
  name = 'DerivationCharacterRefs1761800001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE derivation_sessions ADD COLUMN IF NOT EXISTS character_refs uuid[] NOT NULL DEFAULT '{}'`
    );
    await queryRunner.query(
      `ALTER TABLE derivation_sessions ADD COLUMN IF NOT EXISTS character_sources jsonb NOT NULL DEFAULT '[]'`
    );

    // 存量会话只有 characters 文本，回填 source='text' 的来源项，让模型上下文注入口径与新建会话一致
    await queryRunner.query(`
      WITH names AS (
        SELECT DISTINCT s.id AS session_id,
                         jsonb_build_object('name', e.name, 'source', 'text') AS item
        FROM derivation_sessions s
        CROSS JOIN LATERAL jsonb_array_elements_text(s.characters) AS e(name)
        WHERE e.name IS NOT NULL AND e.name <> ''
      )
      UPDATE derivation_sessions s
        SET character_sources = COALESCE((
          SELECT jsonb_agg(n.item) FROM names n WHERE n.session_id = s.id
        ), '[]'::jsonb)
      WHERE s.character_sources = '[]'::jsonb
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE derivation_sessions DROP COLUMN IF EXISTS character_sources');
    await queryRunner.query('ALTER TABLE derivation_sessions DROP COLUMN IF EXISTS character_refs');
  }
}