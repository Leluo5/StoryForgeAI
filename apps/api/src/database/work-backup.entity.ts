import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// W25b F6 §2.13 作品备份任务/文件记录；file_key 仅服务端使用，不对外返回
@Entity('work_backups')
export class WorkBackupEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) work_id!: string;
  @Column({ type: 'varchar', length: 16, default: 'queued' }) status!: 'queued' | 'running' | 'succeeded' | 'failed';
  @Column({ type: 'varchar', length: 16 }) schema_version!: string;
  @Column({ type: 'text', nullable: true }) file_key!: string | null;
  @Column({ type: 'bigint', default: 0, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } })
  size_bytes!: number;
  @Column({ type: 'char', length: 64, default: '' }) checksum!: string;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) counts!: Record<string, number>;
  @Column({ type: 'jsonb', nullable: true }) error!: Record<string, unknown> | null;
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @Column({ type: 'timestamptz' }) expires_at!: Date;
}
