import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('volumes')
export class VolumeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 120 }) title!: string;
  @Column({ type: 'integer' }) position!: number;
  // W21 元信息：卷目标字数；0 表示未设目标（导航卷头不显示目标）
  @Column({ type: 'integer', default: 0 }) word_target!: number;
}
