import type { EntityManager } from 'typeorm';

// W17 T08：节点起草锚点回写端口（剧情强化设计 §五）。
// RevisionModule 的通用接受路径需要在受理事务内回写锚点，但 PlotModule 已依赖 RevisionModule；
// 这里用独立注入令牌 + 结构接口，避免 revision.service ↔ plot-node-draft.service 的文件级循环依赖
// （直接 import 服务类会让 Nest 的 design:paramtypes 在模块初始化顺序下取到 undefined）。

export const PLOT_NODE_DRAFT_WRITER = Symbol('PLOT_NODE_DRAFT_WRITER');

/** 通用修订接受路径回写锚点的输入（正文为接受前后快照，用于挑选新增段落） */
export interface AcceptedDraftAnchorInput {
  authorId: string;
  workId: string;
  revisionSetId: string;
  chapterId: string;
  beforeDocument: unknown;
  afterDocument: unknown;
}

export interface AcceptedDraftAnchorResult {
  created: boolean;
  anchor_id: string | null;
}

export interface PlotNodeDraftWriter {
  /** 在调用方事务内回写 `source='draft'` 锚点；无来源节点 / 无新增段落时返回 created=false */
  writeAcceptedAnchors(
    manager: EntityManager,
    input: AcceptedDraftAnchorInput
  ): Promise<AcceptedDraftAnchorResult>;
}
