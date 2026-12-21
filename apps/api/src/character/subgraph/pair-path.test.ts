import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CharacterEntity } from '../../database/character.entity';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';
import { endpointHardEdges, findShortestPairPath, PAIR_ENDPOINT_HARD_LIMIT } from './pair-path';

// D-9 第二段 策略 C 纯函数 BFS 单测（无数据库）
// 真源：docs/01-产品与设计/子图图谱-卷S2-注入流水线.md §3.3、M3c-7 技术方案 §4.2
// 覆盖：最短路、多跳、无路径、等长多路径稳定择一、自环/未知端点、端点附加硬边上限、D13 稳定。

interface RelationFixture {
  id: string;
  source: string;
  target: string;
  code: string;
  group: string;
}

function makeSource(characters: string[], relations: RelationFixture[] = []): SubgraphSourceData {
  const entities = characters.map((id) => ({ id }) as CharacterEntity);
  const characterById = new Map(entities.map((character) => [character.id, character]));
  const rows = relations.map((relation) => ({
    id: relation.id,
    source_id: relation.source,
    target_id: relation.target,
    directed: false,
    label: relation.code,
    reverse_label: null,
    type_code: relation.code,
    type_label: relation.code,
    group_key: relation.group
  })) as SubgraphRelationSource[];

  const relationsByCharacter = new Map<string, SubgraphRelationSource[]>();
  for (const relation of rows) {
    for (const endpoint of new Set([relation.source_id, relation.target_id])) {
      const list = relationsByCharacter.get(endpoint) ?? [];
      list.push(relation);
      relationsByCharacter.set(endpoint, list);
    }
  }

  return {
    work_id: randomUUID(),
    characters: entities,
    characterById,
    profiles: new Map(),
    relations: rows,
    relationsByCharacter,
    danglingRelations: [],
    nodes: [],
    nodeById: new Map(),
    characterIdsByNode: new Map(),
    nodeIdsByCharacter: new Map(),
    tagsByCharacter: new Map(),
    chapterAppearances: []
  };
}

