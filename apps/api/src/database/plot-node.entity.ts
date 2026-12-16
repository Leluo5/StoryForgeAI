import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// M3c 剧情节点：parent_id 表达主线父子层级（自引用级联删子树）
// position 独立维护，拖拽只更新坐标不推进树结构版本
@Entity('plot_nodes')
export class PlotNodeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'uuid' }) tree_id!: string;
  // 父节点（空为根节点）
  @Column({ type: 'uuid', nullable: true }) parent_id!: string | null;
  // M3c-4 分支归属：branch_id 为空即主线节点；分支删除时节点级联删除
  @Column({ type: 'uuid', nullable: true }) branch_id!: string | null;
  @Column({ type: 'integer', default: 0 }) sibling_order!: number;
  @Column({ type: 'varchar', length: 120 }) title!: string;
  @Column({ type: 'varchar', length: 255, nullable: true }) summary!: string | null;
  @Column({ type: 'text', default: '' }) content!: string;
  // 受控属性：time_point/place/status（Zod strict 校验）
  @Column({ type: 'jsonb', default: {} }) attributes!: Record<string, unknown>;
  @Column({ type: 'integer', default: 0 }) position_x!: number;
  @Column({ type: 'integer', default: 0 }) position_y!: number;
  // 所属分组/泳道（删除分组时 SET NULL）
  @Column({ type: 'uuid', nullable: true }) group_id!: string | null;
  // 来源：manual/derivation/outline/novel_text/import
  @Column({ type: 'varchar', length: 16, default: 'manual' }) origin!: string;
  // W17 树可观测性：落笔状态（剧情强化设计 §4.2）。
  // derived_status 由锚点推导，manual_status 为作者手改，status_source 标记生效来源
  @Column({ type: 'varchar', length: 16, default: 'unwritten' }) derived_status!: string;
  @Column({ type: 'varchar', length: 16, nullable: true }) manual_status!: string | null;
  @Column({ type: 'varchar', length: 8, default: 'derived' }) status_source!: string;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
