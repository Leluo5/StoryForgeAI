// ContextPort → Prompt 块映射单测（P0-3）
// 覆盖：旧/新注入在相同 fixture 下等价（逐字）、设定卡追加顺序、空块处理、partial_errors 不进提示
import { describe, expect, it } from 'vitest';
import type { KnowledgeContextResult, KnowledgeInjection } from '@storyforge/contracts';
import { emptyKnowledgeInjection, renderKnowledgePromptBlock } from './knowledge-injection.service';
import {
  KNOWLEDGE_CONTEXT_REFERENCE_TITLE,
  KNOWLEDGE_CONTEXT_SETTING_CARD_TITLE,
  knowledgeContextToInjection,
  renderKnowledgeContextPromptBlocks
} from './knowledge-context-prompt';

const ENTRY_A = '11111111-1111-4111-8111-111111111111';
const ENTRY_B = '22222222-2222-4222-8222-222222222222';

/** 旧注入 fixture（refs 顺序即 Prompt 行顺序） */
const legacyInjection: KnowledgeInjection = {
  refs: [
    { entry_id: ENTRY_A, title: '世界观', entry_type: 'setting', excerpt: '灵气复苏三百年后。', source: 'manual' },
    { entry_id: ENTRY_B, title: '税制参考', entry_type: 'reference_work', excerpt: '架空王朝的税制。', source: 'recommend' }
  ],
  total_chars: 0,
  dropped_entry_ids: []
};
legacyInjection.total_chars = legacyInjection.refs.reduce(
  (sum, ref) => sum + ref.title.length + ref.excerpt.length,
  0
);

/** 同一 fixture 的 ContextPort 结果（reference_blocks 顺序一致） */
const contextResult: KnowledgeContextResult = {
  subgraph_block: null,
  reference_blocks: legacyInjection.refs.map((ref) => ({
    entry_id: ref.entry_id,
    title: ref.title,
    type: ref.entry_type,
    snippet: ref.excerpt,
    source: ref.source === 'recommend' ? 'retrieve' : 'extra'
  })),
  meta: { entry_ids: [ENTRY_A, ENTRY_B], truncated: false, chars: 42, scope_used: 'work_then_global' }
};

describe('renderKnowledgeContextPromptBlocks（与旧注入等价）', () => {
  it('相同 fixture 下参考素材块逐字等于旧注入渲染', () => {
    const blocks = renderKnowledgeContextPromptBlocks(contextResult);
    expect(blocks.knowledgePromptBlock).toBe(renderKnowledgePromptBlock(legacyInjection));
    expect(blocks.knowledgePromptBlock.startsWith(KNOWLEDGE_CONTEXT_REFERENCE_TITLE)).toBe(true);
    // 子图块与旧快照口径一致：空块返回空串（不插标题）
    expect(blocks.subgraphPromptBlock).toBe('');
  });

  it('子图块去空白后进入独立槽位（不在参考素材里）', () => {
    const blocks = renderKnowledgeContextPromptBlocks({
      ...contextResult,
      subgraph_block: '  【关系约束】\n- 林川 —[宿敌]→ 陈默  '
    });
    expect(blocks.subgraphPromptBlock).toBe('【关系约束】\n- 林川 —[宿敌]→ 陈默');
    expect(blocks.knowledgePromptBlock).not.toContain('【关系约束】');
  });

  it('设定卡追加在参考素材之后（顺序固定）', () => {
    const blocks = renderKnowledgeContextPromptBlocks({
      ...contextResult,
      setting_cards: [{ entry_id: ENTRY_A, title: '世界观', bullets: ['灵气复苏三百年后', '宗门林立'] }]
    });
    const referenceAt = blocks.knowledgePromptBlock.indexOf(KNOWLEDGE_CONTEXT_REFERENCE_TITLE);
    const cardsAt = blocks.knowledgePromptBlock.indexOf(KNOWLEDGE_CONTEXT_SETTING_CARD_TITLE);
    expect(referenceAt).toBeGreaterThanOrEqual(0);
    expect(cardsAt).toBeGreaterThan(referenceAt);
    expect(blocks.knowledgePromptBlock).toContain('- 《世界观》：灵气复苏三百年后；宗门林立');
  });

  it('空结果 / null 返回空串（不插标题）', () => {
    const empty: KnowledgeContextResult = {
      subgraph_block: null,
      reference_blocks: [],
      meta: { entry_ids: [], truncated: false, chars: 0, scope_used: 'global' }
    };
    expect(renderKnowledgeContextPromptBlocks(empty)).toEqual({ subgraphPromptBlock: '', knowledgePromptBlock: '' });
    expect(renderKnowledgeContextPromptBlocks(null)).toEqual({ subgraphPromptBlock: '', knowledgePromptBlock: '' });
  });

  it('partial_errors 只留在 meta，不进入提示块', () => {
    const blocks = renderKnowledgeContextPromptBlocks({
      ...contextResult,
      meta: { ...contextResult.meta, partial_errors: ['subgraph_timeout', 'retrieve_error'] }
    });
    expect(blocks.knowledgePromptBlock).not.toContain('partial_errors');
    expect(blocks.knowledgePromptBlock).not.toContain('subgraph_timeout');
    expect(blocks.subgraphPromptBlock).not.toContain('retrieve_error');
  });
});

describe('knowledgeContextToInjection（快照兼容）', () => {
  it('映射为旧快照形状：refs / total_chars / dropped_entry_ids', () => {
    const injection = knowledgeContextToInjection(contextResult, [ENTRY_A, ENTRY_B, '33333333-3333-4333-8333-333333333333']);
    expect(injection.refs.map((ref) => ref.entry_id)).toEqual([ENTRY_A, ENTRY_B]);
    expect(injection.refs[0]!.source).toBe('manual');
    expect(injection.refs[1]!.source).toBe('recommend');
    expect(injection.total_chars).toBe(legacyInjection.total_chars);
    // 点选但未进入参考条的条目进 dropped
    expect(injection.dropped_entry_ids).toEqual(['33333333-3333-4333-8333-333333333333']);
    // 快照可直接回写 input_summary.knowledge_injection
    expect(renderKnowledgePromptBlock(injection)).toBe(renderKnowledgePromptBlock(legacyInjection));
  });

  it('空上下文映射为空注入', () => {
    const injection = knowledgeContextToInjection(
      {
        subgraph_block: null,
        reference_blocks: [],
        meta: { entry_ids: [], truncated: false, chars: 0, scope_used: 'global' }
      },
      [ENTRY_A]
    );
    expect(injection.refs).toEqual([]);
    expect(injection.dropped_entry_ids).toEqual([ENTRY_A]);
    expect(emptyKnowledgeInjection()).toEqual({ refs: [], total_chars: 0, dropped_entry_ids: [] });
  });
});
