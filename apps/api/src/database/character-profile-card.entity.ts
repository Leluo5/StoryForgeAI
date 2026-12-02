import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// RA-1 人设压缩卡：按 work + character + variant + card_version 保存
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §3.2
// 只增不改：重建生成新版本；热表保留最近 N 版，更早版本由 T08 归档
@Entity('character_profile_cards')
@Index('uq_character_profile_cards_version', ['work_id', 'character_id', 'variant', 'card_version'], {
  unique: true
})
@Index('idx_character_profile_cards_lookup', ['work_id', 'character_id', 'variant', 'generated_at'])
@Index('idx_character_profile_cards_work', ['work_id', 'generated_at'])
export class CharacterProfileCardEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  // normal / focus
  @Column({ type: 'varchar', length: 16 }) variant!: string;
  @Column({ type: 'varchar', length: 32 }) card_version!: string;
  @Column({ type: 'text' }) content!: string;
  @Column({ type: 'jsonb', default: () => "'{}'" }) meta!: Record<string, unknown>;
  @CreateDateColumn({ type: 'timestamptz' }) generated_at!: Date;
}