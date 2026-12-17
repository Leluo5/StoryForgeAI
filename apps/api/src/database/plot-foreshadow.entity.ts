import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25a F1 §2.8 伏笔台账：主表（迁移 1762800002100-plot-foreshadows）
// - 逾期不落库：按 chapters 的章序实时计算（排重排后即时生效）
// - node_id / expected_payoff_chapter_id 删除时置空，不连带删伏笔
@Entity('plot_foreshadows')
export class PlotForeshadowEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'uuid', nullable: true }) node_id!: string | null;
  @Column({ type: 'varchar', length: 120 }) title!: string;
  @Column({ type: 'varchar', length: 300, default: '' }) summary!: string;
  // P0 / P1 / P2
  @Column({ type: 'varchar', length: 4, default: 'P1' }) importance!: string;
  // planted / reinforced / paid_off / abandoned
  @Column({ type: 'varchar', length: 16, default: 'planted' }) status!: string;
  @Column({ type: 'uuid', nullable: true }) expected_payoff_chapter_id!: string | null;
  @Column({ type: 'uuid' }) created_by!: string;
  // 乐观锁：每次写 +1
  @Column({ type: 'integer', default: 1 }) version!: number;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
  @Column({ type: 'timestamptz', default: () => 'now()' }) updated_at!: Date;
}
