import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PlotBranch, PlotGroup, PlotLink, PlotNode } from '@storyforge/contracts';
import {
  diffSnapshots,
  emptySnapshot,
  summarizeSnapshotDiff,
  toVersionDiff,
  type PlotSnapshot
} from './plot-version-diff';

const TREE_ID = randomUUID();
const TS = '2026-12-01T00:00:00.000Z';

function makeNode(id: string, overrides: Partial<PlotNode> = {}): PlotNode {
  return {
    id,
    tree_id: TREE_ID,
    parent_id: null,
    branch_id: null,
    sibling_order: 0,
    title: '节点',
    summary: null,
    content: '',
    attributes: {},
    position: { x: 0, y: 0 },
    group_id: null,
    origin: 'manual',
    created_at: TS,
    updated_at: TS,
    ...overrides
  };
}

function makeLink(id: string, sourceId: string, targetId: string, type: PlotLink['type'] = 'linear'): PlotLink {
  return {
    id,
    tree_id: TREE_ID,
    source_id: sourceId,
    target_id: targetId,
    type,
    label: null,
    created_at: TS
  };
}

function makeBranch(id: string, name = '支线'): PlotBranch {
  return {
    id,
    tree_id: TREE_ID,
    parent_branch_id: null,
    parent_node_id: randomUUID(),
    name,
    sort_order: 0,
    created_at: TS,
    updated_at: TS
  };
}

function makeGroup(id: string): PlotGroup {
  return {
    id,
    tree_id: TREE_ID,
    name: '分组',
    kind: 'group',
    order_index: 0,
    created_at: TS,
    updated_at: TS
  };
}

function snapshot(parts: Partial<PlotSnapshot>): PlotSnapshot {
  return { ...emptySnapshot(), ...parts };
}

describe('plot-version-diff · 节点', () => {
  it('按 id 集合识别新增与删除', () => {
    const kept = makeNode(randomUUID());
    const removed = makeNode(randomUUID());
    const added = makeNode(randomUUID());
    const diff = diffSnapshots(
      snapshot({ nodes: [kept, removed] }),
      snapshot({ nodes: [kept, added] })
    );
    expect(diff.added_nodes.map((node) => node.id)).toEqual([added.id]);
    expect(diff.removed_nodes.map((node) => node.id)).toEqual([removed.id]);
    expect(diff.modified_nodes).toEqual([]);
  });

  it('字段有变计修改，attributes 键序不同不误判', () => {
    const id = randomUUID();
    const base = makeNode(id, { attributes: { place: '临江', status: '草稿' } });
    const reordered = makeNode(id, { attributes: { status: '草稿', place: '临江' } });
    expect(diffSnapshots(snapshot({ nodes: [base] }), snapshot({ nodes: [reordered] })).modified_nodes).toEqual([]);

    const changed = makeNode(id, { title: '改名', attributes: { place: '临江', status: '终稿' } });
    const diff = diffSnapshots(snapshot({ nodes: [base] }), snapshot({ nodes: [changed] }));
    expect(diff.modified_nodes.map((node) => node.id)).toEqual([id]);
    expect(diff.modified_nodes[0]!.title).toBe('改名');
  });
});

describe('plot-version-diff · 连线与分支', () => {
  it('连线按 (source,target,type) 三元组增删', () => {
    const a = randomUUID();
    const b = randomUUID();
    const linear = makeLink(randomUUID(), a, b, 'linear');
    const nonLinear = makeLink(randomUUID(), a, b, 'non_linear');
    const diff = diffSnapshots(
      snapshot({ links: [linear] }),
      snapshot({ links: [nonLinear] })
    );
    expect(diff.added_links).toHaveLength(1);
    expect(diff.removed_links).toHaveLength(1);
  });

  it('分支按 id 集合增删', () => {
    const kept = makeBranch(randomUUID(), '保留');
    const removed = makeBranch(randomUUID(), '删除');
    const added = makeBranch(randomUUID(), '新增');
    const diff = diffSnapshots(
      snapshot({ branches: [kept, removed] }),
      snapshot({ branches: [kept, added] })
    );
    expect(diff.added_branches.map((branch) => branch.id)).toEqual([added.id]);
    expect(diff.removed_branches.map((branch) => branch.id)).toEqual([removed.id]);
  });
});

describe('plot-version-diff · 摘要与版本号', () => {
  it('摘要只落七项计数', () => {
    const kept = makeNode(randomUUID(), { title: '旧' });
    const keptNow = makeNode(kept.id, { title: '新' });
    const added = makeNode(randomUUID());
    const link = makeLink(randomUUID(), kept.id, added.id);
    const branch = makeBranch(randomUUID());
    const diff = diffSnapshots(
      snapshot({ nodes: [kept] }),
      snapshot({ nodes: [keptNow, added], links: [link], branches: [branch] })
    );
    expect(summarizeSnapshotDiff(diff)).toEqual({
      added_nodes: 1,
      removed_nodes: 0,
      modified_nodes: 1,
      added_links: 1,
      removed_links: 0,
      added_branches: 1,
      removed_branches: 0
    });
  });

  it('补齐版本号后输出契约结构', () => {
    const diff = diffSnapshots(emptySnapshot(), snapshot({ nodes: [makeNode(randomUUID())] }));
    const result = toVersionDiff(diff, 2, 5);
    expect(result.base_version_no).toBe(2);
    expect(result.target_version_no).toBe(5);
    expect(result.added_nodes).toHaveLength(1);
  });
});
