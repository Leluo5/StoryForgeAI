import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25b F4 §2.11 锚点生命周期事件：validate / invalidate / rebind / detach 只追加
@Entity('plot_anchor_events')
export class PlotAnchorEventEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) anchor_id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 16 }) action!: 'validate' | 'invalidate' | 'rebind' | 'detach';
  @Column({ type: 'varchar', length: 36, nullable: true }) from_pid!: string | null;
  @Column({ type: 'varchar', length: 36, nullable: true }) to_pid!: string | null;
  @Column({ type: 'uuid' }) chapter_id!: string;
  @Column({ type: 'int', default: 0 }) chapter_version!: number;
  @Column({ type: 'varchar', length: 40, nullable: true }) reason!: string | null;
  @Column({ type: 'uuid' }) actor_id!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
