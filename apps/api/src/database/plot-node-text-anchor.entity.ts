import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// M3c-4 剧情节点-正文段落锚点：按 (节点, 章节, paragraph_pid) 定位，不存段落全文
// 与 character_text_anchors 语义、生命周期、唯一键均不同，因此不合表
@Entity('plot_node_text_anchors')
export class PlotNodeTextAnchorEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) tree_id!: string;
  @Column({ type: 'uuid' }) node_id!: string;
  @Column({ type: 'uuid' }) chapter_id!: string;
  // ADR-0003 块级 pid：章内唯一，只改格式不改文字不会失效
  @Column({ type: 'varchar', length: 36 }) paragraph_pid!: string;
  @Column({ type: 'varchar', length: 120, default: '' }) excerpt!: string;
  // active / invalid
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: 'active' | 'invalid';
  @Column({ type: 'varchar', length: 40, nullable: true }) invalid_reason!: string | null;
  // W17 T08：锚点来源 manual（手工关联）/ draft（节点起草接受后回写）
  @Column({ type: 'varchar', length: 16, default: 'manual' }) source!: 'manual' | 'draft';
  // W25b §2.11 生命周期元信息：旧行为不写，保持为空
  @Column({ type: 'timestamptz', nullable: true }) invalidated_at!: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) last_verified_at!: Date | null;
  @Column({ type: 'int', nullable: true }) verified_chapter_version!: number | null;
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}