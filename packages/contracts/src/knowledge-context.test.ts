import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CONTEXT_DEFAULT_MAX_CHARS,
  KNOWLEDGE_CONTEXT_DEFAULT_MAX_ENTRIES,
  KNOWLEDGE_CONTEXT_TIMEOUT_MS,
  knowledgeContextRequestSchema,
  knowledgeContextResultSchema,
  mapKnowledgeContextSubgraphTaskType,
  resolveKnowledgeContextBudget,
  resolveKnowledgeContextScope
} from './knowledge-context';

const uuid = () => randomUUID();

function result(overrides: Record<string, unknown> = {}) {
  return {
    subgraph_block: null,
    reference_blocks: [
      { entry_id: uuid(), title: '灵气复苏', type: 'setting', snippet: '灵气复苏三百年后', source: 'extra' }
    ],
    meta: {
      entry_ids: [uuid()],
      truncated: false,
      chars: 18,
      scope_used: 'work_then_global'
    },
    ...overrides
  };
}

describe('知识上下文契约（§5.7.1）', () => {
  it('请求缺省值对齐冻结口径：数组为空、include_subgraph=true、无 scope 时按 work_id 推导', () => {
    const bare = knowledgeContextRequestSchema.parse({ task_type: 'scene_write' });
    expect(bare).toEqual({
      task_type: 'scene_write',
      scene_ids: [],
      focus_ids: [],
      extra_focus_ids: [],
      extra_entry_ids: [],
      extra_context_tags: [],
      include_subgraph: true
    });
    expect(resolveKnowledgeContextScope(bare)).toBe('global');
    expect(resolveKnowledgeContextScope({ ...bare, work_id: uuid() })).toBe('work_then_global');
    expect(resolveKnowledgeContextScope({ ...bare, work_id: uuid(), scope: 'work' })).toBe('work');
  });

  it('预算默认 800 字 / 6 条，显式值优先且受上下限约束', () => {
    const bare = knowledgeContextRequestSchema.parse({ task_type: 'duet' });
    expect(resolveKnowledgeContextBudget(bare)).toEqual({
      maxChars: KNOWLEDGE_CONTEXT_DEFAULT_MAX_CHARS,
      maxEntries: KNOWLEDGE_CONTEXT_DEFAULT_MAX_ENTRIES
    });
    const custom = knowledgeContextRequestSchema.parse({ task_type: 'duet', max_chars: 300, max_entries: 3 });
    expect(resolveKnowledgeContextBudget(custom)).toEqual({ maxChars: 300, maxEntries: 3 });
    expect(knowledgeContextRequestSchema.safeParse({ task_type: 'duet', max_entries: 9 }).success).toBe(false);
    expect(knowledgeContextRequestSchema.safeParse({ task_type: 'duet', max_chars: 10 }).success).toBe(false);
  });

  it('请求拒绝未知字段、空 task_type 与超上限的 id 列表', () => {
    expect(knowledgeContextRequestSchema.safeParse({ task_type: 'scene_write', extra: 1 }).success).toBe(false);
    expect(knowledgeContextRequestSchema.safeParse({ task_type: '' }).success).toBe(false);
    const nineFocusIds = Array.from({ length: 9 }, uuid);
    expect(
      knowledgeContextRequestSchema.safeParse({ task_type: 'scene_write', focus_ids: nineFocusIds }).success
    ).toBe(false);
    expect(
      knowledgeContextRequestSchema.safeParse({ task_type: 'scene_write', focus_ids: ['not-a-uuid'] }).success
    ).toBe(false);
  });

  it('响应形状：subgraph_block 可空、setting_cards 可省略、partial_errors 受枚举约束', () => {
    const parsed = knowledgeContextResultSchema.parse(result());
    expect(parsed.subgraph_block).toBeNull();
    expect(parsed.setting_cards).toBeUndefined();
    expect(parsed.reference_blocks[0]!.source).toBe('extra');

    expect(
      knowledgeContextResultSchema.safeParse(
        result({ meta: { ...result().meta, partial_errors: ['subgraph_timeout', 'retrieve_error'] } })
      ).success
    ).toBe(true);
    expect(
      knowledgeContextResultSchema.safeParse(result({ meta: { ...result().meta, partial_errors: ['boom'] } })).success
    ).toBe(false);
    expect(
      knowledgeContextResultSchema.safeParse(
        result({
          reference_blocks: [{ entry_id: uuid(), title: 't', type: 'setting', snippet: 's', source: 'unknown' }]
        })
      ).success
    ).toBe(false);
  });

  it('子图任务类型只放行四类，其余（kb_qa 等）跳过子图', () => {
    expect(mapKnowledgeContextSubgraphTaskType('scene_write')).toBe('scene_write');
    expect(mapKnowledgeContextSubgraphTaskType('duet')).toBe('duet');
    expect(mapKnowledgeContextSubgraphTaskType('kb_qa')).toBeNull();
    expect(mapKnowledgeContextSubgraphTaskType('chat')).toBeNull();
    expect(KNOWLEDGE_CONTEXT_TIMEOUT_MS).toBe(150);
  });
});
