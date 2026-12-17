import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

// W20 T03：推荐负反馈表（右侧面板强化设计 §三）
// 用途：记录作者对推荐条目的三档负反馈（not_interested / irrelevant / already_known），
// 供打分器读取最近 90 天反馈做降权、按 entry_type 判定连续 3 次后的 7 天冷却。
// 只降权不屏蔽、不删条目；反馈可撤销（删最新一条），CHECK 与索引在迁移 DDL 中表达。
@Entity('recommendation_feedback')
@Index('idx_recommendation_feedback_work_type_created', ['work_id', 'entry_type', 'created_at'])
@Index('idx_recommendation_feedback_author_work_entry', ['author_id', 'work_id', 'entry_id'])
@Index('idx_recommendation_feedback_work_created', ['work_id', 'created_at'])
export class RecommendationFeedbackEntity {
  // 迁移 DDL 主键无 DEFAULT，写入前显式生成 uuid
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  author_id!: string;

  @Column({ type: 'uuid' })
  work_id!: string;

  @Column({ type: 'uuid' })
  entry_id!: string;

  // 反馈时的条目类型快照（冷却按类型判定，条目改类型不影响历史反馈语义）
  @Column({ type: 'varchar', length: 32 })
  entry_type!: string;

  // not_interested / irrelevant / already_known（CHECK 在迁移 DDL 中）
  @Column({ type: 'varchar', length: 24 })
  reason!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
