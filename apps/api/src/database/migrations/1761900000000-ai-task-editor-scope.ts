import type { MigrationInterface, QueryRunner } from 'typeorm';

// M-Ed-1/2 选区 AI 数据层：ai_tasks.scope 增 editor + ai_task_events 增 candidate_id
// 设计见 docs/04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/契约与迁移清单.md §3.2–§3.5
// 约束名不写死：DO 块动态查 pg_constraint 后 drop 再 add，避免与既有命名漂移
export class AiTaskEditorScope1761900000000 implements MigrationInterface {
  name = 'AiTaskEditorScope1761900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // ① scope 放宽到七值：必须保留既有全值（含 role_profile/workflow_run/character_map），否则写坏存量行
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = 'ai_tasks'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%scope%'
        LOOP
          EXECUTE format('ALTER TABLE ai_tasks DROP CONSTRAINT %I', r.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_scope_check
        CHECK (scope IN ('chapter','plot','character','role_profile','workflow_run','character_map','editor'))
    `);
    // ② editor 任务必须有章节落点：其余 scope 的 chapter_id 可空规则不变
    await queryRunner.query(`
      ALTER TABLE ai_tasks ADD CONSTRAINT chk_ai_tasks_editor_chapter
        CHECK (scope <> 'editor' OR chapter_id IS NOT NULL)
    `);

    // ③ 事件类型增 candidate：不放宽则候选事件直接违反 CHECK
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = 'ai_task_events'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%type%'
        LOOP
          EXECUTE format('ALTER TABLE ai_task_events DROP CONSTRAINT %I', r.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE ai_task_events ADD CONSTRAINT ai_task_events_type_check
        CHECK (type IN ('queued','running','progress','candidate','succeeded','failed','cancelled'))
    `);
    // ④ 候选去重：局部唯一索引，只约束候选事件，不阻塞其他事件类型
    await queryRunner.query('ALTER TABLE ai_task_events ADD COLUMN IF NOT EXISTS candidate_id uuid');
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_task_events_candidate
        ON ai_task_events (candidate_id)
        WHERE candidate_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 守卫：仍有 editor 任务则显式报错，不静默删业务数据
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM ai_tasks WHERE scope = 'editor') THEN
          RAISE EXCEPTION 'ai_tasks 仍存在 scope=editor 的行，先清理再回滚';
        END IF;
      END $$;
    `);
    // 候选事件必须删除：恢复后的 type CHECK 会让残留 candidate 行失败
    await queryRunner.query("DELETE FROM ai_task_events WHERE type = 'candidate'");
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_task_events_candidate');
    await queryRunner.query('ALTER TABLE ai_task_events DROP COLUMN IF EXISTS candidate_id');

    // 恢复六值 type CHECK
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = 'ai_task_events'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%type%'
        LOOP
          EXECUTE format('ALTER TABLE ai_task_events DROP CONSTRAINT %I', r.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE ai_task_events ADD CONSTRAINT ai_task_events_type_check
        CHECK (type IN ('queued','running','progress','succeeded','failed','cancelled'))
    `);

    // 恢复六值 scope CHECK（不含 editor）
    await queryRunner.query('ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS chk_ai_tasks_editor_chapter');
    await queryRunner.query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = 'ai_tasks'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%scope%'
        LOOP
          EXECUTE format('ALTER TABLE ai_tasks DROP CONSTRAINT %I', r.conname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_scope_check
        CHECK (scope IN ('chapter','plot','character','role_profile','workflow_run','character_map'))
    `);
  }
}