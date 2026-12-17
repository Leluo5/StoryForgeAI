import type { MigrationInterface, QueryRunner } from 'typeorm';
import { RECOMMEND_FEEDBACK_REASONS } from '@storyforge/contracts';
import { sqlStringList } from '../knowledge-enums';

// W20 T03 推荐负反馈表（右侧面板强化设计 §三）
// recommendation_feedback：一条反馈 = 作者对某作品某条目的一次负反馈（三档原因）。
// 只降权不屏蔽、不删条目；反馈可撤销（delete 最新一条）；「恢复默认偏好」按作品清空。
// 打分器读取最近 90 天反馈做降权，同一 entry_type 连续 3 次负反馈进入 7 天冷却（服务层判定）。
// 外键全部 CASCADE：条目/作品/作者删除时反馈随之消失，不留孤儿行。
export class RecommendationFeedback1762800002300 implements MigrationInterface {
  name = 'RecommendationFeedback1762800002300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS recommendation_feedback (
        id uuid PRIMARY KEY,
        author_id uuid NOT NULL,
        work_id uuid NOT NULL,
        entry_id uuid NOT NULL,
        entry_type varchar(32) NOT NULL,
        reason varchar(24) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_recommendation_feedback_author FOREIGN KEY (author_id)
          REFERENCES authors(id) ON DELETE CASCADE,
        CONSTRAINT fk_recommendation_feedback_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_recommendation_feedback_entry FOREIGN KEY (entry_id)
          REFERENCES knowledge_entries(id) ON DELETE CASCADE,
        CONSTRAINT ck_recommendation_feedback_reason
          CHECK (reason IN (${sqlStringList(RECOMMEND_FEEDBACK_REASONS)}))
      )
    `);
    // 按类型取连续负反馈条数（冷却判定）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_recommendation_feedback_work_type_created
        ON recommendation_feedback(work_id, entry_type, created_at DESC)
    `);
    // 按条目取最新一条反馈（撤销 / 生效系数）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_recommendation_feedback_author_work_entry
        ON recommendation_feedback(author_id, work_id, entry_id)
    `);
    // 按作品读 90 天窗口（打分降权）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_recommendation_feedback_work_created
        ON recommendation_feedback(work_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_recommendation_feedback_work_created');
    await queryRunner.query('DROP INDEX IF EXISTS idx_recommendation_feedback_author_work_entry');
    await queryRunner.query('DROP INDEX IF EXISTS idx_recommendation_feedback_work_type_created');
    await queryRunner.query('DROP TABLE IF EXISTS recommendation_feedback CASCADE');
  }
}
