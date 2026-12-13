// M-Rec-1 T06 · 任务创建快照（input_summary.knowledgePack）
// 口径对齐 02-技术方案 §七：entry_ids 取「手动选中 ∪ 推荐条目」（去重保序），
// labels 记录展示文案，total_chars / dropped_entry_ids 沿用服务端解析注入的结果。
// 纯函数、无副作用，供 workbench-page.startGeneration 调用。

import type { KnowledgeInjection, KnowledgePack } from '@storyforge/contracts';
import type { GenerationSelectionItem } from './generation-selection';

/**
 * 构造任务创建时写入 input_summary.knowledgePack 的快照。
 * @param items 本轮将带入条目（来自 generationSelectionStore，含手动与推荐）
 * @param injection 服务端解析后的注入包（可能为 null：解析失败/开关关闭，按无注入处理）
 */
export function buildKnowledgePack(
  items: GenerationSelectionItem[],
  injection: KnowledgeInjection | null
): KnowledgePack {
  const ids: string[] = [];
  const labels: Record<string, string> = {};
  for (const item of items) {
    if (ids.includes(item.entry_id)) continue;
    ids.push(item.entry_id);
    labels[item.entry_id] = item.title;
  }
  return {
    entry_ids: ids,
    labels,
    total_chars: injection?.total_chars ?? 0,
    dropped_entry_ids: injection?.dropped_entry_ids ?? []
  };
}
