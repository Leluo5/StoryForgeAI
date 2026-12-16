import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { PlotTreeDraftPayload } from '@storyforge/contracts';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';

export interface AppendDraftNodesOptions {
  placement: 'child' | 'sibling';
  // M3c-4 分支归属：为空即主线节点（W17 分叉采纳落到分支时使用）
  branch_id?: string | null | undefined;
  origin?: string | undefined;
}

/**
 * 把草稿载荷写到树上（不推进版本、不写审计，由调用方在同一事务内收口）。
 * 推衍候选确认（M3c）与分叉采纳（W17）共用同一写入口，避免两套节点写入逻辑漂移。
 */
export async function appendDraftNodes(
  manager: EntityManager,
  tree: PlotTreeEntity,
  start: PlotNodeEntity,
  payload: PlotTreeDraftPayload,
  options: AppendDraftNodesOptions
): Promise<PlotNodeEntity[]> {
  const nodeRepository = manager.getRepository(PlotNodeEntity);
  const nodes = payload.nodes;
  let placementParentId: string | null;
  let firstSiblingOrder = 0;
  if (options.placement === 'sibling') {
    placementParentId = start.parent_id;
    firstSiblingOrder = start.sibling_order + 1;
    // 起点之后的所有兄弟节点后移一位
    const shift = nodeRepository.createQueryBuilder()
      .update()
      .set({ sibling_order: () => 'sibling_order + 1' })
      .where('tree_id = :treeId', { treeId: tree.id })
      .andWhere('sibling_order >= :order', { order: firstSiblingOrder });
    if (placementParentId === null) shift.andWhere('parent_id IS NULL');
    else shift.andWhere('parent_id = :parentId', { parentId: placementParentId });
    await shift.execute();
  } else {
    placementParentId = start.id;
    const row = await nodeRepository.createQueryBuilder('node')
      .select('MAX(node.sibling_order)', 'max')
      .where('node.tree_id = :treeId', { treeId: tree.id })
      .andWhere('node.parent_id = :parentId', { parentId: start.id })
      .getRawOne<{ max: number | null }>();
    firstSiblingOrder = row?.max === null || row?.max === undefined ? 0 : Number(row.max) + 1;
  }

  const created: PlotNodeEntity[] = [];
  for (const [index, draft] of nodes.entries()) {
    const parentIndex = draft.parent_index;
    let parentId: string | null;
    if (parentIndex === null || parentIndex === undefined) {
      parentId = placementParentId;
    } else {
      const parent = created[parentIndex];
      if (!parent || parentIndex >= index) {
        throw new UnprocessableEntityException({ message: 'Invalid parent_index', details: { code: 'PLOT_PAYLOAD_INVALID' } });
      }
      parentId = parent.id;
    }
    const node = await nodeRepository.save(
      nodeRepository.create({
        id: randomUUID(),
        tree_id: tree.id,
        parent_id: parentId,
        branch_id: options.branch_id ?? null,
        sibling_order: index === 0 ? firstSiblingOrder : 0,
        title: draft.title,
        summary: draft.summary ?? null,
        content: draft.content ?? '',
        attributes: {},
        position_x: start.position_x + 240 * (index + 1),
        position_y: start.position_y + 120,
        group_id: null,
        origin: options.origin ?? 'derivation'
      })
    );
    created.push(node);
  }
  return created;
}
