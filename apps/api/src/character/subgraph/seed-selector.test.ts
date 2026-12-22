import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { subgraphRequestSchema, type SubgraphRequest } from '@storyforge/contracts';
import type { CharacterEntity } from '../../database/character.entity';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';
import { relationClassOf } from './relation-classification';
import { FACTION_SEED_LIMIT, SEED_LIMITS, STRATEGY_BY_TASK_TYPE, resolveStrategy, selectSeeds } from './seed-selector';

// M3c-7 T03 种子选择单测（纯函数，无数据库）
// 真源：技术方案 §3/§4.2、任务规划 T03、门禁 G2
// 覆盖：四种任务类型各自种子来源与上限、无种子空结果、跨作品 id 过滤、稳定顺序、关系归一优先级。

function request(
  taskType: SubgraphRequest['task_type'],
  options?: { focus?: string[]; nodes?: string[]; factions?: string[]; extras?: string[]; extraEntries?: string[] }
): SubgraphRequest {
  return subgraphRequestSchema.parse({
    task_type: taskType,
    focus_character_ids: options?.focus ?? [],
    scene_node_ids: options?.nodes ?? [],
    ...(options?.factions ? { faction_names: options.factions } : {}),
    ...(options?.extras ? { extra_focus_ids: options.extras } : {}),
    ...(options?.extraEntries ? { extra_entry_ids: options.extraEntries } : {})
  });
}

interface RelationFixture {
  id?: string;
  source: string;
  target: string;
  code: string;
  group: string;
}

