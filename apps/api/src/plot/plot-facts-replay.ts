// M3c-6 T06 读者信息差地图 —— 事件重放与知识状态推导（设计 §4.3 / §6.1）。
// 纯函数，只读计算，不修改数据。
// 排序口径：按「卷序→章序」升序（chapter-order 工具）；同一章内先应用知识事件
// （character_learn / character_forget / character_false_belief / reader_learn），
// 再应用 character_use，避免「同章先使用、后获知」被误判（§4.3 末段）。
// 缺章序的事件（order 无记录）不参与 F-01 / F-02 跨章判断，只报 F-05（§6.2 末段）。

import type { PlotFactEventType, PlotFactKnowledgeState } from '@storyforge/contracts';

/** 重放输入事件（形状与 PlotFactEventEntity 对齐，便于服务层直接传入） */
export interface ReplayEvent {
  id: string;
  fact_id: string;
  chapter_id: string;
  character_id: string | null;
  event_type: PlotFactEventType;
  created_at: string | Date;
}

/** 单事件在重放队列中的排序权重：知识阶段在前，use 在后（§4.3） */
const EVENT_PHASE: Record<PlotFactEventType, number> = {
  character_learn: 0,
  character_forget: 0,
  character_false_belief: 0,
  reader_learn: 0,
  character_use: 1
};

/**
 * 将事件按「章序 → 同章知识阶段」排序。
 * 章序来自 buildChapterOrder；未知章序（order 无记录）排末尾，调用方用 order.has() 判断。
 * 同章同阶段保持输入顺序（稳定排序），避免猜测相对位置。
 */
export function buildFactEventOrder(events: ReplayEvent[], order: Map<string, number>): ReplayEvent[] {
  return [...events].sort((a, b) => {
    const oa = order.get(a.chapter_id);
    const ob = order.get(b.chapter_id);
    if (oa === undefined && ob === undefined) return 0;
    if (oa === undefined) return 1;
    if (ob === undefined) return -1;
    return oa - ob || EVENT_PHASE[a.event_type] - EVENT_PHASE[b.event_type];
  });
}

/**
 * 重放单个角色的知识状态。
 * 只处理该角色的 knowledge 事件（learn/forget/false_belief）；use 不改变状态（§4.3）。
 * 输入须已按 buildFactEventOrder 排序（截断后的队列亦可）。
 */
export function deriveKnowledgeState(events: ReplayEvent[], characterId: string): PlotFactKnowledgeState {
  let state: PlotFactKnowledgeState = 'unaware';
  for (const event of events) {
    if (event.character_id !== characterId) continue;
    if (event.event_type === 'character_learn') state = 'knows';
    else if (event.event_type === 'character_forget') state = 'unaware';
    else if (event.event_type === 'character_false_belief') state = 'false_belief';
    // character_use / reader_learn 不改变角色状态
  }
  return state;
}

/** 重放读者是否已知（reader_learn 是否出现过）；与角色状态独立 */
export function readerKnows(events: ReplayEvent[]): boolean {
  return events.some((event) => event.event_type === 'reader_learn');
}

/** 重放结果：角色 id → 状态，外加读者状态 */
export interface ReplayState {
  reader: boolean;
  characters: Map<string, PlotFactKnowledgeState>;
}

/**
 * 对整条事件队列做一次重放，产出截至最后一个事件的全部知情状态。
 * events 须已按 buildFactEventOrder 排序。
 */
export function replayEvents(events: ReplayEvent[]): ReplayState {
  const characters = new Map<string, PlotFactKnowledgeState>();
  for (const event of events) {
    if (event.event_type === 'reader_learn') continue;
    if (!event.character_id) continue;
    characters.set(event.character_id, deriveKnowledgeState(events, event.character_id));
  }
  return { reader: readerKnows(events), characters };
}

/** 矩阵截断辅助：只保留章序 <= targetOrder 的事件（targetOrder 来自 order.get(targetChapterId)） */
export function truncateEventsToOrder(
  events: ReplayEvent[],
  order: Map<string, number>,
  targetOrder: number
): ReplayEvent[] {
  return events.filter((event) => {
    const o = order.get(event.chapter_id);
    return o !== undefined && o <= targetOrder;
  });
}
