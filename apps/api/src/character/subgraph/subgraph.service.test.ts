import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { SUBGRAPH_MAX_EDGES, SUBGRAPH_MAX_NODES, type SubgraphRequest } from '@storyforge/contracts';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../../test/writing-fixture';
import { env } from '../../config/env';
import { CharacterEntity } from '../../database/character.entity';
import { CharacterRelationEntity } from '../../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../../database/character-relation-type.entity';
import { ChapterCharacterAppearanceEntity } from '../../database/chapter-character-appearance.entity';
import { normalizeName } from '../character-candidate.normalize';
import { WorkService } from '../../writing/work.service';
import { SubgraphService } from './subgraph.service';
import { SubgraphSourceLoader } from './source-loader.service';

// M3c-7 T09 编排与性能测试（真实 PostgreSQL）
// 真源：技术方案 §7.3/§8、任务规划 T09、门禁 G4
// 覆盖：开关关闭空结果（D14）、跨作者 404（D11）、无种子 no_seed（D07）、
// 来源异常 fail-open（D08）、chapterId 出场种子（T03 接线）、
// 100 角色 / 150 关系下 build P95 < 150ms 且不超 maxNodes/maxEdges。

let fixture: WritingFixture;
let service: SubgraphService;
let loader: SubgraphSourceLoader;
let originalSwitch: boolean;

beforeEach(async () => {
  fixture = await createWritingFixture();
  loader = new SubgraphSourceLoader(fixture.dataSource);
  service = new SubgraphService(fixture.dataSource, loader);
  originalSwitch = env.AI_SUBGRAPH_INJECTION;
  env.AI_SUBGRAPH_INJECTION = true;
});

afterEach(() => {
  env.AI_SUBGRAPH_INJECTION = originalSwitch;
  vi.restoreAllMocks();
  destroyWritingFixture(fixture);
});

function request(overrides: Partial<SubgraphRequest> = {}): SubgraphRequest {
  return {
    task_type: 'scene_write',
    focus_character_ids: [],
    scene_node_ids: [],
    two_hop: false,
    faction_names: [],
    extra_focus_ids: [],
    extra_entry_ids: [],
    ...overrides
  };
}

async function createCharacters(count: number): Promise<string[]> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const entities = Array.from({ length: count }, (_, index) => {
    const name = `角色${String(index).padStart(3, '0')}`;
    return repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      name,
      name_key: normalizeName(name),
      personality: '',
      experience: '',
      attributes: [],
      status: 'active',
      origin: 'manual',
      version: 1,
      profile_mode: 'detached',
      source_character_id: null,
      profile_overrides: {},
      archived_at: null,
      merged_into_id: null
    });
  });
  const saved = await repo.save(entities);
  return saved.map((entity) => entity.id);
}

async function createRelations(characterIds: string[], count: number): Promise<void> {
  const type = await fixture.dataSource
    .getRepository(CharacterRelationTypeEntity)
    .findOneByOrFail({ work_id: fixture.workId, code: 'camp_nemesis' });
  const repo = fixture.dataSource.getRepository(CharacterRelationEntity);
  const entities = Array.from({ length: count }, (_, index) => {
    const sourceId = characterIds[index % characterIds.length]!;
    const targetId = characterIds[(index + 1) % characterIds.length]!;
    return repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      source_id: sourceId,
      target_id: targetId === sourceId ? characterIds[(index + 2) % characterIds.length]! : targetId,
      type_id: type.id,
      directed: type.directed,
      pair_key: `${sourceId}:${index}`,
      label: type.label,
      reverse_label: type.reverse_label,
      color: '#888888',
      line_style: 'solid',
      tag: type.label,
      origin: 'manual'
    });
  });
  await repo.save(entities);
}

/** 创建带阵营的角色（策略 D 用例；faction 直接落 characters.faction，零迁移） */
async function createFactionCharacter(
  name: string,
  faction: string | null,
  options?: { workId?: string; archived?: boolean }
): Promise<string> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: options?.workId ?? fixture.workId,
      name,
      name_key: normalizeName(name),
      personality: '',
      experience: '',
      attributes: [],
      status: options?.archived ? 'archived' : 'active',
      origin: 'manual',
      version: 1,
      profile_mode: 'detached',
      source_character_id: null,
      profile_overrides: {},
      faction,
      archived_at: options?.archived ? new Date() : null,
      merged_into_id: null
    })
  );
  return saved.id;
}

