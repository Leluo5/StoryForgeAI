import type { MigrationInterface, QueryRunner } from 'typeorm';
import { KNOWLEDGE_ENTRY_TYPES, knowledgeTypeSourceSchema } from '@storyforge/contracts';
import { sqlStringList } from '../knowledge-enums';

// R03 · 知识库条目类型扩容：entry_type 5 值 → 11 值（varchar(16) → varchar(32)）
// 设计见 docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §2.1、§2.2 与 06-设计更新 §2.1、§5.4
// 背景：1760600000000 中 entry_type CHECK 是匿名内联约束，PG 自动命名为
//       knowledge_entries_entry_type_check。用 DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT
//       重建（参照 1761100000000-coze-import-origin 的做法），避免硬编码命名漂移。
// 要点：
//   - 11 值清单从 @storyforge/contracts 的 KNOWLEDGE_ENTRY_TYPES 导入，作为单一来源
//   - type_source 三值（auto/manual/user_override）从 contracts 的 knowledgeTypeSourceSchema.options 导入
//   - down 逆序回滚：删除两新增列、恢复 5 值 CHECK、entry_type 回到 varchar(16)
//   - 既有 1760600000000 / 1760600001000 迁移不重写
export class KnowledgeEntryTypeExpand1761700000000 implements MigrationInterface {
  name = 'KnowledgeEntryTypeExpand1761700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // ① entry_type 扩容：varchar(16) → varchar(32)（NOT NULL 保持，ALTER TYPE 不丢 NOT NULL）
    await queryRunner.query(
      `ALTER TABLE knowledge_entries ALTER COLUMN entry_type TYPE varchar(32)`
    );
    // ② 重建 CHECK：5 值 → 11 值
    await queryRunner.query(`
      DO $$
      BEGIN
        ALTER TABLE knowledge_entries DROP CONSTRAINT IF EXISTS knowledge_entries_entry_type_check;
        ALTER TABLE knowledge_entries ADD CONSTRAINT knowledge_entries_entry_type_check
          CHECK (entry_type IN (${sqlStringList(KNOWLEDGE_ENTRY_TYPES)}));
      END $$;
    `);
    // ③ 新增 type_source：三值 CHECK，存量行默认 'manual'
    await queryRunner.query(`
      ALTER TABLE knowledge_entries
        ADD COLUMN type_source varchar(16) NOT NULL DEFAULT 'manual'
          CHECK (type_source IN (${sqlStringList(knowledgeTypeSourceSchema.options)}))
    `);
    // ④ 新增 type_confidence：0-1 可空（numeric(3,2)）
    await queryRunner.query(
      `ALTER TABLE knowledge_entries ADD COLUMN type_confidence numeric(3,2)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 旧 5 值 = contracts 清单前 5 项（article/paper/novel/inspiration/setting，顺序固定）
    const legacyEntryTypes = KNOWLEDGE_ENTRY_TYPES.slice(0, 5);
    // ① 删除两新增列
    await queryRunner.query(`ALTER TABLE knowledge_entries DROP COLUMN IF EXISTS type_confidence`);
    await queryRunner.query(`ALTER TABLE knowledge_entries DROP COLUMN IF EXISTS type_source`);
    // ② 恢复 CHECK：11 值 → 5 值
    await queryRunner.query(`
      DO $$
      BEGIN
        ALTER TABLE knowledge_entries DROP CONSTRAINT IF EXISTS knowledge_entries_entry_type_check;
        ALTER TABLE knowledge_entries ADD CONSTRAINT knowledge_entries_entry_type_check
          CHECK (entry_type IN (${sqlStringList(legacyEntryTypes)}));
      END $$;
    `);
    // ③ 还原 entry_type：varchar(32) → varchar(16)
    await queryRunner.query(
      `ALTER TABLE knowledge_entries ALTER COLUMN entry_type TYPE varchar(16)`
    );
  }
}
