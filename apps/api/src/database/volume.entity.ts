import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('volumes')
export class VolumeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 120 }) title!: string;
  @Column({ type: 'integer' }) position!: number;
  /** M3c-9 T01：卷目标字数，0 表示未设目标（迁移 1762800001500-chapter-navigation） */
  @Column({ type: 'integer', default: 0 }) word_target!: number;
}
