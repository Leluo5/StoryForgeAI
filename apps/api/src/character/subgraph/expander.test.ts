import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  SUBGRAPH_MAX_NODES,
  subgraphRequestSchema,
  type SubgraphRequest
} from '@storyforge/contracts';
import type { CharacterEntity } from '../../database/character.entity';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';
import type { SeedSelection } from './seed-selector';
import { expandSubgraph, FOCUS_EDGE_BONUS, RELATION_TYPE_SCORE } from './expander';

// M3c-7 T04 扩展与打分单测（纯函数，无数据库）
// 真源：技术方案 §4.1/§4.2/§5、任务规划 T04、门禁 G2
// 覆盖：种子诱导 + P0/P1 1 跳、P2/P3 不因 1 跳入图、2 跳门禁、maxNodes 与种子保护、
// 打分公式、并行边合并、自环、悬空关系、重复调用稳定（D13）。

function request(
  taskType: SubgraphRequest['task_type'],
  options?: { focus?: string[]; twoHop?: boolean; extras?: string[] }
): SubgraphRequest {
  return subgraphRequestSchema.parse({
    task_type: taskType,
    focus_character_ids: options?.focus ?? [],
    two_hop: options?.twoHop ?? false,
    ...(options?.extras ? { extra_focus_ids: options.extras } : {})
  });
}

interface RelationFixture {
  id?: string;
  source: string;
  target: string;
  code: string;
  group: string;
  label?: string;
}

function makeSource(config: {
  characters: string[];
  relations?: RelationFixture[];
  dangling?: RelationFixture[];
}): SubgraphSourceData {
  const characters = config.characters.map((id) => ({ id }) as CharacterEntity);
  const characterById = new Map(characters.map((character) => [character.id, character]));
  const toSource = (relation: RelationFixture): SubgraphRelationSource => ({
    id: relation.id ?? randomUUID(),
    source_id: relation.source,
    target_id: relation.target,
    directed: false,
    label: relation.label ?? relation.code,
    reverse_label: null,
    type_code: relation.code,
    type_label: relation.code,
    group_key: relation.group
  });

  const relations = (config.relations ?? []).map(toSource);
  const relationsByCharacter = new Map<string, SubgraphRelationSource[]>();
  for (const relation of relations) {
    for (const endpoint of new Set([relation.source_id, relation.target_id])) {
      const list = relationsByCharacter.get(endpoint) ?? [];
      list.push(relation);
      relationsByCharacter.set(endpoint, list);
    }
  }

  return {
    work_id: randomUUID(),
    characters,
    characterById,
    profiles: new Map(),
    relations,
    relationsByCharacter,
    danglingRelations: (config.dangling ?? []).map(toSource),
    nodes: [],
    nodeById: new Map(),
    characterIdsByNode: new Map(),
    nodeIdsByCharacter: new Map(),
    tagsByCharacter: new Map(),
    chapterAppearances: []
  };
}

function seeds(strategy: SeedSelection['strategy'], ids: string[]): SeedSelection {
  return { strategy, seed_ids: ids, extra_focus_ids: [] };
}

