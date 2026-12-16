import type { ProseMirrorNode } from '@storyforge/contracts';
import { Column, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity('chapters')
export class ChapterEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) volume_id!: string;
  @Column({ type: 'varchar', length: 200 }) title!: string;
  @Column({ type: 'integer' }) position!: number;
  @Column({ type: 'jsonb' }) document!: ProseMirrorNode;
  @Column({ type: 'integer', default: 0 }) version!: number;
  @Column({ type: 'char', length: 64 }) content_hash!: string;
  // M3c-9 T01：导航状态簇字段（迁移 1762800001500-chapter-navigation）
  /** 章节阶段四态，与发布态分列；聚合接口按列直读 */
  @Column({ type: 'varchar', length: 16, default: 'draft' }) stage!: string;
  /** 章目标字数，0 表示未设目标 */
  @Column({ type: 'integer', default: 0 }) word_target!: number;
  /** 最后编辑时间；导航「最后编辑」直接取列（保存正文时由 TypeORM 刷新） */
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
