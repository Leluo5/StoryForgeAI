import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// RA-1 T08：人设压缩卡归档冷表
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §3.2、§5
// 与热表同构 + archived_at（归档时间，可审计）；旧版本由保留策略从热表搬入，只增不改
@Entity('character_profile_cards_archive')
@Index('uq_character_profile_cards_archive_version', [
  'work_id',
  'character_id',
  'variant',
  'card_version'
], { unique: true })
@Index('idx_character_profile_cards_archive_lookup', [
  'work_id',
  'character_id',
  'variant',
  'generated_at'
])
@Index('idx_character_profile_cards_archive_work', ['work_id', 'generated_at'])
export class CharacterProfileCardArchiveEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  // normal / focus
  @Column({ type: 'varchar', length: 16 }) variant!: string;
  @Column({ type: 'varchar', length: 32 }) card_version!: string;
  @Column({ type: 'text' }) content!: string;
  @Column({ type: 'jsonb', default: () => "'{}'" }) meta!: Record<string, unknown>;
  @CreateDateColumn({ type: 'timestamptz' }) generated_at!: Date;
  // 归档时间（搬入冷表的时刻），用于审计
  @CreateDateColumn({ type: 'timestamptz' }) archived_at!: Date;
}
