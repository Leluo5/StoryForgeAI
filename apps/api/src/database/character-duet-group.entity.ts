import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// RA-5 T01：同场任务组（2 人对峙）
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §4.2
// character_ids 固定 2 个（第三人 400）；graph_version 对齐运行时 graphVersion。
// 每角色一条 ai_tasks，用 input_summary.duetGroupId / characterId / graphVersion 关联。
@Entity('duet_groups')
@Index('idx_duet_groups_work_chapter', ['work_id', 'chapter_id'])
export class CharacterDuetGroupEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) chapter_id!: string;
  // 首版固定 2 个，DB CHECK 长度 = 2 兜底
  @Column({ type: 'uuid', array: true }) character_ids!: string[];
  // running / partial / merged / failed
  @Column({ type: 'varchar', length: 16, default: 'running' }) status!: string;
  // 创建时的图谱快照版本
  @Column({ type: 'varchar', length: 64 }) graph_version!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
