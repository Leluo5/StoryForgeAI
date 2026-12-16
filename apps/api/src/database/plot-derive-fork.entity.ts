import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// W17 T01 分叉推衍：一条记录 = 会话某个暂停步骤上的一条候选走向
// 结果快照直接落本行（不新增任务类型，复用 plot_derivation 任务），正文落笔另走修订链路。
@Entity('plot_derive_forks')
export class PlotDeriveForkEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) session_id!: string;
  @Column({ type: 'uuid' }) parent_step_id!: string;
  // 1–3，同一父步骤内唯一
  @Column({ type: 'integer' }) fork_index!: number;
  @Column({ type: 'varchar', length: 40 }) fork_label!: string;
  // draft / running / ready / adopted / discarded
  @Column({ type: 'varchar', length: 16, default: 'draft' }) status!: string;
  @Column({ type: 'text', nullable: true }) result_content!: string | null;
  @Column({ type: 'jsonb', nullable: true }) result_event!: Record<string, unknown> | null;
  @Column({ type: 'jsonb', default: () => "'[]'" }) result_new_characters!: unknown[];
  @Column({ type: 'jsonb', default: () => "'[]'" }) result_branches!: unknown[];
  @Column({ type: 'uuid', nullable: true }) result_task_id!: string | null;
  @Column({ type: 'jsonb', nullable: true }) last_error!: Record<string, unknown> | null;
  // 采纳去向（弱引用：节点/分支删除后保留审计痕迹，不级联）
  @Column({ type: 'uuid', nullable: true }) adopted_node_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) adopted_branch_id!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) adopted_at!: Date | null;
  @Column({ type: 'uuid' }) created_by!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