describe('findShortestPairPath · 最短路径', () => {
  it('直接相邻返回两点一边', () => {
    const a = randomUUID();
    const b = randomUUID();
    const source = makeSource([a, b], [
      { id: 'r-ab', source: a, target: b, code: 'camp_nemesis', group: 'camp' }
    ]);

    const path = findShortestPairPath(source, a, b);
    expect(path.connected).toBe(true);
    expect(path.node_ids).toEqual([a, b]);
    expect(path.edges.map((edge) => edge.id)).toEqual(['r-ab']);
  });

  it('多跳返回最短链与逐跳关系（P2 也可走）', () => {
    const a = randomUUID();
    const middle = randomUUID();
    const b = randomUUID();
    const detour = randomUUID();
    const detourEnd = randomUUID();
    const source = makeSource([a, middle, b, detour, detourEnd], [
      { id: 'r-am', source: a, target: middle, code: 'camp_ally', group: 'camp' },
      { id: 'r-mb', source: middle, target: b, code: 'camp_ally', group: 'camp' },
      // 更长绕路（a—detour—detourEnd—b，3 跳）不应被选中
      { id: 'r-ad', source: a, target: detour, code: 'camp_ally', group: 'camp' },
      { id: 'r-de', source: detour, target: detourEnd, code: 'camp_ally', group: 'camp' },
      { id: 'r-eb', source: detourEnd, target: b, code: 'camp_ally', group: 'camp' }
    ]);

    const path = findShortestPairPath(source, a, b);
    expect(path.node_ids).toEqual([a, middle, b]);
    expect(path.edges.map((edge) => edge.id)).toEqual(['r-am', 'r-mb']);
  });

  it('无路径返回两点无边', () => {
    const a = randomUUID();
    const b = randomUUID();
    const stray = randomUUID();
    const source = makeSource([a, b, stray], [
      { id: 'r-a', source: a, target: stray, code: 'camp_ally', group: 'camp' }
    ]);

    const path = findShortestPairPath(source, b, a);
    expect(path.connected).toBe(false);
    expect(path.node_ids).toEqual([b, a]);
    expect(path.edges).toEqual([]);
  });

  it('等长多路径按优先级稳定择一', () => {
    const a = randomUUID();
    const hard = randomUUID();
    const soft = randomUUID();
    const b = randomUUID();
    const source = makeSource([a, hard, soft, b], [
      // 两条等长路径：经 hard（P0）与经 soft（P2）
      { id: 'r-a-soft', source: a, target: soft, code: 'camp_ally', group: 'camp' },
      { id: 'r-soft-b', source: soft, target: b, code: 'camp_ally', group: 'camp' },
      { id: 'r-a-hard', source: a, target: hard, code: 'kinship_sibling', group: 'kinship' },
      { id: 'r-hard-b', source: hard, target: b, code: 'camp_ally', group: 'camp' }
    ]);

    const path = findShortestPairPath(source, a, b);
    expect(path.node_ids).toEqual([a, hard, b]);
    expect(path.edges.map((edge) => edge.id)).toEqual(['r-a-hard', 'r-hard-b']);
  });

  it('同优先级等长路径按关系 id 升序择一（D13）', () => {
    const a = randomUUID();
    const left = randomUUID();
    const right = randomUUID();
    const b = randomUUID();
    const source = makeSource([a, left, right, b], [
      { id: 'r2-a-right', source: a, target: right, code: 'camp_ally', group: 'camp' },
      { id: 'r2-right-b', source: right, target: b, code: 'camp_ally', group: 'camp' },
      { id: 'r1-a-left', source: a, target: left, code: 'camp_ally', group: 'camp' },
      { id: 'r1-left-b', source: left, target: b, code: 'camp_ally', group: 'camp' }
    ]);

    const first = findShortestPairPath(source, a, b);
    expect(first.node_ids).toEqual([a, left, b]);
    expect(findShortestPairPath(source, a, b)).toEqual(first);
  });

  it('自环不影响；同点返回单点；未知端点返回空', () => {
    const a = randomUUID();
    const source = makeSource([a], [
      { id: 'r-self', source: a, target: a, code: 'camp_nemesis', group: 'camp' }
    ]);

    expect(findShortestPairPath(source, a, a)).toEqual({
      node_ids: [a],
      edges: [],
      connected: true
    });
    expect(findShortestPairPath(source, a, randomUUID())).toEqual({
      node_ids: [],
      edges: [],
      connected: false
    });
  });
});

describe('endpointHardEdges · 两端 P0/P1 附加', () => {
  it('只取 P0/P1，稳定排序后最多 2 条，跳过已入图对端', () => {
    const a = randomUUID();
    const family = randomUUID();
    const enemy = randomUUID();
    const friend = randomUUID();
    const inGraph = randomUUID();
    const source = makeSource([a, family, enemy, friend, inGraph], [
      { id: 'r-family', source: a, target: family, code: 'kinship_sibling', group: 'kinship' },
      { id: 'r-enemy', source: a, target: enemy, code: 'camp_nemesis', group: 'camp' },
      { id: 'r-friend', source: a, target: friend, code: 'camp_ally', group: 'camp' },
      { id: 'r-in', source: a, target: inGraph, code: 'camp_nemesis', group: 'camp' }
    ]);

    const picked = endpointHardEdges(source, a, new Set([a, inGraph]));
    expect(picked).toHaveLength(PAIR_ENDPOINT_HARD_LIMIT);
    // P0 家人优先，其次 P1 宿敌；P2 挚友与已入图的 r-in 都被跳过
    expect(picked.map((incident) => incident.relation.id)).toEqual(['r-family', 'r-enemy']);
    expect(picked.map((incident) => incident.other_id)).toEqual([family, enemy]);
  });

  it('无硬关系返回空', () => {
    const a = randomUUID();
    const friend = randomUUID();
    const source = makeSource([a, friend], [
      { id: 'r-f', source: a, target: friend, code: 'camp_ally', group: 'camp' }
    ]);
    expect(endpointHardEdges(source, a, new Set([a]))).toEqual([]);
  });
});
