import { describe, expect, it } from 'vitest';
import {
  SUBGRAPH_BUDGETS,
  SUBGRAPH_CONTEXT_VERSION,
  SUBGRAPH_DEFAULT_BUDGET,
  SUBGRAPH_EXTRA_LIMIT,
  SUBGRAPH_FACTION_NAME_LIMIT,
  SUBGRAPH_MAX_EDGES,
  SUBGRAPH_MAX_NODES,
  SUBGRAPH_TAG_BOOST_DEFAULT,
  SUBGRAPH_TASK_TYPES,
  resolveSubgraphBudget,
  subgraphBudgetSchema,
  subgraphContextSchema,
  subgraphRequestSchema,
  subgraphResultSchema,
  subgraphStrategySchema,
  subgraphTagFilterSchema
} from './subgraph';

const uuid = () => crypto.randomUUID();

function node(overrides: Record<string, unknown> = {}) {
  return {
    character_id: uuid(),
    name: '沈砚',
    identity: '青云宗首徒',
    personality: '克制、护短',
    speech_style: null,
    tags: ['主角'],
    is_seed: true,
    profile_missing: false,
    ...overrides
  };
}

function edge(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    source_id: uuid(),
    target_id: uuid(),
    relation_type: 'enemy',
    label: '宿敌',
    reverse_label: null,
    priority: 'P1',
    directed: true,
    score: 4000,
    ...overrides
  };
}

function meta(overrides: Record<string, unknown> = {}) {
  return {
    task_type: 'scene_write',
    strategy: 'E',
    seed_ids: [uuid()],
    node_count: 2,
    edge_count: 1,
    budget: 600,
    used: 120,
    truncated: false,
    degraded: false,
    reasons: [],
    tag_hits: [],
    extra_focus_ids: [],
    extra_entry_ids: [],
    merged_edges: [],
    missing_relations: [],
    unresolved_targets: [],
    ...overrides
  };
}

