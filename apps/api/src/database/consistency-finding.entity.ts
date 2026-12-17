import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25a F3 §2.10 一致性命中明细：同一 run 内 (rule_code, fingerprint) 唯一。
// status：open / ignored / fixed；忽略原因不入本表（只记在审计），计数走 consistency_ignore_stats。
@Entity('consistency_findings')
export class ConsistencyFindingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) run_id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 32 }) rule_code!: string;
  // P0 / P1 / P2
  @Column({ type: 'varchar', length: 4 }) severity!: string;
  @Column({ type: 'varchar', length: 24 }) entity_type!: string;
  @Column({ type: 'uuid' }) entity_id!: string;
  @Column({ type: 'uuid', nullable: true }) chapter_id!: string | null;
  @Column({ type: 'varchar', length: 500 }) message!: string;
  @Column({ type: 'varchar', length: 500, default: '' }) suggestion!: string;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: string;
  // 同规则同对象的稳定指纹（sha256 hex）
  @Column({ type: 'char', length: 64 }) fingerprint!: string;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
}
