import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

// RA-4 T01：章节出场表
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §3.3
// 按章节投影 cast；source 三选一（manual/roleMark/anchor）；联合唯一去重。
// 删除章节时置失效（deleted_at），不静默丢失。
@Entity('chapter_character_appearances')
@Index('idx_chapter_character_appearances_chapter', ['work_id', 'chapter_id'])
@Unique('uq_chapter_character_appearances_chapter_character', ['work_id', 'chapter_id', 'character_id'])
export class ChapterCharacterAppearanceEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) chapter_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  // manual / roleMark / anchor
  @Column({ type: 'varchar', length: 16 }) source!: string;
  // 0-1，手动为 1
  @Column({ type: 'numeric', precision: 5, scale: 4, default: 1 }) confidence!: string;
  @Column({ type: 'timestamptz', nullable: true }) deleted_at!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
