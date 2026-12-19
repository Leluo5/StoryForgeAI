import { Column, Entity, PrimaryColumn } from 'typeorm';

// W1–W4 缺口 #3（契约口径方案 §四）：忽略状态表，与计数表（consistency_ignore_stats）分离。
// status：ignored（跨 run 抑制，findings 仍返回但 suppressed=true）/ resolved（保留记录，不再抑制）。
// 主键 (work_id, rule_code, fingerprint)：指纹已含规则，键去 offset（§四 4.1 键口径）。
@Entity('consistency_ignores')
export class ConsistencyIgnoreEntity {
  @PrimaryColumn({ type: 'uuid' }) work_id!: string;
  @PrimaryColumn({ type: 'varchar', length: 32 }) rule_code!: string;
  @PrimaryColumn({ type: 'char', length: 64 }) fingerprint!: string;
  @Column({ type: 'varchar', length: 200, default: '' }) reason!: string;
  @Column({ type: 'varchar', length: 16, default: 'ignored' }) status!: string;
  // 写入者；历史回填为 null
  @Column({ type: 'uuid', nullable: true }) updated_by!: string | null;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
  @Column({ type: 'timestamptz', default: () => 'now()' }) updated_at!: Date;
}
