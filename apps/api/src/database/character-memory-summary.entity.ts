import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

// RA-2 角色记忆载体：阶段摘要（按需重建，非实时写）
// 设计见 docs/02-技术与架构/角色记忆载体技术方案.md §2.2
// 联合主键 (work_id, character_id)；重建失败保留旧摘要并记录。
@Entity('character_memory_summaries')
@Index('idx_character_memory_summaries_lookup', ['work_id', 'character_id'])
export class CharacterMemorySummaryEntity {
  @PrimaryColumn({ type: 'uuid' }) work_id!: string;
  @PrimaryColumn({ type: 'uuid' }) character_id!: string;
  @Column({ type: 'text' }) summary!: string;
  @Column({ type: 'int' }) covered_count!: number;
  @Column({ type: 'int' }) version!: number;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
