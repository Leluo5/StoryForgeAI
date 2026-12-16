import type { PlotNode } from '@storyforge/contracts';
import type { PlotNodeEntity } from '../database/plot-node.entity';
import { effectiveNodeStatus, toManualNodeStatus, toPlotNodeStatus } from './plot-node-status';

// W17 T06：剧情节点统一映射（树读取与体检/状态接口共用）。
// 落笔状态口径：manual_status 优先，缺省用 derived_status；旧数据（迁移前）按未落笔解析。
export function mapPlotNode(entity: PlotNodeEntity): PlotNode {
  const derived = toPlotNodeStatus(entity.derived_status);
  const manual = toManualNodeStatus(entity.manual_status);
  const effective = effectiveNodeStatus(derived, manual);
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    parent_id: entity.parent_id,
    branch_id: entity.branch_id,
    sibling_order: entity.sibling_order,
    title: entity.title,
    summary: entity.summary,
    content: entity.content,
    attributes: entity.attributes as PlotNode['attributes'],
    position: { x: entity.position_x, y: entity.position_y },
    group_id: entity.group_id,
    origin: entity.origin as PlotNode['origin'],
    status: effective.status,
    derived_status: derived,
    manual_status: manual,
    status_source: effective.source,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}