describe('expandSubgraph · 策略 E 诱导 + 硬关系 1 跳', () => {
  it('1 跳只拉 P0/P1 邻居，P2/P3 不入图', () => {
    const seed = randomUUID();
    const family = randomUUID();
    const enemy = randomUUID();
    const ally = randomUUID();
    const stranger = randomUUID();
    const source = makeSource({
      characters: [seed, family, enemy, ally, stranger],
      relations: [
        { id: 'r-family', source: seed, target: family, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-enemy', source: seed, target: enemy, code: 'camp_nemesis', group: 'camp' },
        { id: 'r-ally', source: seed, target: ally, code: 'emotion_close_friend', group: 'emotion' },
        { id: 'r-other', source: seed, target: stranger, code: 'other_acquaintance', group: 'other' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.node_ids).toEqual([seed, family, enemy]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-family', 'r-enemy']);
    expect(draft.two_hop_applied).toBe(false);
  });

  it('extras 焦点作为附加种子参与诱导与 1 跳，且与显式焦点同权（卷 F 第五部）', () => {
    const focus = randomUUID();
    const extra = randomUUID();
    const neighbor = randomUUID();
    const source = makeSource({
      characters: [focus, extra, neighbor],
      relations: [
        { id: 'r-between', source: focus, target: extra, code: 'other_acquaintance', group: 'other' },
        { id: 'r-neighbor', source: extra, target: neighbor, code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const draft = expandSubgraph(
      source,
      request('scene_write', { focus: [focus], extras: [extra] }),
      seeds('E', [focus, extra])
    );
    expect(draft.node_ids).toEqual([focus, extra, neighbor]);
    expect(draft.edges.map((edge) => edge.id).sort()).toEqual(['r-between', 'r-neighbor']);
    // extras 计入焦点集合：与 extras 相连的 P0 边同样拿到 focus 加成
    expect(draft.edges.find((edge) => edge.id === 'r-neighbor')!.score).toBe(
      RELATION_TYPE_SCORE.P0 * 1000 + 10 + FOCUS_EDGE_BONUS
    );
  });

  it('仅 extras 作种子时按策略 E 正常扩展', () => {
    const extra = randomUUID();
    const family = randomUUID();
    const source = makeSource({
      characters: [extra, family],
      relations: [{ id: 'r1', source: extra, target: family, code: 'kinship_sibling', group: 'kinship' }]
    });

    const draft = expandSubgraph(
      source,
      request('scene_write', { extras: [extra] }),
      seeds('E', [extra])
    );
    expect(draft.seed_ids).toEqual([extra]);
    expect(draft.node_ids).toEqual([extra, family]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r1']);
  });

  it('宿敌关系保持 enemy 归一，不被写成亲密（D03）', () => {
    const seed = randomUUID();
    const enemy = randomUUID();
    const source = makeSource({
      characters: [seed, enemy],
      relations: [{ id: 'r1', source: seed, target: enemy, code: 'camp_hostile', group: 'camp' }]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.edges[0]).toMatchObject({
      id: 'r1',
      relation_type: 'enemy',
      priority: 'P1',
      label: 'camp_hostile'
    });
  });

  it('duet：两名种子之间的 P2 边因诱导入图', () => {
    const left = randomUUID();
    const right = randomUUID();
    const source = makeSource({
      characters: [left, right],
      relations: [{ id: 'r1', source: left, target: right, code: 'camp_ally', group: 'camp' }]
    });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );
    expect(draft.node_ids).toEqual([left, right]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r1']);
    expect(draft.edges[0]?.score).toBe(RELATION_TYPE_SCORE.P2 * 1000 + 10 + FOCUS_EDGE_BONUS);
  });

  it('无种子返回空草稿（no_seed 由调用方标记）', () => {
    const source = makeSource({ characters: [randomUUID()] });
    const draft = expandSubgraph(source, request('scene_write'), seeds('E', []));
    expect(draft).toMatchObject({
      seed_ids: [],
      node_ids: [],
      edges: [],
      two_hop_applied: false
    });
  });
});

describe('expandSubgraph · 2 跳门禁', () => {
  const a = randomUUID();
  const b = randomUUID();
  const c = randomUUID();
  const source = makeSource({
    characters: [a, b, c],
    relations: [
      { id: 'r-ab', source: a, target: b, code: 'kinship_father_child', group: 'kinship' },
      { id: 'r-bc', source: b, target: c, code: 'kinship_sibling', group: 'kinship' }
    ]
  });

  it('默认策略 E 不开 2 跳', () => {
    const draft = expandSubgraph(source, request('scene_write', { focus: [a] }), seeds('E', [a]));
    expect(draft.node_ids).toEqual([a, b]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-ab']);
    expect(draft.two_hop_applied).toBe(false);
  });

  it('显式 two_hop=true 开 2 跳', () => {
    const draft = expandSubgraph(
      source,
      request('scene_write', { focus: [a], twoHop: true }),
      seeds('E', [a])
    );
    expect(draft.node_ids).toEqual([a, b, c]);
    expect(draft.edges.map((edge) => edge.id).sort()).toEqual(['r-ab', 'r-bc']);
    expect(draft.two_hop_applied).toBe(true);
  });

  it('roleplay（B）在 1 跳硬边 <2 时开 2 跳', () => {
    const draft = expandSubgraph(source, request('roleplay', { focus: [a] }), seeds('B', [a]));
    expect(draft.node_ids).toEqual([a, b, c]);
    expect(draft.two_hop_applied).toBe(true);
  });

  it('roleplay（B）1 跳硬边 ≥2 时不开 2 跳', () => {
    const d = randomUUID();
    const many = makeSource({
      characters: [a, b, c, d],
      relations: [
        { id: 'r-ab', source: a, target: b, code: 'kinship_father_child', group: 'kinship' },
        { id: 'r-ad', source: a, target: d, code: 'camp_nemesis', group: 'camp' },
        { id: 'r-bc', source: b, target: c, code: 'kinship_sibling', group: 'kinship' }
      ]
    });
    const draft = expandSubgraph(many, request('roleplay', { focus: [a] }), seeds('B', [a]));
    expect(draft.node_ids.sort()).toEqual([a, b, d].sort());
    expect(draft.two_hop_applied).toBe(false);
  });
});

describe('expandSubgraph · 策略 C 成对路径（D-9）', () => {
  it('两名种子的最短路径与逐跳边入图，meta 策略为 C', () => {
    const left = randomUUID();
    const middle = randomUUID();
    const right = randomUUID();
    const source = makeSource({
      characters: [left, middle, right],
      relations: [
        { id: 'r-lm', source: left, target: middle, code: 'camp_ally', group: 'camp' },
        { id: 'r-mr', source: middle, target: right, code: 'camp_ally', group: 'camp' }
      ]
    });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );

    expect(draft.strategy).toBe('C');
    expect(draft.seed_ids).toEqual([left, right]);
    expect(draft.node_ids).toEqual([left, right, middle]);
    expect(draft.edges.map((edge) => edge.id).sort()).toEqual(['r-lm', 'r-mr']);
    expect(draft.two_hop_applied).toBe(true);
  });

  it('无路径时仅两点无边', () => {
    const left = randomUUID();
    const right = randomUUID();
    const source = makeSource({ characters: [left, right] });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );

    expect(draft.node_ids).toEqual([left, right]);
    expect(draft.edges).toEqual([]);
    expect(draft.two_hop_applied).toBe(false);
  });

  it('直连路径只保留最优一跳边，不重复两端附加', () => {
    const left = randomUUID();
    const right = randomUUID();
    const source = makeSource({
      characters: [left, right],
      relations: [{ id: 'r-lr', source: left, target: right, code: 'camp_ally', group: 'camp' }]
    });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );

    expect(draft.node_ids).toEqual([left, right]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-lr']);
    expect(draft.two_hop_applied).toBe(false);
  });

  it('两端各补最多 2 条 P0/P1 硬边，P2 不入附加', () => {
    const left = randomUUID();
    const right = randomUUID();
    const family = randomUUID();
    const enemy = randomUUID();
    const extra = randomUUID();
    const lover = randomUUID();
    const friend = randomUUID();
    const source = makeSource({
      characters: [left, right, family, enemy, extra, lover, friend],
      relations: [
        { id: 'r-l-family', source: left, target: family, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-l-enemy', source: left, target: enemy, code: 'camp_nemesis', group: 'camp' },
        { id: 'r-l-extra', source: left, target: extra, code: 'kinship_father_child', group: 'kinship' },
        { id: 'r-r-lover', source: right, target: lover, code: 'emotion_lover', group: 'emotion' },
        { id: 'r-r-friend', source: right, target: friend, code: 'camp_ally', group: 'camp' }
      ]
    });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );

    // left 的 P0/P1 按「优先级 → 关系 id」取前 2（r-l-extra、r-l-family），
    // right 只补 1（P2 挚友不算硬边）
    expect(draft.node_ids).toEqual([left, right, extra, family, lover]);
    expect(draft.edges.map((edge) => edge.id).sort()).toEqual([
      'r-l-extra',
      'r-l-family',
      'r-r-lover'
    ]);
  });

  it('maxNodes 截断路径尾部，种子不删', () => {
    const chain = Array.from({ length: 10 }, () => randomUUID());
    const relations = chain.slice(1).map((id, index) => ({
      id: `r-${index}`,
      source: chain[index]!,
      target: id,
      code: 'camp_ally',
      group: 'camp'
    }));
    const source = makeSource({ characters: chain, relations });

    const draft = expandSubgraph(
      source,
      request('duet', { focus: [chain[0]!, chain[9]!] }),
      seeds('C', [chain[0]!, chain[9]!])
    );

    expect(draft.node_ids).toHaveLength(SUBGRAPH_MAX_NODES);
    expect(draft.node_ids.slice(0, 2)).toEqual([chain[0], chain[9]]);
    // 只保留两端都在图内的路径边：a-n1 … n5-n6
    expect(draft.edges.map((edge) => edge.id).sort()).toEqual(
      ['r-0', 'r-1', 'r-2', 'r-3', 'r-4', 'r-5']
    );
  });

  it('重复调用结果完全一致（D13）', () => {
    const left = randomUUID();
    const middle = randomUUID();
    const right = randomUUID();
    const source = makeSource({
      characters: [left, middle, right],
      relations: [
        { id: 'r-lm', source: left, target: middle, code: 'camp_ally', group: 'camp' },
        { id: 'r-mr', source: middle, target: right, code: 'camp_nemesis', group: 'camp' }
      ]
    });

    const first = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );
    const second = expandSubgraph(
      source,
      request('duet', { focus: [left, right] }),
      seeds('C', [left, right])
    );
    expect(second).toEqual(first);
  });
});

describe('expandSubgraph · 策略 D 阵营切片（D-9）', () => {
  it('只取成员及成员集内部边，不做 1 跳/2 跳', () => {
    const memberA = randomUUID();
    const memberB = randomUUID();
    const outsider = randomUUID();
    const outsider2 = randomUUID();
    const source = makeSource({
      characters: [memberA, memberB, outsider, outsider2],
      relations: [
        { id: 'r-ab', source: memberA, target: memberB, code: 'camp_ally', group: 'camp' },
        { id: 'r-a-out', source: memberA, target: outsider, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-out-out', source: outsider, target: outsider2, code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const draft = expandSubgraph(
      source,
      request('scene_write', { focus: [memberA], twoHop: true }),
      seeds('D', [memberA, memberB])
    );

    // 显式 two_hop=true 也不影响 D：跨阵营邻居与二阶成员都不入图
    expect(draft.strategy).toBe('D');
    expect(draft.node_ids).toEqual([memberA, memberB]);
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-ab']);
    expect(draft.two_hop_applied).toBe(false);
  });

  it('成员之间无关系时只有成员节点、没有边', () => {
    const memberA = randomUUID();
    const memberB = randomUUID();
    const source = makeSource({
      characters: [memberA, memberB],
      relations: [{ id: 'r-ab', source: memberA, target: memberB, code: 'camp_ally', group: 'camp' }]
    });

    const draft = expandSubgraph(source, request('duet'), seeds('D', [memberA]));

    expect(draft.node_ids).toEqual([memberA]);
    expect(draft.edges).toEqual([]);
  });

  it('空成员返回空草稿（no_seed 由调用方标记）', () => {
    const source = makeSource({ characters: [randomUUID()] });
    const draft = expandSubgraph(source, request('scene_write'), seeds('D', []));
    expect(draft).toMatchObject({
      strategy: 'D',
      seed_ids: [],
      node_ids: [],
      edges: [],
      two_hop_applied: false
    });
  });

  it('maxNodes 截断时成员（种子）优先保留，非成员不补位', () => {
    const members = Array.from({ length: SUBGRAPH_MAX_NODES }, () => randomUUID());
    const neighbor = randomUUID();
    const relations = [
      ...members.slice(1).map((id, index) => ({
        id: `r-m${index}`,
        source: members[0]!,
        target: id,
        code: 'camp_ally',
        group: 'camp'
      })),
      { id: 'r-out', source: members[0]!, target: neighbor, code: 'kinship_sibling', group: 'kinship' }
    ];
    const source = makeSource({ characters: [...members, neighbor], relations });

    const draft = expandSubgraph(source, request('scene_write'), seeds('D', members));

    expect(draft.node_ids).toEqual(members);
    expect(draft.node_ids).toHaveLength(SUBGRAPH_MAX_NODES);
    expect(draft.edges.map((edge) => edge.id)).not.toContain('r-out');
    expect(draft.edges).toHaveLength(SUBGRAPH_MAX_NODES - 1);
  });

  it('重复调用结果一致（D13）', () => {
    const memberA = randomUUID();
    const memberB = randomUUID();
    const source = makeSource({
      characters: [memberA, memberB],
      relations: [{ id: 'r-ab', source: memberA, target: memberB, code: 'camp_hostile', group: 'camp' }]
    });
    const first = expandSubgraph(source, request('scene_write'), seeds('D', [memberA, memberB]));
    expect(expandSubgraph(source, request('scene_write'), seeds('D', [memberA, memberB]))).toEqual(first);
  });
});

describe('expandSubgraph · 上限与稳定', () => {
  it('种子不删，maxNodes 只截邻居', () => {
    const seedIds = Array.from({ length: SUBGRAPH_MAX_NODES }, () => randomUUID());
    const neighbor = randomUUID();
    const source = makeSource({
      characters: [...seedIds, neighbor],
      relations: [
        { id: 'r-n', source: seedIds[0] as string, target: neighbor, code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write'), seeds('E', seedIds));
    expect(draft.node_ids).toEqual(seedIds);
    expect(draft.edges).toEqual([]);
  });

  it('重复调用结果完全一致（D13）', () => {
    const seed = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const source = makeSource({
      characters: [seed, first, second],
      relations: [
        { id: 'r1', source: seed, target: first, code: 'emotion_lover', group: 'emotion' },
        { id: 'r2', source: seed, target: second, code: 'camp_nemesis', group: 'camp' },
        { id: 'r3', source: first, target: second, code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const first_run = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    const second_run = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(second_run).toEqual(first_run);
  });

  it('边按分数降序、同分按边 id 升序', () => {
    const seed = randomUUID();
    const left = randomUUID();
    const right = randomUUID();
    const source = makeSource({
      characters: [seed, left, right],
      relations: [
        { id: 'r-b', source: seed, target: left, code: 'emotion_lover', group: 'emotion' },
        { id: 'r-a', source: seed, target: right, code: 'emotion_lover', group: 'emotion' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-a', 'r-b']);
  });
});

describe('expandSubgraph · 打分与合并', () => {
  it('P0 焦点边 = 4×1000 + 权重 10 + 焦点 5；非焦点边少 5', () => {
    const seed = randomUUID();
    const focus = randomUUID();
    const other = randomUUID();
    const source = makeSource({
      characters: [seed, focus, other],
      relations: [
        { id: 'r-focus', source: seed, target: focus, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-plain', source: seed, target: other, code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const draft = expandSubgraph(
      source,
      request('scene_write', { focus: [focus] }),
      seeds('E', [seed])
    );
    const byId = new Map(draft.edges.map((edge) => [edge.id, edge.score]));
    expect(byId.get('r-focus')).toBe(4015);
    expect(byId.get('r-plain')).toBe(4010);
  });

  it('同对节点同类型多边合并：保留高分/长 label，其余进 merged_edges', () => {
    const seed = randomUUID();
    const target = randomUUID();
    const source = makeSource({
      characters: [seed, target],
      relations: [
        { id: 'r-keep', source: seed, target: target, code: 'kinship_sibling', group: 'kinship', label: '同父异母兄妹' },
        { id: 'r-drop', source: seed, target: target, code: 'kinship_sibling', group: 'kinship', label: '兄妹' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.edges.map((edge) => edge.id)).toEqual(['r-keep']);
    expect(draft.edges[0]?.label).toBe('同父异母兄妹');
    expect(draft.merged_edge_ids).toEqual(['r-drop']);
  });

  it('不同类型共存（既家人又宿敌）', () => {
    const seed = randomUUID();
    const target = randomUUID();
    const source = makeSource({
      characters: [seed, target],
      relations: [
        { id: 'r-family', source: seed, target: target, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-enemy', source: seed, target: target, code: 'camp_nemesis', group: 'camp' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.edges.map((edge) => edge.priority)).toEqual(['P0', 'P1']);
    expect(draft.merged_edge_ids).toEqual([]);
  });

  it('自环丢弃', () => {
    const seed = randomUUID();
    const source = makeSource({
      characters: [seed],
      relations: [{ id: 'r-self', source: seed, target: seed, code: 'camp_nemesis', group: 'camp' }]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.node_ids).toEqual([seed]);
    expect(draft.edges).toEqual([]);
  });
});

describe('expandSubgraph · 悬空关系', () => {
  it('已知端点入图时上报 missing_relations 与 unresolved_targets', () => {
    const seed = randomUUID();
    const missing = randomUUID();
    const unrelated = randomUUID();
    const source = makeSource({
      characters: [seed, unrelated],
      dangling: [
        { id: 'r-missing', source: seed, target: missing, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-other', source: unrelated, target: randomUUID(), code: 'kinship_sibling', group: 'kinship' }
      ]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.missing_relation_ids).toEqual(['r-missing']);
    expect(draft.unresolved_targets).toEqual([missing]);
  });

  it('两端都不在本作品时不猜 id', () => {
    const seed = randomUUID();
    const source = makeSource({
      characters: [seed],
      dangling: [{ id: 'r-nothing', source: randomUUID(), target: randomUUID(), code: 'camp_nemesis', group: 'camp' }]
    });

    const draft = expandSubgraph(source, request('scene_write', { focus: [seed] }), seeds('E', [seed]));
    expect(draft.missing_relation_ids).toEqual([]);
    expect(draft.unresolved_targets).toEqual([]);
  });
});
