import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

// M-Rec-1 T01：推荐行为事件表（技术方案 §三/§五；任务规划 T01）
// 用途：记录 impress/cite/add_gen/open/dismiss，供打分读取近 24h 正反馈与 7 天 dismiss 屏蔽。
// 只增不改（append-only）：事件可丢、可批量；不建 entry 外键，条目软删后仍保留统计。
@Entity('recommendation_events')
@Index('idx_recommendation_events_author_entry', ['author_id', 'entry_id', 'event_type', 'created_at'])
@Index('idx_recommendation_events_work_created', ['work_id', 'created_at'])
export class RecommendationEventEntity {
  // 迁移 DDL 主键无 DEFAULT，写入前显式生成 uuid
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  author_id!: string;

  @Column({ type: 'uuid' })
  work_id!: string;

  @Column({ type: 'uuid' })
  entry_id!: string;

  // impress / cite / add_gen / open / dismiss（CHECK 在迁移 DDL 中）
  @Column({ type: 'varchar', length: 16 })
  event_type!: string;

  @Column({ type: 'uuid', nullable: true })
  chapter_id!: string | null;

  // 前端 reqId，用于排查竞态（可空）
  @Column({ type: 'varchar', length: 64, nullable: true })
  request_id!: string | null;

  // 曝光位次（impress 用，0 基）
  @Column({ type: 'integer', nullable: true })
  position!: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;
}
