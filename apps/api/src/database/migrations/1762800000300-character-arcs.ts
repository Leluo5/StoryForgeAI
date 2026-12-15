import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T14：角色弧光 —— 主弧光 + 阶段 + 成长事件阶段绑定
// 设计见 docs/01-产品与设计/角色弧光绑定设计.md §4.1/§4.2/§4.3（权威口径 v1.1，评审通过）。
//
// 【序号偏差说明】
//   设计稿 §4.3 原定 1762100003000，但为接在因果链迁移 1762800000200 之后并避免与
//   KnowledgeTagV2（1762100000000）等既有迁移撞号，改用 1762800000300，
//   文件名 1762800000300-character-arcs.ts、类名 CharacterArcs1762800000300。
//
// 【迁移步骤】
//   1. character_arcs：work / character 外键（均 CASCADE）、status CHECK、
//      每角色最多一条 active 弧光的部分唯一索引
//   2. character_arc_stages：arc 外键 CASCADE、position CHECK 1–7、
//      (arc_id, position) 可延迟唯一约束（PUT 重排阶段时提交时统一校验）
//   3. character_growth_events 增加 arc_stage_id（外键 SET NULL）与部分索引
// 【down】先删列与索引，再 drop stages、arcs；成长事件本身不受影响（设计 §九）。
export class CharacterArcs1762800000300 implements MigrationInterface {
  name = 'CharacterArcs1762800000300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE character_arcs (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        character_id uuid NOT NULL,
        name varchar(80) NOT NULL,
        description varchar(500) NOT NULL DEFAULT '',
        status varchar(16) NOT NULL DEFAULT 'active',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_character_arc_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_character_arc_character FOREIGN KEY (character_id)
          REFERENCES characters(id) ON DELETE CASCADE,
        CONSTRAINT ck_character_arc_status CHECK (status IN ('active','archived'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_character_arc_active
        ON character_arcs (character_id)
        WHERE status = 'active'
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_arcs_work
        ON character_arcs (work_id, character_id, status)
    `);
    await queryRunner.query(`
      CREATE TABLE character_arc_stages (
        id uuid PRIMARY KEY,
        arc_id uuid NOT NULL,
        name varchar(40) NOT NULL,
        position integer NOT NULL,
        description varchar(200) NOT NULL DEFAULT '',
        CONSTRAINT fk_character_arc_stage_arc FOREIGN KEY (arc_id)
          REFERENCES character_arcs(id) ON DELETE CASCADE,
        CONSTRAINT ck_character_arc_stage_position CHECK (position BETWEEN 1 AND 7),
        CONSTRAINT uq_character_arc_stage_position UNIQUE (arc_id, position)
          DEFERRABLE INITIALLY DEFERRED
      )
    `);
    await queryRunner.query('ALTER TABLE character_growth_events ADD COLUMN arc_stage_id uuid');
    await queryRunner.query(`
      ALTER TABLE character_growth_events
        ADD CONSTRAINT fk_growth_event_arc_stage FOREIGN KEY (arc_stage_id)
          REFERENCES character_arc_stages(id) ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE INDEX idx_growth_events_arc_stage
        ON character_growth_events (arc_stage_id)
        WHERE arc_stage_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_growth_events_arc_stage');
    await queryRunner.query('ALTER TABLE character_growth_events DROP CONSTRAINT IF EXISTS fk_growth_event_arc_stage');
    await queryRunner.query('ALTER TABLE character_growth_events DROP COLUMN IF EXISTS arc_stage_id');
    await queryRunner.query('DROP TABLE IF EXISTS character_arc_stages CASCADE');
    await queryRunner.query('DROP INDEX IF EXISTS idx_character_arcs_work');
    await queryRunner.query('DROP INDEX IF EXISTS uq_character_arc_active');
    await queryRunner.query('DROP TABLE IF EXISTS character_arcs CASCADE');
  }
}
