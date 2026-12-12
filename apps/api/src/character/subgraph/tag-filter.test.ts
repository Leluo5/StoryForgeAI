import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  subgraphRequestSchema,
  subgraphTagFilterSchema,
  type SubgraphRequest
} from '@storyforge/contracts';
import type { CharacterEntity } from '../../database/character.entity';
import type { SubgraphDraft } from './expander';
import { expandSubgraph } from './expander';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';
import { selectSeeds } from './seed-selector';
import { applyTagFilter, isTagHit, resolveTagFilter } from './tag-filter';

// M3c-7 T05 标签加权单测（纯函数，无数据库）
// 真源：技术方案 §4.3/§5、任务规划 T05、门禁 G2；设计：图谱子图的标签过滤设计 §三/§3.1/§3.2
// 覆盖：tags/context_tags 合并去重、mode 缺省语义、+50/节点、标签不压 P0（D06）、
// boost_only 不删节点、any/all 硬过滤的种子与硬邻居豁免、标签缺失不阻断、重复调用稳定（D13）。

interface RelationFixture {
  id: string;
  source: string;
  target: string;
  code: string;
  group: string;
  label?: string;
}

function makeSource(config: {
  characters: string[];
  relations?: RelationFixture[];
  tags?: Record<string, string[]>;
}): SubgraphSourceData {
  const characters = config.characters.map((id) => ({ id }) as CharacterEntity);
  const characterById = new Map(characters.map((character) => [character.id, character]));
  const relations = (config.relations ?? []).map<SubgraphRelationSource>((relation) => ({
    id: relation.id,
    source_id: relation.source,
    target_id: relation.target,
    directed: false,
    label: relation.label ?? relation.code,
    reverse_label: null,
    type_code: relation.code,
    type_label: relation.code,
    group_key: relation.group
  }));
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
    danglingRelations: [],
    nodes: [],
    nodeById: new Map(),
    characterIdsByNode: new Map(),
    nodeIdsByCharacter: new Map(),
    tagsByCharacter: new Map(Object.entries(config.tags ?? {})),
    chapterAppearances: []
  };
}

function buildDraft(source: SubgraphSourceData, request: SubgraphRequest): SubgraphDraft {
  return expandSubgraph(source, request, selectSeeds(source, request));
}

describe('resolveTagFilter · 参数归一', () => {
  it('无请求即 none；tags 与 context_tags 合并且去重', () => {
    expect(resolveTagFilter()).toEqual({
      mode: 'none',
      tags: [],
      protect_hard_neighbors: true,
      boost_score: 50
    });

    const filter = resolveTagFilter(
      subgraphTagFilterSchema.parse({ tags: ['玄幻', '玄幻'], context_tags: ['权谋', '玄幻'] })
    );
    expect(filter.tags).toEqual(['玄幻', '权谋']);
    expect(filter.mode).toBe('boost_only');
  });

  it('显式 mode=any 且无标签时退化为 none', () => {
    expect(resolveTagFilter(subgraphTagFilterSchema.parse({ mode: 'any' })).mode).toBe('none');
  });

  it('all 需包含全部标签，any/boost_only 有交集即命中', () => {
    const tags = ['玄幻', '权谋'];
    expect(isTagHit(tags, resolveTagFilter(subgraphTagFilterSchema.parse({ tags: ['玄幻'], mode: 'any' })))).toBe(true);
    expect(
      isTagHit(tags, resolveTagFilter(subgraphTagFilterSchema.parse({ tags: ['玄幻', '仙侠'], mode: 'all' })))
    ).toBe(false);
    expect(
      isTagHit(tags, resolveTagFilter(subgraphTagFilterSchema.parse({ tags: ['玄幻', '权谋'], mode: 'all' })))
    ).toBe(true);
  });
});

