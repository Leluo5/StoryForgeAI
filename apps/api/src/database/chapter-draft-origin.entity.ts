import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25b F5 §2.12 草稿来源：每段仅一条当前来源（superseded_at 为空），历史链保留
@Entity('chapter_draft_origins')
export class ChapterDraftOriginEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) chapter_id!: string;
  @Column({ type: 'varchar', length: 36 }) paragraph_pid!: string;
  @Column({ type: 'varchar', length: 16 }) source_type!: 'manual' | 'ai_task' | 'revision_set' | 'import' | 'rewrite';
  @Column({ type: 'uuid', nullable: true }) source_id!: string | null;
  @Column({ type: 'int', default: 0 }) from_version!: number;
  @Column({ type: 'int', default: 0 }) to_version!: number;
  @Column({ type: 'varchar', length: 200, default: '' }) summary!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @Column({ type: 'timestamptz', nullable: true }) superseded_at!: Date | null;
}
