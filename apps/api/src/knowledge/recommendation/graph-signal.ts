// M-Rec-1 T02：graph 信号并入 character 通道（详细设计 §2.4）
// 经验 100008169 口径：在候选打分点就地 max，保持原 character 信号计算与合并算法不变，
// 不重写打分主干、不新增权重、不改 RECOMMEND_WEIGHTS。
// 一跳 graph 分的产生（scene 自身 1.0 / 邻居 0.75–0.9）见 one-hop-recall.service.ts。

/**
 * graph 并入 character：`character_signal' = max(character_signal, graph_signal)`。
 * - graph 缺失（v1.0 旧候选 / 弱关联）时原样返回 character，向后兼容。
 * - 不新增权重通道，graph 借 character 的 0.20 权重生效（详细设计 §2.4）。
 */
export function mergeGraphSignal(character: number, graph?: number): number {
  return graph != null ? Math.max(character, graph) : character;
}
