// ============================================================================
// 知识库列表 · 游标续页拼接纯函数（F-03 / T1.2）
// ============================================================================

import { describe, expect, it } from 'vitest';
import type { KnowledgeEntrySummary } from '@storyforge/contracts';
import { appendKnowledgeEntries } from './knowledge-state';

function entry(id: string, title: string): KnowledgeEntrySummary {
  return {
    kind: 'entry',
    id,
    entry_type: 'article',
    title,
    excerpt: '',
    tags: [],
    structure_status: 'ready',
    favorite: false,
    pinned: false,
    created_at: '2026-11-24T00:00:00.000Z',
    updated_at: '2026-11-24T00:00:00.000Z',
    type_source: 'manual'
  };
}

function refRow(id: string, refId: string, title: string): KnowledgeEntrySummary {
  return {
    ...entry(id, title),
    kind: 'reference',
    ref_id: refId,
    origin: 'manual',
    ref_status: 'active'
  };
}

describe('appendKnowledgeEntries', () => {
  it('按既有顺序追加下一页', () => {
    const merged = appendKnowledgeEntries(
      [entry('e1', '第一条'), entry('e2', '第二条')],
      [entry('e3', '第三条')]
    );
    expect(merged.map((item) => item.title)).toEqual(['第一条', '第二条', '第三条']);
  });

  it('跨页重复条目只保留首次出现', () => {
    const merged = appendKnowledgeEntries(
      [entry('e1', '第一条'), entry('e2', '第二条')],
      [entry('e2', '第二条'), entry('e3', '第三条')]
    );
    expect(merged.map((item) => item.id)).toEqual(['e1', 'e2', 'e3']);
  });

  it('引用行按 ref_id 去重，不与同 id 的条目混淆', () => {
    const merged = appendKnowledgeEntries(
      [entry('x', '自有条目')],
      [refRow('x', 'ref-1', '引用条目'), refRow('y', 'ref-1', '引用条目重复')]
    );
    expect(merged.map((item) => item.title)).toEqual(['自有条目', '引用条目']);
  });

  it('空页返回原列表引用', () => {
    const current = [entry('e1', '第一条')];
    expect(appendKnowledgeEntries(current, [])).toBe(current);
  });
});