describe('applyTagFilter · boost_only', () => {
  const seed = randomUUID();
  const rival = randomUUID();
  const plain = randomUUID();

  const source = makeSource({
    characters: [seed, rival, plain],
    relations: [
      { id: 'r-rival', source: seed, target: rival, code: 'camp_nemesis', group: 'camp' }
    ],
    tags: { [rival]: ['权谋'], [seed]: ['玄幻'] }
  });

  it('命中节点 +50，边分数按两端加成 ×0.5 计入，节点不删', () => {
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['玄幻', '权谋'] }
    });
    const outcome = applyTagFilter({
      source,
      draft: buildDraft(source, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });

    expect(outcome.draft.node_ids).toEqual([seed, rival]);
    expect(outcome.dropped_node_ids).toEqual([]);
    expect(outcome.node_boost.get(seed)).toBe(50);
    expect(outcome.node_boost.get(rival)).toBe(50);
    expect(outcome.node_boost.get(plain)).toBeUndefined();

    const rivalEdge = outcome.draft.edges.find((edge) => edge.id === 'r-rival');
    // P1 3000 + 权重 10 + 焦点 5 + (50+50)×0.5
    expect(rivalEdge?.score).toBe(3065);
    expect(outcome.tag_hits).toEqual([
      { character_id: seed, tags: ['玄幻'] },
      { character_id: rival, tags: ['权谋'] }
    ]);
  });

  it('高标签弱关系仍排不进 P0 之前（D06）', () => {
    const weakTags = Array.from({ length: 20 }, (_, index) => `标签${index}`);
    const strong = randomUUID();
    const weak = randomUUID();
    const local = makeSource({
      characters: [seed, strong, weak],
      relations: [
        { id: 'r-p0', source: seed, target: strong, code: 'kinship_sibling', group: 'kinship' },
        // 弱关系靠种子诱导入图（duet 两名种子之间的 other 边），1 跳不会拉它
        { id: 'r-p3', source: seed, target: weak, code: 'other_acquaintance', group: 'other' }
      ],
      tags: { [weak]: weakTags, [seed]: weakTags }
    });

    const request = subgraphRequestSchema.parse({
      task_type: 'duet',
      focus_character_ids: [seed, weak],
      tag_filter: { tags: weakTags, boost_score: 200 }
    });
    const outcome = applyTagFilter({
      source: local,
      draft: buildDraft(local, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });

    expect(outcome.draft.edges.map((edge) => edge.id)).toEqual(['r-p0', 'r-p3']);
    // P0 4015 + 种子(200)×0.5；P3 1015 + 两端(200+200)×0.5
    expect(outcome.draft.edges[0]?.score).toBe(4115);
    expect(outcome.draft.edges[1]?.score).toBe(1215);
  });

  it('无标签角色不阻断（只不加分）', () => {
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['不存在的标签'] }
    });
    const outcome = applyTagFilter({
      source,
      draft: buildDraft(source, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    expect(outcome.draft.node_ids).toEqual([seed, rival]);
    expect(outcome.tag_hits).toEqual([]);
    expect([...outcome.node_boost.values()]).toEqual([0, 0]);
  });

  it('无 tag_filter 时完全 no-op，边分数与 T04 一致', () => {
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed]
    });
    const draft = buildDraft(source, request);
    const outcome = applyTagFilter({
      source,
      draft,
      focusCharacterIds: request.focus_character_ids
    });
    expect(outcome.draft).toEqual(draft);
    expect(outcome.tag_hits).toEqual([]);
    expect(outcome.dropped_node_ids).toEqual([]);
  });
});

describe('applyTagFilter · any/all 硬过滤', () => {
  const seed = randomUUID();
  const rival = randomUUID();
  const hit = randomUUID();
  const source = makeSource({
    characters: [seed, rival, hit],
    relations: [
      { id: 'r-rival', source: seed, target: rival, code: 'camp_nemesis', group: 'camp' }
    ],
    tags: { [hit]: ['权谋'], [rival]: ['江湖'] }
  });

  it('protect_hard_neighbors=true 时非种子硬邻居豁免，未入图者不受影响', () => {
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['权谋'], mode: 'any' }
    });
    const outcome = applyTagFilter({
      source,
      draft: buildDraft(source, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    expect(outcome.draft.node_ids).toEqual([seed, rival]);
    expect(outcome.dropped_node_ids).toEqual([]);
    expect(outcome.draft.edges).toHaveLength(1);
  });

  it('protect_hard_neighbors=false 时未命中硬邻居被删除，相关边一并删除', () => {
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['权谋'], mode: 'any', protect_hard_neighbors: false }
    });
    const outcome = applyTagFilter({
      source,
      draft: buildDraft(source, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    expect(outcome.draft.node_ids).toEqual([seed]);
    expect(outcome.draft.edges).toEqual([]);
    expect(outcome.dropped_node_ids).toEqual([rival]);
    expect(outcome.tag_hits).toEqual([]);
  });

  it('命中节点保留并获得加成（硬过滤 + boost 同时生效）', () => {
    const local = makeSource({
      characters: [seed, hit],
      relations: [
        { id: 'r-hit', source: seed, target: hit, code: 'camp_nemesis', group: 'camp' }
      ],
      tags: { [hit]: ['权谋'] }
    });
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['权谋'], mode: 'all', protect_hard_neighbors: false }
    });
    const outcome = applyTagFilter({
      source: local,
      draft: buildDraft(local, request),
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    expect(outcome.draft.node_ids).toEqual([seed, hit]);
    expect(outcome.tag_hits).toEqual([{ character_id: hit, tags: ['权谋'] }]);
    // P1 3000 + 权重 10 + 焦点 5 + (0+50)×0.5
    expect(outcome.draft.edges[0]?.score).toBe(3040);
  });
});

describe('applyTagFilter · 稳定', () => {
  it('重复调用结果一致（D13）', () => {
    const seed = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const source = makeSource({
      characters: [seed, first, second],
      relations: [
        { id: 'r1', source: seed, target: first, code: 'emotion_lover', group: 'emotion' },
        { id: 'r2', source: seed, target: second, code: 'emotion_lover', group: 'emotion' }
      ],
      tags: { [first]: ['权谋'], [second]: ['权谋'] }
    });
    const request = subgraphRequestSchema.parse({
      task_type: 'scene_write',
      focus_character_ids: [seed],
      tag_filter: { tags: ['权谋'] }
    });
    const draft = buildDraft(source, request);
    const left = applyTagFilter({
      source,
      draft,
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    const right = applyTagFilter({
      source,
      draft,
      filter: request.tag_filter,
      focusCharacterIds: request.focus_character_ids
    });
    expect(right).toEqual(left);
  });
});