/** 按关系类型 code 建一条关系（P2 链路用于区分 E 与 C 行为），返回关系 id */
async function createRelationByCode(
  sourceId: string,
  targetId: string,
  code: string
): Promise<string> {
  const type = await fixture.dataSource
    .getRepository(CharacterRelationTypeEntity)
    .findOneByOrFail({ work_id: fixture.workId, code });
  const repo = fixture.dataSource.getRepository(CharacterRelationEntity);
  const id = randomUUID();
  await repo.save(
    repo.create({
      id,
      work_id: fixture.workId,
      source_id: sourceId,
      target_id: targetId,
      type_id: type.id,
      directed: type.directed,
      pair_key: [sourceId, targetId].sort().join(':'),
      label: type.label,
      reverse_label: type.reverse_label,
      color: '#888888',
      line_style: 'solid',
      tag: type.label,
      origin: 'manual'
    })
  );
  return id;
}

describe('SubgraphService · 开关与归属', () => {
  it('开关关闭返回空子图且不查图谱（D14）', async () => {
    env.AI_SUBGRAPH_INJECTION = false;
    const [focusId] = await createCharacters(2);
    const spy = vi.spyOn(loader, 'load');

    const result = await service.build(fixture.authorId, fixture.workId, request({
      focus_character_ids: [focusId!]
    }));

    expect(spy).not.toHaveBeenCalled();
    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
    expect(result.rendered).toBe('');
    expect(result.meta.reasons).toEqual([]);
    expect(result.meta.budget).toBe(600);
  });

  it('非作者访问抛 404，不泄露作品存在性（D11）', async () => {
    await expect(
      service.build(fixture.otherAuthorId, fixture.workId, request())
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SubgraphService · 无种子与 fail-open', () => {
  it('无任何角色时返回 no_seed，生成不中断（D07）', async () => {
    const result = await service.build(fixture.authorId, fixture.workId, request());

    expect(result.nodes).toEqual([]);
    expect(result.rendered).toBe('');
    expect(result.meta.seed_ids).toEqual([]);
    expect(result.meta.reasons).toEqual(['no_seed']);
  });

  it('来源异常 fail-open 返回 source_error，不抛 5xx（D08）', async () => {
    vi.spyOn(loader, 'load').mockRejectedValue(new Error('graph database unavailable'));

    const result = await service.build(fixture.authorId, fixture.workId, request());

    expect(result.nodes).toEqual([]);
    expect(result.rendered).toBe('');
    expect(result.meta.reasons).toEqual(['source_error']);
  });

  it('传入 chapterId 时章节出场进入种子（T03 接线）', async () => {
    const [appearingId] = await createCharacters(2);
    const repo = fixture.dataSource.getRepository(ChapterCharacterAppearanceEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        chapter_id: fixture.chapterId,
        character_id: appearingId!,
        source: 'manual',
        confidence: '1',
        deleted_at: null
      })
    );

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request(),
      { chapterId: fixture.chapterId }
    );

    expect(result.meta.seed_ids).toEqual([appearingId]);
    expect(result.meta.reasons).toEqual([]);
    expect(result.rendered).toContain('角色000');
  });
});

describe('SubgraphService · meta.strategy 与实际执行一致（D-9）', () => {
  it('duet 按 C 执行 BFS 最短路径：P2 链路 a—中—b 入图，meta.strategy=C', async () => {
    const [left, middle, right] = await createCharacters(3);
    const firstEdgeId = await createRelationByCode(left!, middle!, 'camp_ally');
    const secondEdgeId = await createRelationByCode(middle!, right!, 'camp_ally');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ task_type: 'duet', focus_character_ids: [left!, right!] })
    );

    expect(result.meta.strategy).toBe('C');
    expect(result.meta.seed_ids).toEqual([left, right]);
    // C 走最短路径：P2 中间人必须入图（3 点 2 边）
    expect(result.nodes.map((node) => node.character_id).sort()).toEqual(
      [left!, middle!, right!].sort()
    );
    expect(result.edges.map((edge) => edge.id).sort()).toEqual([firstEdgeId, secondEdgeId].sort());
  });

  it('duet 无路径时仅两点无边，meta.strategy 仍为 C', async () => {
    const [left, right] = await createCharacters(2);

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ task_type: 'duet', focus_character_ids: [left!, right!] })
    );

    expect(result.meta.strategy).toBe('C');
    expect(result.nodes.map((node) => node.character_id)).toEqual([left, right]);
    expect(result.edges).toEqual([]);
    expect(result.meta.reasons).toEqual([]);
  });

  it('scene_write（E）的 P2 邻居不入图，与 meta.strategy=E 一致', async () => {
    const [seed, ally] = await createCharacters(2);
    await createRelationByCode(seed!, ally!, 'camp_ally');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ focus_character_ids: [seed!] })
    );

    expect(result.meta.strategy).toBe('E');
    expect(result.meta.seed_ids).toEqual([seed]);
    expect(result.nodes.map((node) => node.character_id)).toEqual([seed]);
    expect(result.edges).toEqual([]);
  });
});

