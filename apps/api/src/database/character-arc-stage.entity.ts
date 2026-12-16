import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// M3c-6 T14 弧光阶段（角色弧光绑定设计 §4.2）：3–7 个，position 1–7，
// (arc_id, position) 为可延迟唯一约束，PUT 替换阶段时在同一事务内重排。
@Entity('character_arc_stages')
export class CharacterArcStageEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) arc_id!: string;
  @Column({ type: 'varchar', length: 40 }) name!: string;
  @Column({ type: 'int' }) position!: number;
  @Column({ type: 'varchar', length: 200, default: '' }) description!: string;
}
