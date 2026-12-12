// M-Rec-1 T02 一跳硬召回单测
// 口径：每角色 ≤10 / 总 ≤30；scene 自身 graph 1.0、已知关系邻居 0.9 / other 0.75；
// 跨作品/私有条目过滤（D11）；loader 或条目查询失败 fail-open（D02）。
// 不用 vi.mock 替换模块——vitest.config.ts isolate: false 共享模块注册表，
// 其他测试文件先缓存了真实 SubgraphSourceLoader，vi.mock 无法替换。
// 改为直接替换服务实例的私有 loader 属性（Object.defineProperty），与模块加载顺序无关。

import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { CharacterEntity } from '../../database/character.entity';
import {
  OneHopRecallService,
  type OneHopCandidate
} from './one-hop-recall.service';
import type {
  SubgraphRelationSource,
  SubgraphSourceData
} from '../../character/subgraph/source-loader.service';

const AUTHOR = randomUUID();
const WORK = randomUUID();

const query = vi.fn();
const ds = { query } as unknown as DataSource;
const service = new OneHopRecallService(ds);

const mockLoad = vi.fn();
Object.defineProperty(service, 'loader', {
  value: { load: mockLoad },
  writable: true
});

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue([]);
});

// ───────────────────────────── 构造工具 ─────────────────────────────

function makeCharacter(
  id: string,
  name: string,
  opts?: { sourceCharacterId?: string | null; personality?: string }
): CharacterEntity {
  return {
    id,
    name,
    name_key: name,
    work_id: WORK,
    source_character_id: opts?.sourceCharacterId ?? null,
    profile_mode: opts?.sourceCharacterId ? 'linked' : 'detached',
    personality: opts?.personality ?? '',
    archived_at: null,
    merged_into_id: null
  } as unknown as CharacterEntity;
}

function makeRelation(
  sourceId: string,
  targetId: string,
  typeCode: string,
  groupKey: string,
  typeLabel = '',
  label = ''
): SubgraphRelationSource {
  return {
    id: randomUUID(),
    source_id: sourceId,
    target_id: targetId,
    directed: false,
    label,
    reverse_label: null,
    type_code: typeCode,
    type_label: typeLabel,
    group_key: groupKey
  };
}

function makeSource(
  characters: CharacterEntity[],
  relationsByChar: Record<string, SubgraphRelationSource[]>
): SubgraphSourceData {
  const characterById = new Map(characters.map((c) => [c.id, c]));
  return {
    work_id: WORK,
    characters,
    characterById,
    profiles: new Map(),
    relations: [],
    relationsByCharacter: new Map(Object.entries(relationsByChar)),
    danglingRelations: [],
    nodes: [],
    nodeById: new Map(),
    characterIdsByNode: new Map(),
    nodeIdsByCharacter: new Map(),
    tagsByCharacter: new Map(),
    chapterAppearances: []
  } as unknown as SubgraphSourceData;
}

function entryRow(id: string, entryType = 'character_profile', title = '档案', text = '原文') {
  return { id, entry_type: entryType, title, original_text: text };
}

// ───────────────────────────── 用例 ─────────────────────────────