describe('SubgraphService · 策略 D 阵营切片（D-9）', () => {
  it('faction_names 非空即走 D：种子为同阵营成员，只保留成员集内部边，meta 一致', async () => {
    const memberA = await createFactionCharacter('Alpha', '青云宗');
    const memberB = await createFactionCharacter('Beta', '青云宗');
    const outsider = await createFactionCharacter('Gamma', '天机阁');
    const innerEdge = await createRelationByCode(memberA, memberB, 'kinship_sibling');
    await createRelationByCode(memberA, outsider, 'kinship_sibling');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ task_type: 'scene_write', faction_names: ['青云宗'] })
    );

    expect(result.meta.strategy).toBe('D');
    expect(result.meta.seed_ids).toEqual([memberA, memberB]);
    expect(result.nodes.map((node) => node.character_id)).toEqual([memberA, memberB]);
    expect(result.nodes.every((node) => node.is_seed)).toBe(true);
    expect(result.edges.map((edge) => edge.id)).toEqual([innerEdge]);
    expect(result.meta.node_count).toBe(result.nodes.length);
    expect(result.meta.edge_count).toBe(result.edges.length);
    expect(result.meta.reasons).toEqual([]);
  });

  it('faction_names 为空不触发 D，scene_write 仍按 E 执行（A/B/C/E 回归）', async () => {
    const memberA = await createFactionCharacter('Alpha', '青云宗');
    const memberB = await createFactionCharacter('Beta', '青云宗');
    await createRelationByCode(memberA, memberB, 'kinship_sibling');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ task_type: 'scene_write', focus_character_ids: [memberA] })
    );

    expect(result.meta.strategy).toBe('E');
    expect(result.meta.seed_ids).toEqual([memberA]);
  });

  it('无匹配阵营返回 no_seed，strategy 如实为 D', async () => {
    await createFactionCharacter('Alpha', '青云宗');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ faction_names: ['血刀门'] })
    );

    expect(result.meta.strategy).toBe('D');
    expect(result.meta.seed_ids).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(result.meta.reasons).toEqual(['no_seed']);
  });

  it('跨作品隔离：同阵营角色只取当前作品，归档成员不入种子（D11）', async () => {
    const otherWorkId = (
      await new WorkService(fixture.dataSource).create(fixture.authorId, {
        title: '另一部作品',
        description: ''
      })
    ).work.id;
    const memberA = await createFactionCharacter('Alpha', '青云宗');
    const archived = await createFactionCharacter('Beta', '青云宗', { archived: true });
    await createFactionCharacter('Gamma', '青云宗', { workId: otherWorkId });

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ faction_names: ['青云宗'] })
    );

    expect(result.meta.strategy).toBe('D');
    expect(result.meta.seed_ids).toEqual([memberA]);
    expect(result.meta.seed_ids).not.toContain(archived);
  });

  it('成员超过 maxNodes 时种子按稳定顺序截断为 8 名', async () => {
    const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota'];
    const idByName = new Map<string, string>();
    for (const name of names) idByName.set(name, await createFactionCharacter(name, '青云宗'));

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ faction_names: ['青云宗'] })
    );

    // 快照按 name_key、id 稳定排序：取前 8 名成员，第 9 名（Zeta）被截断
    const expected = [...names]
      .sort((left, right) => left.localeCompare(right))
      .slice(0, SUBGRAPH_MAX_NODES)
      .map((name) => idByName.get(name));
    expect(result.meta.strategy).toBe('D');
    expect(result.meta.seed_ids).toHaveLength(SUBGRAPH_MAX_NODES);
    expect(result.meta.seed_ids).toEqual(expected);
    expect(result.nodes).toHaveLength(SUBGRAPH_MAX_NODES);
  });
});

