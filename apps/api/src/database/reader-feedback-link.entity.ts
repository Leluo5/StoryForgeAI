import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// M3c-6 T21 读者反馈关联（读者反馈闭环设计 §4.1）
// 唯一索引 uq_reader_link_identity 与 CHECK 约束在迁移 DDL 中表达（synchronize: false）。
@Entity('reader_feedback_links')
export class ReaderFeedbackLinkEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) entry_id!: string;
  @Column({ type: 'uuid' }) start_chapter_id!: string;
  @Column({ type: 'uuid', nullable: true }) end_chapter_id!: string | null;
  // 结束章被删除后置 true，汇总跳过，等待作者重新确认区间（RF-09 / RF-13）
  @Column({ type: 'boolean', default: false }) truncated!: boolean;
  @Column({ type: 'varchar', length: 16 }) signal_kind!: string;
  @Column({ type: 'numeric', precision: 5, scale: 2, nullable: true }) metric_value!: string | null;
  @Column({ type: 'integer', nullable: true }) sample_size!: number | null;
  @Column({ type: 'varchar', length: 500, default: '' }) note!: string;
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
