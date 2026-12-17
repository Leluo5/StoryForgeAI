import type { ProseMirrorNode } from '@storyforge/contracts';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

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
  // W21 章节导航：作者工作流阶段（draft / revising / pending_publish / published）
  @Column({ type: 'varchar', length: 16, default: 'draft' }) stage!: string;
  // W21 元信息：章节目标字数；0 表示未设目标（导航不显示进度点）
  @Column({ type: 'integer', default: 0 }) word_target!: number;
  // W21 元信息：最后编辑时间（保存正文时更新）
  @Column({ type: 'timestamptz', nullable: true }) last_edited_at!: Date | null;
  // W21 搜索：正文纯文本（段落换行分隔），保存时维护
  @Column({ type: 'text', default: '' }) search_text!: string;
  // W19 T05：阶段最近变更时间（章节阶段流水线开启时写入）
  @Column({ type: 'timestamptz', nullable: true }) stage_updated_at!: Date | null;
}
