import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25a F3 §2.10 一致性命中明细：同一 run 内 (rule_code, fingerprint) 唯一。
// status：open / ignored / fixed；忽略原因不入本表（只记在审计），计数走 consistency_ignore_stats。
// W1–W4 缺口 #1/#2（1762800002600）：entity_id 放开为可空（角色称呼规则可无对应角色），
// 追加段落定位三列（非正文规则为 null）；跨 run 忽略抑制由 consistency_ignores 在读取时计算。
@Entity('consistency_findings')
export class ConsistencyFindingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) run_id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 32 }) rule_code!: string;
  // P0 / P1 / P2
  @Column({ type: 'varchar', length: 4 }) severity!: string;
  @Column({ type: 'varchar', length: 24 }) entity_type!: string;
  // 角色称呼规则（同名歧义 / 未登记称呼）没有唯一角色，允许 null
  @Column({ type: 'uuid', nullable: true }) entity_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) chapter_id!: string | null;
  // 段落定位：段落 pid + 段内字符偏移 + 命中长度（#2）
  @Column({ type: 'varchar', length: 64, nullable: true }) paragraph_pid!: string | null;
  @Column({ type: 'integer', nullable: true, name: 'offset' }) offset!: number | null;
  @Column({ type: 'integer', nullable: true }) length!: number | null;
  @Column({ type: 'varchar', length: 500 }) message!: string;
  @Column({ type: 'varchar', length: 500, default: '' }) suggestion!: string;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: string;
  // 同规则同对象的稳定指纹（sha256 hex）；角色称呼规则按 rule+chapter+pid+match（去 offset）
  @Column({ type: 'char', length: 64 }) fingerprint!: string;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
}
