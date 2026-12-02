import type { JSX } from 'react';
import type { PlotNode, PlotVersionDiff } from '@storyforge/contracts';

/** 首屏最多渲染的清单条数：大版本只渲染计数 + 前 N 条，其余提示数量（§6.2 性能） */
const LIST_LIMIT = 20;

interface PlotVersionDiffViewProps {
  diff: PlotVersionDiff;
}

function NodeGroup({ title, nodes }: { title: string; nodes: PlotNode[] }): JSX.Element {
  if (nodes.length === 0) return <p className="plot-hint">{title}：无</p>;
  const shown = nodes.slice(0, LIST_LIMIT);
  const rest = nodes.length - shown.length;
  return (
    <div className="plot-version-node-group">
      <p className="plot-version-node-title">{title}（{nodes.length}）</p>
      <ul>
        {shown.map((node) => <li key={node.id}>{node.title}</li>)}
      </ul>
      {rest > 0 ? <p className="plot-hint">还有 {rest} 个未显示</p> : null}
    </div>
  );
}

/** 版本对比：计数常显，节点增减清单按需展开（新增/删除指目标版本相对所选版本） */
export function PlotVersionDiffView({ diff }: PlotVersionDiffViewProps): JSX.Element {
  return (
    <section
      className="plot-version-diff"
      aria-label={`版本 V${diff.base_version_no} 与当前结构对比`}
    >
      <p className="plot-version-counts">
        新增 {diff.added_nodes.length} 节点 · 删除 {diff.removed_nodes.length} 节点 ·
        修改 {diff.modified_nodes.length} 节点 · 新增 {diff.added_links.length} 连线 ·
        删除 {diff.removed_links.length} 连线
      </p>
      <details>
        <summary>节点清单</summary>
        <NodeGroup title="当前新增（回滚将删除）" nodes={diff.added_nodes} />
        <NodeGroup title="当前缺失（回滚将恢复）" nodes={diff.removed_nodes} />
        <NodeGroup title="内容修改" nodes={diff.modified_nodes} />
      </details>
    </section>
  );
}
