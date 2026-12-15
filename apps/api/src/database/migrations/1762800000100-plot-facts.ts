import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T05：读者信息差地图 —— 事实登记册 + 知情事件
// 设计见 docs/01-产品与设计/读者信息差地图设计.md §4.1/§4.2（权威口径 v1.0，评审通过）
// 表结构以设计稿 §4.1/§4.2 为准，落地时同步契约（packages/contracts/src/plot-fact.ts）。
//
// 【序号偏差说明】
//   设计稿 §4.2 原定 1762100001000，但该时间戳已被 KnowledgeTagSuggestionMigration
//   （apps/api/src/database/migrations/1762100001000-knowledge-tag-suggestion.ts）占用，
//   TypeORM 迁移以时间戳排序并要求唯一，故本迁移改用 1762800000100
//   （接在最新 1762800000000-chapter-hooks 之后，满足设计稿「接在章末钩子迁移之后」），
//   文件名 1762800000100-plot-facts.ts、类名 PlotFacts1762800000100。
//
// 【迁移步骤】
//   1. 建 plot_facts（§4.1 DDL：全部 FK + CHECK，含 active/archived 状态）
//   2. 建 plot_fact_events（§4.2 DDL：全部 FK + CHECK，含 reader/character 互斥约束）
//   3. 建 3 个查询索引（fact 联合 / work / character）
// 【down】先 drop 3 个索引，再 drop plot_fact_events 再 drop plot_facts；
//   不影响章节、角色与正文（设计 §九）。
export class PlotFacts1762800000100 implements MigrationInterface {
  name = 'PlotFacts1762800000100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE plot_facts (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        title varchar(100) NOT NULL,
        summary varchar(500) NOT NULL DEFAULT '',
        planned_reveal_chapter_id uuid,
        status varchar(16) NOT NULL DEFAULT 'active',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_fact_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_fact_reveal FOREIGN KEY (planned_reveal_chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT ck_plot_fact_status CHECK (
          status IN ('active','archived')
        )
      )
    `);
    await queryRunner.query(`
      CREATE TABLE plot_fact_events (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        fact_id uuid NOT NULL,
        chapter_id uuid NOT NULL,
        character_id uuid,
        event_type varchar(24) NOT NULL,
        note varchar(200) NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_fact_event_fact FOREIGN KEY (fact_id)
          REFERENCES plot_facts(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_fact_event_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_fact_event_character FOREIGN KEY (character_id)
          REFERENCES characters(id) ON DELETE RESTRICT,
        CONSTRAINT ck_plot_fact_event_type CHECK (
          event_type IN (
            'reader_learn','character_learn','character_forget',
            'character_false_belief','character_use'
          )
        ),
        CONSTRAINT ck_plot_fact_event_reader CHECK (
          (event_type = 'reader_learn' AND character_id IS NULL)
          OR (event_type <> 'reader_learn' AND character_id IS NOT NULL)
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX idx_plot_fact_events_fact
         ON plot_fact_events (fact_id, chapter_id, created_at)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_plot_fact_events_work
         ON plot_fact_events (work_id, created_at)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_plot_fact_events_character
         ON plot_fact_events (character_id, chapter_id)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_fact_events_character');
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_fact_events_work');
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_fact_events_fact');
    await queryRunner.query('DROP TABLE IF EXISTS plot_fact_events CASCADE');
    await queryRunner.query('DROP TABLE IF EXISTS plot_facts CASCADE');
  }
}
