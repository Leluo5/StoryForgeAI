// ContextPort 结果 → Prompt 块 / 注入快照（P0-3 章节生成接入）
//
// 等价口径（与 knowledge-injection.service.ts 的旧注入保持一致）：
// - 参考素材：块标题「【参考素材】（作者点选，请合理参考，勿逐字照抄）」与条目行
//   `- 《title》（类型中文标签）：snippet` 逐字一致 → 相同 fixture 下新块 === 旧块；
// - 空块处理：无参考条且无设定卡 → 返回空串（编排模板据此不插标题）；
// - 顺序：subgraph_block（关系块，独立槽位）→ reference_blocks → setting_cards。
//
// 边界：纯函数，不抛错、不查库；partial_errors 不进提示（只记日志/meta）。
import type { KnowledgeContextResult, KnowledgeInjection } from '@storyforge/contracts';
import { knowledgeTypeLabel } from '@storyforge/contracts';

/** 参考素材块标题（与旧注入 renderKnowledgePromptBlock 逐字一致） */
export const KNOWLEDGE_CONTEXT_REFERENCE_TITLE = '【参考素材】（作者点选，请合理参考，勿逐字照抄）';

/** 设定卡块标题（ContextPort 新增内容，旧注入无此块） */
export const KNOWLEDGE_CONTEXT_SETTING_CARD_TITLE = '【设定速览】（结构化短卡，仅供一致性参考）';

export interface KnowledgeContextPromptBlocks {
  /** 关系/人设/硬禁止子图块（空串表示不插入标题） */
  subgraphPromptBlock: string;
  /** 参考素材 + 设定卡（空串表示不插入标题） */
  knowledgePromptBlock: string;
}

/**
 * 渲染 Prompt 块（纯函数，永不抛错）：
 * reference_blocks 行格式与旧注入一致；setting_cards 追加在参考素材之后。
 */
export function renderKnowledgeContextPromptBlocks(
  result: KnowledgeContextResult | null
): KnowledgeContextPromptBlocks {
  if (!result) return { subgraphPromptBlock: '', knowledgePromptBlock: '' };

  const sections: string[] = [];
  if (result.reference_blocks.length > 0) {
    const lines = result.reference_blocks.map(
      (block) => `- 《${block.title}》（${knowledgeTypeLabel(block.type)}）：${block.snippet}`
    );
    sections.push([KNOWLEDGE_CONTEXT_REFERENCE_TITLE, ...lines].join('\n'));
  }
  const cards = result.setting_cards ?? [];
  if (cards.length > 0) {
    const lines = cards.map((card) => `- 《${card.title}》：${card.bullets.join('；')}`);
    sections.push([KNOWLEDGE_CONTEXT_SETTING_CARD_TITLE, ...lines].join('\n'));
  }

  return {
    subgraphPromptBlock: result.subgraph_block?.trim() ?? '',
    knowledgePromptBlock: sections.join('\n\n')
  };
}

/**
 * 映射为 `ai_tasks.input_summary.knowledge_injection` 兼容快照（审计/重放 + succeeded 事件 meta）。
 * - refs 取自 reference_blocks（source：retrieve → recommend，其余 → manual）；
 * - total_chars 与旧注入同口径（标题 + 摘要字数）；
 * - dropped_entry_ids = 作者点选但本次未进入参考条的 id（已删 / 不可见 / 超预算）。
 */
export function knowledgeContextToInjection(
  result: KnowledgeContextResult,
  requestedEntryIds: string[]
): KnowledgeInjection {
  const refs = result.reference_blocks.map((block) => ({
    entry_id: block.entry_id,
    title: block.title,
    entry_type: block.type,
    excerpt: block.snippet,
    source: block.source === 'retrieve' ? ('recommend' as const) : ('manual' as const)
  }));
  const included = new Set(refs.map((ref) => ref.entry_id));
  return {
    refs,
    total_chars: refs.reduce((sum, ref) => sum + ref.title.length + ref.excerpt.length, 0),
    dropped_entry_ids: [...new Set(requestedEntryIds)].filter((entryId) => !included.has(entryId))
  };
}
