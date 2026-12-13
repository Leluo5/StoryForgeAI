// M-Rec-1 T06 · knowledgePack 快照单测
// 覆盖：entry_ids 去重保序、labels 记录标题、注入字段透传、无注入降级
import { describe, expect, it } from 'vitest';
import { buildKnowledgePack } from './knowledge-pack';
import type { GenerationSelectionItem } from './generation-selection';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

const items: GenerationSelectionItem[] = [
  { entry_id: A, title: '世界观设定', entry_type: 'article' },
  { entry_id: B, title: '主角动机', entry_type: 'character' },
  { entry_id: C, title: '魔法体系', entry_type: 'article' }
];

describe('buildKnowledgePack', () => {
  it('entry_ids 去重保序，labels 记录展示标题', () => {
    const pack = buildKnowledgePack(items, null);
    expect(pack.entry_ids).toEqual([A, B, C]);
    expect(pack.labels).toEqual({ [A]: '世界观设定', [B]: '主角动机', [C]: '魔法体系' });
  });

  it('重复 entry_id 只保留首个（去重）', () => {
    const dup: GenerationSelectionItem[] = [
      { entry_id: A, title: '世界观设定', entry_type: 'article' },
      { entry_id: A, title: '世界观设定', entry_type: 'article' }
    ];
    const pack = buildKnowledgePack(dup, null);
    expect(pack.entry_ids).toEqual([A]);
    expect(Object.keys(pack.labels)).toEqual([A]);
  });

  it('无注入时 total_chars=0、dropped_entry_ids=[]', () => {
    const pack = buildKnowledgePack(items, null);
    expect(pack.total_chars).toBe(0);
    expect(pack.dropped_entry_ids).toEqual([]);
  });

  it('有注入时透传 total_chars 与 dropped_entry_ids', () => {
    const pack = buildKnowledgePack(items, {
      refs: [],
      total_chars: 1234,
      dropped_entry_ids: [C]
    });
    expect(pack.total_chars).toBe(1234);
    expect(pack.dropped_entry_ids).toEqual([C]);
  });

  it('空选择时返回空快照', () => {
    const pack = buildKnowledgePack([], null);
    expect(pack.entry_ids).toEqual([]);
    expect(pack.labels).toEqual({});
  });
});
