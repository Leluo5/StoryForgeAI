import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// M3c-4 剧情版本：全树快照（含所有分支），回滚按快照带原 id 重建
// snapshot 是内部结构，不进任何接口响应
@Entity('plot_versions')
export class PlotVersionEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) tree_id!: string;
  // 树内递增，UNIQUE(tree_id, version_no) 保证并发建版不重号
  @Column({ type: 'integer' }) version_no!: number;
  // 父版本号（回滚版本的父为回滚前版本）
  @Column({ type: 'integer', nullable: true }) parent_version_no!: number | null;
  // 仅 rollback 版本有值，记录被还原的来源版本
  @Column({ type: 'integer', nullable: true }) restored_from_version_no!: number | null;
  // manual / auto / rollback
  @Column({ type: 'varchar', length: 16 }) change_type!: 'manual' | 'auto' | 'rollback';
  @Column({ type: 'varchar', length: 200, default: '' }) note!: string;
  @Column({ type: 'jsonb' }) snapshot!: Record<string, unknown>;
  @Column({ type: 'jsonb', default: () => `'{}'` }) diff_summary!: Record<string, unknown>;
  // 作者 id 弱引用：作者账号删除不应连带删除版本历史
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}