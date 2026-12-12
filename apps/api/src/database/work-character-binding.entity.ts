import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn, Unique } from 'typeorm';

// RA-3 T01：作品角色绑定（双层来源）
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §2.2
// 全局 knowledge_entries(character) 是作者级档案；本表记录作品实例的显式覆盖。
// 只增行不改全局；overrides 是白名单字段的 JSONB（≤16 KB），空值不覆盖。
@Entity('work_character_bindings')
@Unique('uq_work_character_bindings_work_character', ['work_id', 'character_id'])
export class WorkCharacterBindingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  // 全局 character 条目（entry_type='character'），可空表示纯作品角色
  @Column({ type: 'uuid', nullable: true }) source_character_id!: string | null;
  // global / instance / merged
  @Column({ type: 'varchar', length: 8, default: 'merged' }) binding_mode!: string;
  // 显式覆盖白名单（name/identity/background/personality/speech_style/abilities/notes）
  @Column({ type: 'jsonb', default: '{}' }) overrides!: Record<string, unknown>;
  // T03：上一版 (binding_mode, overrides) 快照，切换/覆盖变更时写入，回滚即写回（独立列，非覆盖内嵌）
  @Column({ type: 'jsonb', nullable: true }) previous_snapshot!: {
    binding_mode: string;
    overrides: Record<string, unknown>;
  } | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
