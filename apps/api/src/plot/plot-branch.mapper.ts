import type { PlotBranch } from '@storyforge/contracts';
import type { PlotBranchEntity } from '../database/plot-branch.entity';

/** 分支实体→契约映射；独立成文件，避免 plot-tree 与 plot-branch 服务互相 import 形成环 */
export function mapPlotBranch(entity: PlotBranchEntity): PlotBranch {
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    parent_branch_id: entity.parent_branch_id,
    parent_node_id: entity.parent_node_id,
    name: entity.name,
    sort_order: entity.sort_order,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}
