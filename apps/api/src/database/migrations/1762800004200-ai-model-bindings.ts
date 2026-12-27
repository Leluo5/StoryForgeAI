import type { MigrationInterface, QueryRunner } from 'typeorm';

// 模型配置中心 P1 · ai_model_bindings（模型绑定）
// 作者级配置层级：global / work / function（实例或内置功能键）/ knowledge_agent。
// 唯一性用部分唯一索引（partial unique index）表达：
//   - global 与 knowledge_agent：作者唯一（各一行）
//   - work：作品唯一（各一行）
//   - function 实例：author + function_key + target_id 唯一
//   - function 内置：work + function_key 唯一
// model_catalog_id 可空（ON DELETE SET NULL），空表示引用失效按未设置处理。
export class AiModelBindings1762800004200 implements MigrationInterface {
  name = 'AiModelBindings1762800004200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ai_model_bindings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        author_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
        scope varchar(24) NOT NULL,
        work_id uuid NULL REFERENCES works(id) ON DELETE CASCADE,
        function_key varchar(80) NULL,
        target_id uuid NULL,
        model_catalog_id uuid NULL REFERENCES ai_models(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_ai_model_bindings_scope
          CHECK (scope IN ('global', 'work', 'function', 'knowledge_agent'))
      )
    `);

    // 全局级：作者唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_bindings_global_author
        ON ai_model_bindings(author_id) WHERE scope = 'global'
    `);
    // 作品级：作品唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_bindings_work
        ON ai_model_bindings(work_id) WHERE scope = 'work'
    `);
    // 知识库库务：作者唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_bindings_knowledge_author
        ON ai_model_bindings(author_id) WHERE scope = 'knowledge_agent'
    `);
    // 功能级实例：author + function_key + target_id 唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_bindings_function_instance
        ON ai_model_bindings(author_id, function_key, target_id)
        WHERE scope = 'function' AND target_id IS NOT NULL
    `);
    // 功能级内置：work + function_key 唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_model_bindings_function_builtin
        ON ai_model_bindings(work_id, function_key)
        WHERE scope = 'function' AND target_id IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_model_bindings_function_builtin');
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_model_bindings_function_instance');
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_model_bindings_knowledge_author');
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_model_bindings_work');
    await queryRunner.query('DROP INDEX IF EXISTS uq_ai_model_bindings_global_author');
    await queryRunner.query('DROP TABLE IF EXISTS ai_model_bindings');
  }
}
