import type { MigrationInterface, QueryRunner } from 'typeorm';

// 批次 3 T3.1（D-3=A）：关系类型停用布尔列。
// 停用只影响「新建关系」与「AI 建图类型清单」，既有关系继续可读、可编辑、可删除；
// 默认 false 保证旧代码忽略该列时行为不变，回滚先回代码再决定是否 down。
export class CharacterRelationTypeDisable1762800003600 implements MigrationInterface {
  name = 'CharacterRelationTypeDisable1762800003600';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE character_relation_types
        ADD COLUMN IF NOT EXISTS is_disabled boolean NOT NULL DEFAULT false
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE character_relation_types
        DROP COLUMN IF EXISTS is_disabled
    `);
  }
}
