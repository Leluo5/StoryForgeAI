import { Column, Entity, PrimaryColumn } from 'typeorm';

// W25a F3 §2.10 忽略计数：按作品 + 规则 + 指纹累计，不随 run 清理（产品口径 9）。
@Entity('consistency_ignore_stats')
export class ConsistencyIgnoreStatEntity {
  @PrimaryColumn({ type: 'uuid' }) work_id!: string;
  @PrimaryColumn({ type: 'varchar', length: 32 }) rule_code!: string;
  @PrimaryColumn({ type: 'char', length: 64 }) fingerprint!: string;
  @Column({ type: 'integer', default: 0 }) ignore_count!: number;
  @Column({ type: 'timestamptz', default: () => 'now()' }) last_ignored_at!: Date;
}
