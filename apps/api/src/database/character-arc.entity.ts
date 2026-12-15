import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { CharacterArcStatus } from './character-enums';

// M3c-6 T14 角色主弧光（角色弧光绑定设计 §4.1）：
// - 每角色最多一条 active 弧光，由部分唯一索引 uq_character_arc_active 兜底
// - 归档不删除阶段与事件绑定（绑定由服务层在同一事务内置空），保留审计
@Entity('character_arcs')
export class CharacterArcEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) character_id!: string;
  @Column({ type: 'varchar', length: 80 }) name!: string;
  @Column({ type: 'varchar', length: 500, default: '' }) description!: string;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: CharacterArcStatus;
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
