import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// M3c-4 剧情分支：从某个挂载节点分出的一层支线
// parent_branch_id 为空即一级分支；表支持自引用，但服务层只允许嵌套一层
@Entity('plot_branches')
export class PlotBranchEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) tree_id!: string;
  // 父分支（空为一级分支），删除父分支时级联删除子分支
  @Column({ type: 'uuid', nullable: true }) parent_branch_id!: string | null;
  // 挂载节点：分支从此节点分出，节点删除时分支随之删除
  @Column({ type: 'uuid' }) parent_node_id!: string;
  // 分支名允许重复（标识以 id 为准），故不设唯一约束
  @Column({ type: 'varchar', length: 80 }) name!: string;
  @Column({ type: 'integer', default: 0 }) sort_order!: number;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}