describe('OneHopRecallService.recallOneHop', () => {
  it('无出场角色 → 不加载图谱，空候选且非降级', async () => {
    const res = await service.recallOneHop(AUTHOR, WORK, [], { sceneCharacterNames: [] });
    expect(mockLoad).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(res).toEqual({ candidates: [], degraded: false, reasons: [] });
  });

  it('scene 自身 linked → graph 1.0、kind entry、via 为自身、无 relation_type', async () => {
    const E1 = randomUUID();
    const C1 = makeCharacter('c1', '沈青', { sourceCharacterId: E1 });
    mockLoad.mockResolvedValue(makeSource([C1], {}));
    query.mockResolvedValue([entryRow(E1, 'character_profile', '沈青档案', '沈青是主角')]);

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);

    expect(res.degraded).toBe(false);
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]).toMatchObject({
      id: E1,
      kind: 'entry',
      graph: 1,
      via_character_id: 'c1',
      via_character_name: '沈青',
      type: 'character_profile',
      title: '沈青档案'
    });
    expect(res.candidates[0]!.relation_type).toBeUndefined();
    expect(res.candidates[0]!.preview).toBe('沈青是主角');
    // 仅一次批量查询
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('一跳邻居：已知关系 0.9 + 关系文案，other 0.75 无文案', async () => {
    const E1 = randomUUID();
    const E2 = randomUUID();
    const E3 = randomUUID();
    const C1 = makeCharacter('c1', '沈青', { sourceCharacterId: E1 });
    const C2 = makeCharacter('c2', '盟友', { sourceCharacterId: E2 }); // camp_ally → ally
    const C3 = makeCharacter('c3', '路人', { sourceCharacterId: E3 }); // 未知 code → other
    mockLoad.mockResolvedValue(
      makeSource([C1, C2, C3], {
        c1: [
          makeRelation('c1', 'c2', 'camp_ally', 'camp', '盟友', '挚友'),
          makeRelation('c1', 'c3', 'custom_unknown', '', '')
        ]
      })
    );
    query.mockResolvedValue([entryRow(E1), entryRow(E2), entryRow(E3)]);

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);
    const byId = new Map(res.candidates.map((c) => [c.id, c]));

    expect(byId.get(E2)).toMatchObject({ graph: 0.9, relation_type: '盟友', via_character_name: '沈青' });
    expect(byId.get(E3)).toMatchObject({ graph: 0.75 });
    expect(byId.get(E3)?.relation_type).toBeUndefined();
  });

  it('每角色 ≤10：取前 10 个邻居', async () => {
    const E = randomUUID();
    const C1 = makeCharacter('c1', '沈青', { sourceCharacterId: E });
    const neighbors: CharacterEntity[] = [];
    const relations: SubgraphRelationSource[] = [];
    const entryIds = [E];
    for (let i = 0; i < 15; i++) {
      const nid = `n${i}`;
      const eid = randomUUID();
      neighbors.push(makeCharacter(nid, `邻居${i}`, { sourceCharacterId: eid }));
      entryIds.push(eid);
      relations.push(makeRelation('c1', nid, 'camp_ally', 'camp', '盟友'));
    }
    mockLoad.mockResolvedValue(makeSource([C1, ...neighbors], { c1: relations }));
    query.mockResolvedValue(entryIds.map((id) => entryRow(id)));

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);
    // 1 自身 + 10 邻居
    expect(res.candidates).toHaveLength(11);
    const neighborsOut = res.candidates.filter((c) => c.graph === 0.9);
    expect(neighborsOut).toHaveLength(10);
  });

  it('总 ≤30：selves 不被挤出，邻居填满到 30', async () => {
    const scenes = ['s1', 's2', 's3'].map((id, i) =>
      makeCharacter(id, `场景${i}`, { sourceCharacterId: randomUUID() })
    );
    const relationsByChar: Record<string, SubgraphRelationSource[]> = {};
    const allChars = [...scenes];
    const entryIds = scenes.map((c) => c.source_character_id!);
    let n = 0;
    for (const s of scenes) {
      const rels: SubgraphRelationSource[] = [];
      for (let i = 0; i < 20; i++) {
        const nid = `n${n++}`;
        const eid = randomUUID();
        allChars.push(makeCharacter(nid, `邻居${nid}`, { sourceCharacterId: eid }));
        entryIds.push(eid);
        rels.push(makeRelation(s.id, nid, 'camp_ally', 'camp', '盟友'));
      }
      relationsByChar[s.id] = rels;
    }
    mockLoad.mockResolvedValue(makeSource(allChars, relationsByChar));
    query.mockResolvedValue(entryIds.map((id) => entryRow(id)));

    const res = await service.recallOneHop(AUTHOR, WORK, scenes.map((s) => s.id));

    expect(res.candidates).toHaveLength(30);
    // 3 个 scene 自身全部保留（graph 1.0）
    expect(res.candidates.filter((c) => c.graph === 1)).toHaveLength(3);
    expect(res.candidates.filter((c) => c.graph === 0.9)).toHaveLength(27);
  });

  it('跨作品 / 私有 / 已删条目过滤：linked 不可见则跳过，detached 仍返回（D11）', async () => {
    const E1 = randomUUID();
    const E2 = randomUUID(); // 模拟不可见：query 不返回
    const C1 = makeCharacter('c1', '沈青', { sourceCharacterId: E1 });
    const C2 = makeCharacter('c2', '密友', { sourceCharacterId: E2 }); // linked 但条目不可见 → 跳过
    const C3 = makeCharacter('c3', '本地角色', { personality: '一个本地角色的简介' }); // detached → 返回
    mockLoad.mockResolvedValue(
      makeSource([C1, C2, C3], {
        c1: [makeRelation('c1', 'c2', 'camp_ally', 'camp', '盟友'), makeRelation('c1', 'c3', 'camp_ally', 'camp', '盟友')]
      })
    );
    // 只返回 E1（E2 被过滤）
    query.mockResolvedValue([entryRow(E1)]);

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);
    const ids = res.candidates.map((c) => c.id);

    expect(ids).toContain(E1); // 自身
    expect(ids).not.toContain(E2); // 不可见条目被过滤
    expect(ids).toContain('c3'); // detached 角色以 character 候选返回
    const c3 = res.candidates.find((c) => c.id === 'c3') as OneHopCandidate;
    expect(c3.kind).toBe('character');
    expect(c3.preview).toBe('一个本地角色的简介');
  });

  it('去重：同一邻居经多个 scene 到达只出现一次，且 scene 自身优先于邻居身份', async () => {
    const E1 = randomUUID();
    const E2 = randomUUID();
    const EN = randomUUID();
    const S1 = makeCharacter('s1', '沈青', { sourceCharacterId: E1 });
    const S2 = makeCharacter('s2', '白也', { sourceCharacterId: E2 });
    const N = makeCharacter('n', '交集', { sourceCharacterId: EN });
    // S1 → N 盟友(0.9)；S2 → N other(0.75)；S1 → S2（S2 同时是 S1 的邻居）
    mockLoad.mockResolvedValue(
      makeSource([S1, S2, N], {
        s1: [makeRelation('s1', 'n', 'camp_ally', 'camp', '盟友'), makeRelation('s1', 's2', 'camp_ally', 'camp', '盟友')],
        s2: [makeRelation('s2', 'n', 'custom_other', '', '')]
      })
    );
    query.mockResolvedValue([entryRow(E1), entryRow(E2), entryRow(EN)]);

    const res = await service.recallOneHop(AUTHOR, WORK, ['s1', 's2']);
    const byGraph1 = res.candidates.filter((c) => c.graph === 1);
    const nCandidate = res.candidates.find((c) => c.id === EN);

    // S1、S2 各以自身出现（graph 1.0）；S2 不会再以邻居身份重复
    expect(byGraph1).toHaveLength(2);
    expect(byGraph1.map((c) => c.via_character_id).sort()).toEqual(['s1', 's2']);
    // N 只出现一次，取先到达的 0.9（S1 先于 S2）
    expect(nCandidate).toBeDefined();
    expect(nCandidate?.graph).toBe(0.9);
    expect(nCandidate?.via_character_id).toBe('s1');
  });

  it('sceneCharacterNames 按 name / name_key 解析到角色 id', async () => {
    const E = randomUUID();
    const C = makeCharacter('c1', '沈青', { sourceCharacterId: E });
    mockLoad.mockResolvedValue(makeSource([C], {}));
    query.mockResolvedValue([entryRow(E)]);

    const res = await service.recallOneHop(AUTHOR, WORK, [], { sceneCharacterNames: ['沈青'] });

    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.id).toBe(E);
  });

  it('loader 失败 → fail-open：空候选 + degraded + one_hop_failed，不抛错（D02）', async () => {
    mockLoad.mockRejectedValue(new Error('pg down'));

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);

    expect(res.candidates).toEqual([]);
    expect(res.degraded).toBe(true);
    expect(res.reasons).toEqual(['one_hop_failed']);
  });

  it('条目查询失败 → fail-open：空候选 + degraded + one_hop_failed（D02）', async () => {
    const E = randomUUID();
    const C = makeCharacter('c1', '沈青', { sourceCharacterId: E });
    mockLoad.mockResolvedValue(makeSource([C], {}));
    query.mockRejectedValue(new Error('query down'));

    const res = await service.recallOneHop(AUTHOR, WORK, ['c1']);

    expect(res.candidates).toEqual([]);
    expect(res.degraded).toBe(true);
    expect(res.reasons).toEqual(['one_hop_failed']);
  });
});
