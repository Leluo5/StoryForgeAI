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
