import type { MigrationInterface, QueryRunner } from 'typeorm';
import { KNOWLEDGE_JOB_KINDS, sqlStringList } from '../knowledge-enums';

// W18 T01：knowledge_jobs.kind 扩枚举，加入 merge_scan（列不变，仅放宽 CHECK）。
// 单独一条迁移而不是改历史迁移：已应用环境无法回放历史 DDL。
const LEGACY_JOB_KINDS = KNOWLEDGE_JOB_KINDS.filter((kind) => kind !== 'merge_scan');

export class KnowledgeMergeJobKind1762800001100 implements MigrationInterface {
  name = 'KnowledgeMergeJobKind1762800001100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(KNOWLEDGE_JOB_KINDS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 先清掉 merge_scan 作业（事件表 ON DELETE CASCADE），否则无法恢复旧 CHECK
    await queryRunner.query(`DELETE FROM knowledge_jobs WHERE kind = 'merge_scan'`);
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(LEGACY_JOB_KINDS)}))
    `);
  }
}