describe('subgraph contracts', () => {
  it('固定四种任务类型与预算四档，默认预算按任务类型映射', () => {
    expect(SUBGRAPH_TASK_TYPES).toEqual(['scene_write', 'roleplay', 'plot_derive', 'duet']);
    expect(SUBGRAPH_BUDGETS).toEqual([300, 400, 600, 800]);
    expect(SUBGRAPH_DEFAULT_BUDGET).toEqual({ roleplay: 300, duet: 400, scene_write: 600, plot_derive: 800 });
    expect(SUBGRAPH_MAX_NODES).toBe(8);
    expect(SUBGRAPH_MAX_EDGES).toBe(12);
    expect(SUBGRAPH_CONTEXT_VERSION).toBe(1);
  });

  it('预算只接受 300/400/600/800，请求档位优先于任务类型默认', () => {
    expect(subgraphBudgetSchema.safeParse(600).success).toBe(true);
    expect(subgraphBudgetSchema.safeParse(500).success).toBe(false);
    expect(resolveSubgraphBudget('roleplay')).toBe(300);
    expect(resolveSubgraphBudget('scene_write')).toBe(600);
    expect(resolveSubgraphBudget('scene_write', 800)).toBe(800);
    expect(resolveSubgraphBudget('duet', null)).toBe(400);
  });

  it('请求默认空焦点、空场景、关闭 2 跳，并拒绝未知字段', () => {
    const parsed = subgraphRequestSchema.parse({ task_type: 'plot_derive' });
    expect(parsed).toEqual({
      task_type: 'plot_derive',
      focus_character_ids: [],
      scene_node_ids: [],
      two_hop: false,
      faction_names: [],
      extra_focus_ids: [],
      extra_entry_ids: []
    });
    expect(subgraphRequestSchema.safeParse({ task_type: 'chat' }).success).toBe(false);
    expect(subgraphRequestSchema.safeParse({ task_type: 'duet', extra: true }).success).toBe(false);
  });

  it('请求字段受上限约束：焦点 8 个、场景节点 50 个', () => {
    const ids = Array.from({ length: 51 }, uuid);
    expect(subgraphRequestSchema.safeParse({ task_type: 'scene_write', focus_character_ids: ids.slice(0, 8) }).success).toBe(true);
    expect(subgraphRequestSchema.safeParse({ task_type: 'scene_write', focus_character_ids: ids.slice(0, 9) }).success).toBe(false);
    expect(subgraphRequestSchema.safeParse({ task_type: 'scene_write', scene_node_ids: ids.slice(0, 50) }).success).toBe(true);
    expect(subgraphRequestSchema.safeParse({ task_type: 'scene_write', scene_node_ids: ids }).success).toBe(false);
  });

  it('策略枚举含 D（阵营切片），meta.strategy 接受 D', () => {
    expect(subgraphStrategySchema.options).toEqual(['A', 'B', 'C', 'D', 'E']);
    const result = {
      nodes: [],
      edges: [],
      rendered: '',
      meta: meta({ strategy: 'D', seed_ids: [], node_count: 0, edge_count: 0, used: 0 })
    };
    expect(subgraphResultSchema.safeParse(result).success).toBe(true);
    expect(subgraphResultSchema.safeParse({ ...result, meta: meta({ strategy: 'F' }) }).success).toBe(false);
  });

  it('faction_names 缺省空数组，去空白、去重、最多 3 个、不接受非字符串', () => {
    expect(SUBGRAPH_FACTION_NAME_LIMIT).toBe(3);
    expect(subgraphRequestSchema.parse({ task_type: 'scene_write' }).faction_names).toEqual([]);
    expect(
      subgraphRequestSchema.parse({
        task_type: 'scene_write',
        faction_names: [' 青云宗 ', '青云宗', '天机阁']
      }).faction_names
    ).toEqual(['青云宗', '天机阁']);

    const ok = (names: unknown) =>
      subgraphRequestSchema.safeParse({ task_type: 'scene_write', faction_names: names }).success;
    expect(ok(['甲', '乙', '丙'])).toBe(true);
    expect(ok(['甲', '乙', '丙', '丁'])).toBe(false);
    expect(ok(['   '])).toBe(false);
    expect(ok(['甲'.repeat(81)])).toBe(false);
    expect(ok('青云宗')).toBe(false);
    expect(ok([1])).toBe(false);
  });

  it('extras 缺省空数组，去重保序、最多 3 个、拒绝非 uuid', () => {
    expect(SUBGRAPH_EXTRA_LIMIT).toBe(3);
    const bare = subgraphRequestSchema.parse({ task_type: 'scene_write' });
    expect(bare.extra_focus_ids).toEqual([]);
    expect(bare.extra_entry_ids).toEqual([]);

    const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
    const parsed = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      extra_focus_ids: [a, b, a],
      extra_entry_ids: [c]
    });
    expect(parsed.extra_focus_ids).toEqual([a, b]);
    expect(parsed.extra_entry_ids).toEqual([c]);

    const ok = (ids: unknown) =>
      subgraphRequestSchema.safeParse({ task_type: 'scene_write', extra_focus_ids: ids }).success;
    expect(ok([a, b, c])).toBe(true);
    expect(ok([a, b, c, d])).toBe(false);
    expect(ok(['not-a-uuid'])).toBe(false);
    expect(ok('abc')).toBe(false);
    expect(ok([1])).toBe(false);
  });

  it('meta 如实携带 extras 采纳焦点与透传条目，受上限约束', () => {
    const focus = uuid();
    const entry = uuid();
    const base = {
      nodes: [],
      edges: [],
      rendered: '',
      meta: meta({ extra_focus_ids: [focus], extra_entry_ids: [entry] })
    };
    const parsed = subgraphResultSchema.safeParse(base);
    expect(parsed.success).toBe(true);

    expect(
      subgraphResultSchema.safeParse({
        ...base,
        meta: meta({ extra_focus_ids: Array.from({ length: 9 }, uuid) })
      }).success
    ).toBe(false);
    expect(
      subgraphResultSchema.safeParse({
        ...base,
        meta: meta({ extra_entry_ids: Array.from({ length: 4 }, uuid) })
      }).success
    ).toBe(false);
  });

  it('标签过滤缺省不启用；tags 与 context_tags 分离、模式与 boost 分值受限', () => {
    const bare = subgraphRequestSchema.parse({ task_type: 'scene_write' });
    expect(bare.tag_filter).toBeUndefined();

    const filter = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      tag_filter: { tags: ['玄幻'], context_tags: ['权谋'] }
    }).tag_filter;
    expect(filter).toEqual({
      tags: ['玄幻'],
      context_tags: ['权谋'],
      protect_hard_neighbors: true,
      boost_score: 50
    });
    expect(SUBGRAPH_TAG_BOOST_DEFAULT).toBe(50);
    expect(subgraphTagFilterSchema.safeParse({ mode: 'boost' }).success).toBe(false);
    expect(subgraphTagFilterSchema.safeParse({ boost_score: 201 }).success).toBe(false);
    expect(
      subgraphTagFilterSchema.safeParse({ tags: Array.from({ length: 21 }, (_, index) => `t${index}`) }).success
    ).toBe(false);
  });

  it('结果节点上限 8、边上限 12，meta 原因受枚举约束', () => {
    const ok = {
      nodes: Array.from({ length: 8 }, () => node()),
      edges: Array.from({ length: 12 }, () => edge()),
      rendered: '【在场角色人设】……',
      meta: meta()
    };
    expect(subgraphResultSchema.safeParse(ok).success).toBe(true);
    expect(subgraphResultSchema.safeParse({ ...ok, nodes: [...ok.nodes, node()] }).success).toBe(false);
    expect(subgraphResultSchema.safeParse({ ...ok, edges: [...ok.edges, edge()] }).success).toBe(false);
    expect(subgraphResultSchema.safeParse({ ...ok, meta: meta({ reasons: ['no_seed'] }) }).success).toBe(true);
    expect(subgraphResultSchema.safeParse({ ...ok, meta: meta({ reasons: ['too_large'] }) }).success).toBe(false);
  });

  it('无种子结果：空节点与空边 + reasons=[no_seed] 可通过契约', () => {
    const empty = {
      nodes: [],
      edges: [],
      rendered: '',
      meta: meta({ seed_ids: [], node_count: 0, edge_count: 0, used: 0, reasons: ['no_seed'] })
    };
    expect(subgraphResultSchema.safeParse(empty).success).toBe(true);
  });

  it('任务上下文快照固定 version=1，并拒绝未知版本', () => {
    const context = {
      version: 1,
      rendered: '【关系约束】……',
      node_ids: [uuid()],
      edge_ids: [uuid()],
      seed_ids: [uuid()],
      budget: 600,
      used: 88,
      degraded: false,
      reasons: []
    };
    expect(subgraphContextSchema.safeParse(context).success).toBe(true);
    expect(subgraphContextSchema.safeParse({ ...context, version: 2 }).success).toBe(false);
    expect(subgraphContextSchema.safeParse({ ...context, extra: 1 }).success).toBe(false);
  });
});
