import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn
} from 'typeorm';

// RA-2 角色记忆载体：append-only 记忆事件
// 设计见 docs/02-技术与架构/角色记忆载体技术方案.md §2.1
// 只增不改：修订用新事件 + 软删除旧事件；deleted_at 标记删除，不物理删。
@Entity('character_memory_events')
@Index('idx_character_memory_recent', ['work_id', 'character_id', 'created_at'])
@Index('idx_character_memory_chapter', ['work_id', 'character_id', 'chapter_id'])
export class CharacterMemoryEventEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  @Column({ type: 'uuid', nullable: true }) chapter_id!: string | null;
  // experience / told / decision / relationship
  @Column({ type: 'varchar', length: 16 }) event_type!: string;
  @Column({ type: 'text' }) summary!: string;
  // author_confirmed / import
  @Column({ type: 'varchar', length: 24 }) source!: string;
  @Column({ type: 'text', nullable: true }) source_ref!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) occurred_at!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @Column({ type: 'uuid' }) created_by!: string;
  @Column({ type: 'timestamptz', nullable: true }) deleted_at!: Date | null;
}
