import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('audit_logs')
export class AuditLogEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid', nullable: true }) actor_id!: string | null;
  @Column({ type: 'varchar', length: 80 }) action!: string;
  @Column({ type: 'varchar', length: 40 }) target_type!: string;
  @Column({ type: 'uuid', nullable: true }) target_id!: string | null;
  // 07 治理域 T1.2：作品归属列化，供作品内查询命中 (work_id, created_at DESC) 索引；
  // 无作品归属的账号级审计为 NULL，detail 里的 work_id 保留以兼容旧读路径。
  @Column({ type: 'uuid', nullable: true }) work_id!: string | null;
  @Column({ type: 'jsonb' }) detail!: Record<string, unknown>;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