describe('SubgraphService · 推荐加入生成 extras（卷 F 第五部）', () => {
  it('仅 extras 也能成种子：meta 如实回报采纳的 extras 焦点', async () => {
    const [extra] = await createCharacters(1);

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ extra_focus_ids: [extra!] })
    );

    expect(result.meta.strategy).toBe('E');
    expect(result.meta.seed_ids).toEqual([extra]);
    expect(result.meta.extra_focus_ids).toEqual([extra]);
    expect(result.meta.reasons).toEqual([]);
    expect(result.nodes.map((node) => node.character_id)).toEqual([extra]);
    expect(result.nodes[0]!.is_seed).toBe(true);
  });

  it('extras 与原种子并存：原种子在前，extras 后置，条目原样透传', async () => {
    const [focus, extra, neighbor] = await createCharacters(3);
    await createRelationByCode(extra!, neighbor!, 'kinship_sibling');
    const entryId = randomUUID();

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({
        focus_character_ids: [focus!],
        extra_focus_ids: [extra!],
        extra_entry_ids: [entryId]
      })
    );

    expect(result.meta.seed_ids).toEqual([focus, extra]);
    expect(result.meta.extra_focus_ids).toEqual([extra]);
    expect(result.meta.extra_entry_ids).toEqual([entryId]);
    // extras 作为种子参与 1 跳：其 P0 硬邻居入图
    expect(result.nodes.map((node) => node.character_id)).toContain(neighbor);
  });

  it('maxNodes 截断时原种子优先，extras 后置（第 3 个 extras 被截掉）', async () => {
    const focusIds = await createCharacters(6);
    const extras = await createCharacters(3);

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ focus_character_ids: focusIds, extra_focus_ids: extras })
    );

    expect(result.meta.seed_ids).toHaveLength(SUBGRAPH_MAX_NODES);
    expect(result.meta.seed_ids.slice(0, focusIds.length)).toEqual(focusIds);
    expect(result.meta.extra_focus_ids).toEqual(extras.slice(0, 2));
    expect(result.meta.seed_ids.slice(focusIds.length)).toEqual(extras.slice(0, 2));
    expect(result.meta.seed_ids).not.toContain(extras[2]);
  });

  it('跨作品/归档/未知 extras 静默忽略，不泄露存在性；无采纳时 meta 为空', async () => {
    const otherWorkId = (
      await new WorkService(fixture.dataSource).create(fixture.authorId, {
        title: '另一部作品',
        description: ''
      })
    ).work.id;
    const foreign = await createFactionCharacter('Foreign', null, { workId: otherWorkId });
    const archived = await createFactionCharacter('Archived', null, { archived: true });
    const [local] = await createCharacters(1);

    const ignored = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ extra_focus_ids: [foreign, archived, randomUUID()] })
    );
    expect(ignored.meta.seed_ids).toEqual([]);
    expect(ignored.meta.extra_focus_ids).toEqual([]);
    expect(ignored.meta.reasons).toEqual(['no_seed']);

    const mixed = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ extra_focus_ids: [foreign, local!] })
    );
    expect(mixed.meta.seed_ids).toEqual([local]);
    expect(mixed.meta.extra_focus_ids).toEqual([local]);
    expect(mixed.nodes.map((node) => node.character_id)).toEqual([local]);
  });

  it('无 extras 时 meta 的 extras 字段为空（A/B/C/E 回归）', async () => {
    const [seed, ally] = await createCharacters(2);
    await createRelationByCode(seed!, ally!, 'camp_ally');

    const result = await service.build(
      fixture.authorId,
      fixture.workId,
      request({ focus_character_ids: [seed!] })
    );

    expect(result.meta.strategy).toBe('E');
    expect(result.meta.extra_focus_ids).toEqual([]);
    expect(result.meta.extra_entry_ids).toEqual([]);
  });
});

describe('SubgraphService · 性能（G4）', () => {
  it('100 角色 / 150 关系下 build P95 < 150ms，且不超 maxNodes/maxEdges', async () => {
    const characterIds = await createCharacters(100);
    await createRelations(characterIds, 150);
    const focusId = characterIds[0]!;

    // 预热一次（连接池 / 查询计划缓存）
    await service.build(fixture.authorId, fixture.workId, request({ focus_character_ids: [focusId] }));

    const samples: number[] = [];
    let last = await service.build(fixture.authorId, fixture.workId, request({ focus_character_ids: [focusId] }));
    for (let index = 0; index < 30; index += 1) {
      const startedAt = performance.now();
      last = await service.build(fixture.authorId, fixture.workId, request({ focus_character_ids: [focusId] }));
      samples.push(performance.now() - startedAt);
    }

    samples.sort((left, right) => left - right);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    expect(p95).toBeLessThan(150);

    // 预算与上限：maxNodes 8 / maxEdges 12（§5）
    expect(last.nodes.length).toBeLessThanOrEqual(SUBGRAPH_MAX_NODES);
    expect(last.edges.length).toBeLessThanOrEqual(SUBGRAPH_MAX_EDGES);
    expect(last.meta.seed_ids.length).toBeGreaterThan(0);
    expect(last.rendered.length).toBeLessThanOrEqual(600);
  });
});
