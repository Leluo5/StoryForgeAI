import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25a F3 §2.10 一致性检查：一次运行的记录（迁移 1762800002200-consistency-checks）
// rules 记录本次实际执行的规则子集（按规则分批灰度），summary 记录各规则命中数与耗时。
@Entity('consistency_runs')
export class ConsistencyRunEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  // work / chapter / node
  @Column({ type: 'varchar', length: 16, default: 'work' }) scope!: string;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) rules!: string[];
  @Column({ type: 'varchar', length: 16 }) rule_version!: string;
  // running / succeeded / failed
  @Column({ type: 'varchar', length: 16, default: 'running' }) status!: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) summary!: Record<string, unknown>;
  @Column({ type: 'uuid' }) created_by!: string;
  @Column({ type: 'timestamptz', default: () => 'now()' }) created_at!: Date;
  @Column({ type: 'timestamptz', nullable: true }) finished_at!: Date | null;
}