function makeSource(config: {
  characters: string[];
  relations?: RelationFixture[];
  owners?: Array<{ nodeId: string; characterIds: string[] }>;
  appearances?: Array<{ character_id: string; confidence: number }>;
  /** 角色 → 阵营（仅策略 D 用例使用；快照按 characters.faction 原样给出） */
  factions?: Record<string, string | null>;
}): SubgraphSourceData {
  const characters = config.characters.map(
    (id) => ({ id, faction: config.factions?.[id] ?? null }) as CharacterEntity
  );
  const characterById = new Map(characters.map((character) => [character.id, character]));
  const relations = (config.relations ?? []).map((relation) => ({
    id: relation.id ?? randomUUID(),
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
  for (const relation of relations) {
    for (const endpoint of new Set([relation.source_id, relation.target_id])) {
      const list = relationsByCharacter.get(endpoint) ?? [];
      list.push(relation);
      relationsByCharacter.set(endpoint, list);
    }
  }

  const characterIdsByNode = new Map<string, string[]>();
  const nodeIdsByCharacter = new Map<string, string[]>();
  const nodes = config.owners ?? [];
  for (const owner of nodes) {
    characterIdsByNode.set(
      owner.nodeId,
      owner.characterIds.filter((id) => characterById.has(id))
    );
    for (const characterId of owner.characterIds) {
      if (!characterById.has(characterId)) continue;
      const list = nodeIdsByCharacter.get(characterId) ?? [];
      list.push(owner.nodeId);
      nodeIdsByCharacter.set(characterId, list);
    }
  }

  return {
    work_id: randomUUID(),
    characters,
    characterById,
    profiles: new Map(),
    relations,
    relationsByCharacter,
    danglingRelations: [],
    nodes: nodes.map((owner) => ({ id: owner.nodeId }) as SubgraphSourceData['nodes'][number]),
    nodeById: new Map(nodes.map((owner) => [owner.nodeId, { id: owner.nodeId } as SubgraphSourceData['nodes'][number]])),
    characterIdsByNode,
    nodeIdsByCharacter,
    tagsByCharacter: new Map(),
    chapterAppearances: config.appearances ?? []
  };
}

describe('relationClassOf · 归一与优先级', () => {
  it('内置关系类型映射到 P0–P3', () => {
    expect(relationClassOf('kinship_spouse', 'kinship')).toEqual({
      relation_type: 'family',
      priority: 'P0'
    });
    expect(relationClassOf('society_master_apprentice', 'society').priority).toBe('P0');
    expect(relationClassOf('emotion_lover', 'emotion').priority).toBe('P0');
    expect(relationClassOf('camp_nemesis', 'camp')).toEqual({
      relation_type: 'enemy',
      priority: 'P1'
    });
    expect(relationClassOf('emotion_close_friend', 'emotion')).toEqual({
      relation_type: 'ally',
      priority: 'P2'
    });
    expect(relationClassOf('other_acquaintance', 'other').priority).toBe('P3');
  });

  it('自定义 code 保守回退：kinship 组归 family，其余归 other', () => {
    expect(relationClassOf('custom_blood_bond', 'kinship')).toEqual({
      relation_type: 'family',
      priority: 'P0'
    });
    expect(relationClassOf('custom_unknown', 'camp').priority).toBe('P3');
  });
});

describe('selectSeeds · scene_write', () => {
  it('焦点优先，再场景节点归属，最后章节出场', () => {
    const focus = randomUUID();
    const nodeOwner = randomUUID();
    const appearance = randomUUID();
    const nodeId = randomUUID();
    const source = makeSource({
      characters: [focus, nodeOwner, appearance],
      owners: [{ nodeId, characterIds: [nodeOwner] }],
      appearances: [{ character_id: appearance, confidence: 0.9 }]
    });

    const selection = selectSeeds(source, request('scene_write', { focus: [focus], nodes: [nodeId] }));
    expect(selection.strategy).toBe('E');
    expect(selection.seed_ids).toEqual([focus, nodeOwner, appearance]);
  });

  it('超出上限 6 时按来源顺序截断', () => {
    const ids = Array.from({ length: 8 }, () => randomUUID());
    const source = makeSource({ characters: ids });
    const selection = selectSeeds(source, request('scene_write', { focus: ids }));
    expect(selection.seed_ids).toEqual(ids.slice(0, SEED_LIMITS.scene_write));
  });

  it('跨作品与未知 id 被过滤，全部无效时为空（no_seed）', () => {
    const local = randomUUID();
    const source = makeSource({ characters: [local] });
    expect(
      selectSeeds(source, request('scene_write', { focus: [randomUUID(), local] })).seed_ids
    ).toEqual([local]);
    expect(selectSeeds(source, request('scene_write', { focus: [randomUUID()] })).seed_ids).toEqual([]);
  });
});

describe('selectSeeds · roleplay', () => {
  it('扮演角色 + P0/P1 硬邻居，按优先级与关系 id 稳定排序', () => {
    const center = randomUUID();
    const family = randomUUID();
    const lover = randomUUID();
    const enemy = randomUUID();
    const friend = randomUUID();
    const source = makeSource({
      characters: [center, family, lover, enemy, friend],
      relations: [
        { id: 'r1', source: center, target: family, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r2', source: center, target: lover, code: 'emotion_lover', group: 'emotion' },
        { id: 'r3', source: center, target: enemy, code: 'camp_nemesis', group: 'camp' },
        { id: 'r4', source: center, target: friend, code: 'emotion_close_friend', group: 'emotion' }
      ]
    });

    const selection = selectSeeds(source, request('roleplay', { focus: [center] }));
    expect(selection.strategy).toBe('B');
    // P2 挚友不入种子；P0 按关系 id 排序后接 P1 宿敌
    expect(selection.seed_ids).toEqual([center, family, lover, enemy]);
    expect(selection.seed_ids).toHaveLength(SEED_LIMITS.roleplay);
  });

  it('无焦点角色时返回空种子', () => {
    const source = makeSource({ characters: [randomUUID()] });
    expect(selectSeeds(source, request('roleplay')).seed_ids).toEqual([]);
  });
});

describe('selectSeeds · plot_derive', () => {
  it('起点节点归属 + 硬关系 1 跳，上限 6', () => {
    const startA = randomUUID();
    const startB = randomUUID();
    const neighbor = randomUUID();
    const nodeId = randomUUID();
    const source = makeSource({
      characters: [startA, startB, neighbor],
      owners: [{ nodeId, characterIds: [startA, startB] }],
      relations: [
        { id: 'r1', source: startA, target: neighbor, code: 'society_master_apprentice', group: 'society' }
      ]
    });

    const selection = selectSeeds(source, request('plot_derive', { nodes: [nodeId] }));
    expect(selection.seed_ids).toEqual([startA, startB, neighbor]);
  });

  it('无节点归属时回落焦点角色', () => {
    const focus = randomUUID();
    const nodeId = randomUUID();
    const source = makeSource({ characters: [focus] });
    expect(selectSeeds(source, request('plot_derive', { focus: [focus], nodes: [nodeId] })).seed_ids).toEqual([
      focus
    ]);
  });
});

describe('selectSeeds · duet', () => {
  it('两名指定角色为种子；不足两名即无种子', () => {
    const left = randomUUID();
    const right = randomUUID();
    const source = makeSource({ characters: [left, right] });
    const selection = selectSeeds(source, request('duet', { focus: [left, right] }));
    // duet 目标策略 C（两焦点最短路径），D-9 第二段已落地
    expect(selection.strategy).toBe('C');
    expect(selection.seed_ids).toEqual([left, right]);

    expect(selectSeeds(source, request('duet', { focus: [left] })).seed_ids).toEqual([]);
    expect(selectSeeds(source, request('duet', { focus: [left, randomUUID()] })).seed_ids).toEqual([]);
  });
});

describe('selectSeeds · 策略 D（阵营切片）', () => {
  it('faction_names 非空即走 D：种子 = 同阵营可用角色，稳定顺序', () => {
    const qingA = randomUUID();
    const qingB = randomUUID();
    const tianji = randomUUID();
    const noFaction = randomUUID();
    const source = makeSource({
      characters: [qingA, qingB, tianji, noFaction],
      factions: { [qingA]: '青云宗', [qingB]: '青云宗', [tianji]: '天机阁' }
    });

    const selection = selectSeeds(source, request('scene_write', { factions: ['青云宗'] }));
    expect(selection.strategy).toBe('D');
    expect(selection.seed_ids).toEqual([qingA, qingB]);

    // 多个阵营取并集，仍按快照顺序；重复调用结果一致（D13）
    const both = request('roleplay', { focus: [randomUUID()], factions: ['青云宗', '天机阁'] });
    expect(selectSeeds(source, both).seed_ids).toEqual([qingA, qingB, tianji]);
    expect(selectSeeds(source, both)).toEqual(selectSeeds(source, both));
  });

  it('faction 精确匹配：前后空格、大小写不同的值不算命中', () => {
    const padded = randomUUID();
    const upper = randomUUID();
    const exact = randomUUID();
    const source = makeSource({
      characters: [padded, upper, exact],
      factions: { [padded]: '青云宗 ', [upper]: 'QINGYUN', [exact]: '青云宗' }
    });

    expect(selectSeeds(source, request('scene_write', { factions: ['青云宗'] })).seed_ids).toEqual([exact]);
    expect(selectSeeds(source, request('scene_write', { factions: ['qingyun'] })).seed_ids).toEqual([]);
  });

  it('最多 8 名成员，超出按稳定顺序截断', () => {
    const ids = Array.from({ length: 10 }, () => randomUUID());
    const source = makeSource({
      characters: ids,
      factions: Object.fromEntries(ids.map((id) => [id, '青云宗']))
    });

    const selection = selectSeeds(source, request('scene_write', { factions: ['青云宗'] }));
    expect(FACTION_SEED_LIMIT).toBe(8);
    expect(selection.seed_ids).toEqual(ids.slice(0, FACTION_SEED_LIMIT));
  });

  it('无匹配阵营返回空种子（no_seed），strategy 仍为 D', () => {
    const member = randomUUID();
    const source = makeSource({ characters: [member], factions: { [member]: '青云宗' } });

    const selection = selectSeeds(source, request('scene_write', { factions: ['血刀门'] }));
    expect(selection.strategy).toBe('D');
    expect(selection.seed_ids).toEqual([]);
  });

  it('faction_names 为空不触发 D，沿用任务类型映射（A/B/C/E 回归）', () => {
    const focus = randomUUID();
    const other = randomUUID();
    const source = makeSource({
      characters: [focus, other],
      factions: { [focus]: '青云宗', [other]: '青云宗' }
    });

    const empty = request('scene_write', { focus: [focus] });
    expect(empty.faction_names).toEqual([]);
    expect(resolveStrategy(empty)).toBe('E');
    expect(selectSeeds(source, empty)).toEqual({ strategy: 'E', seed_ids: [focus], extra_focus_ids: [] });
    expect(selectSeeds(source, request('roleplay', { focus: [focus] })).strategy).toBe('B');
    expect(selectSeeds(source, request('duet', { focus: [focus, other] })).strategy).toBe('C');
  });

  it('resolveStrategy：faction_names 显式优先于任务类型', () => {
    expect(resolveStrategy(request('duet', { factions: ['青云宗'] }))).toBe('D');
    expect(resolveStrategy(request('roleplay', { factions: ['青云宗'] }))).toBe('D');
    expect(resolveStrategy(request('plot_derive'))).toBe('E');
  });
});

describe('selectSeeds · 推荐加入生成 extras（卷 F 第五部）', () => {
  it('原种子在前，extras 后置追加；未采纳 extras 为空', () => {
    const focus = randomUUID();
    const extra = randomUUID();
    const source = makeSource({ characters: [focus, extra] });

    const selection = selectSeeds(source, request('scene_write', { focus: [focus], extras: [extra] }));
    expect(selection.seed_ids).toEqual([focus, extra]);
    expect(selection.extra_focus_ids).toEqual([extra]);
  });

  it('仅 extras（无焦点/场景）也能成种子；不改变任务类型策略', () => {
    const extra = randomUUID();
    const source = makeSource({ characters: [extra] });

    const scene = selectSeeds(source, request('scene_write', { extras: [extra] }));
    expect(scene).toEqual({ strategy: 'E', seed_ids: [extra], extra_focus_ids: [extra] });

    const plot = selectSeeds(source, request('plot_derive', { extras: [extra] }));
    expect(plot.strategy).toBe('E');
    expect(plot.seed_ids).toEqual([extra]);

    const roleplay = selectSeeds(source, request('roleplay', { extras: [extra] }));
    expect(roleplay.strategy).toBe('B');
    expect(roleplay.seed_ids).toEqual([extra]);
  });

  it('maxNodes 截断时原种子优先，extras 后置；已含在原种子里的 extras 不重复采纳', () => {
    const focusIds = Array.from({ length: SEED_LIMITS.scene_write }, () => randomUUID());
    const extras = [randomUUID(), randomUUID(), randomUUID()];
    const source = makeSource({ characters: [...focusIds, ...extras] });

    const selection = selectSeeds(source, request('scene_write', { focus: focusIds, extras }));
    expect(selection.seed_ids).toEqual([...focusIds, extras[0], extras[1]]);
    expect(selection.extra_focus_ids).toEqual([extras[0], extras[1]]);

    const overlap = selectSeeds(source, request('scene_write', { focus: focusIds, extras: [focusIds[0]!, extras[0]!] }));
    expect(overlap.extra_focus_ids).toEqual([extras[0]]);
    expect(overlap.seed_ids.slice(0, focusIds.length)).toEqual(focusIds);
  });

  it('跨作品/未知 extras 静默忽略（no_seed 仍如实）', () => {
    const local = randomUUID();
    const source = makeSource({ characters: [local] });

    const mixed = selectSeeds(source, request('scene_write', { extras: [randomUUID(), local] }));
    expect(mixed.seed_ids).toEqual([local]);
    expect(mixed.extra_focus_ids).toEqual([local]);

    const none = selectSeeds(source, request('scene_write', { extras: [randomUUID()] }));
    expect(none.seed_ids).toEqual([]);
    expect(none.extra_focus_ids).toEqual([]);
  });

  it('策略 D 不采纳 extras（冻结：不引入跨阵营成员）', () => {
    const member = randomUUID();
    const outsider = randomUUID();
    const source = makeSource({
      characters: [member, outsider],
      factions: { [member]: '青云宗' }
    });

    const selection = selectSeeds(
      source,
      request('scene_write', { factions: ['青云宗'], extras: [outsider] })
    );
    expect(selection.strategy).toBe('D');
    expect(selection.seed_ids).toEqual([member]);
    expect(selection.extra_focus_ids).toEqual([]);
  });

  it('策略 C：原种子不足两名时由 extras 补齐；已满两名时不采纳', () => {
    const left = randomUUID();
    const right = randomUUID();
    const extra = randomUUID();
    const source = makeSource({ characters: [left, right, extra] });

    const filled = selectSeeds(source, request('duet', { focus: [left], extras: [extra] }));
    expect(filled.strategy).toBe('C');
    expect(filled.seed_ids).toEqual([left, extra]);
    expect(filled.extra_focus_ids).toEqual([extra]);

    const onlyExtras = selectSeeds(source, request('duet', { extras: [left, right] }));
    expect(onlyExtras.seed_ids).toEqual([left, right]);
    expect(onlyExtras.extra_focus_ids).toEqual([left, right]);

    const full = selectSeeds(source, request('duet', { focus: [left, right], extras: [extra] }));
    expect(full.seed_ids).toEqual([left, right]);
    expect(full.extra_focus_ids).toEqual([]);
  });

  it('extra_entry_ids 不参与种子（条目由 ContextPort 注入参考素材）', () => {
    const focus = randomUUID();
    const entry = randomUUID();
    const source = makeSource({ characters: [focus] });

    const selection = selectSeeds(source, request('scene_write', { focus: [focus], extraEntries: [entry] }));
    expect(selection.seed_ids).toEqual([focus]);
    expect(selection.extra_focus_ids).toEqual([]);
  });
});

describe('selectSeeds · 策略与稳定性', () => {
  it('四种任务类型策略固定', () => {
    expect(STRATEGY_BY_TASK_TYPE).toEqual({
      scene_write: 'E',
      plot_derive: 'E',
      roleplay: 'B',
      duet: 'C'
    });
  });

  it('重复调用结果一致（D13）', () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const source = makeSource({
      characters: ids,
      relations: [
        { id: 'r2', source: ids[0]!, target: ids[1]!, code: 'camp_hostile', group: 'camp' },
        { id: 'r1', source: ids[0]!, target: ids[2]!, code: 'camp_nemesis', group: 'camp' }
      ]
    });
    const req = request('roleplay', { focus: [ids[0]!] });
    const first = selectSeeds(source, req);
    const second = selectSeeds(source, req);
    expect(second).toEqual(first);
    expect(first.seed_ids).toEqual([ids[0], ids[2], ids[1]]);
  });
});
