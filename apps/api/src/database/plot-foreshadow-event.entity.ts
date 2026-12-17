import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25a F1 §2.8 伏笔事件：append-only，不覆盖历史。
// 章节删除时 chapter_id 置空、chapter_title_snapshot 保留（设计 §2.2 说明）。
@Entity('plot_foreshadow_events')
export class PlotForeshadowEventEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid' }) foreshadow_id!: string;
  // planted / reinforced / paid_off / abandoned
  @Column({ type: 'varchar', length: 16 }) kind!: string;
  @Column({ type: 'uuid', nullable: true }) chapter_id!: string | null;
  @Column({ type: 'varchar', length: 200, default: '' }) chapter_title_snapshot!: string;
  @Column({ type: 'varchar', length: 36, nullable: true }) paragraph_pid!: string | null;
  @Column({ type: 'varchar', length: 300, default: '' }) note!: string;
  @Column({ type: 'uuid' }) created_by!: string;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
}
