import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { subgraphRequestSchema } from '@storyforge/contracts';
import type { CharacterEntity } from '../../database/character.entity';
import { expandSubgraph, type SubgraphDraft } from './expander';
import { buildNodes, truncateDraft } from './graph-view';
import { selectSeeds } from './seed-selector';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';

// M3c-7 T06 节点视图与截断单测（纯函数，无数据库）
// 真源：技术方案 §5、任务规划 T06、门禁 G3
// 覆盖：合并视图覆盖顺序、未建档判定、标签上限、边截断与纯邻居移除、种子不删、稳定顺序。

function makeSource(config: {
  characters: Array<{ id: string; name?: string; identity?: string | null; personality?: string }>;
  relations?: Array<{ id: string; source: string; target: string; code: string; group: string; label?: string }>;
  tags?: Record<string, string[]>;
  profiles?: Record<string, Record<string, unknown>>;
}): SubgraphSourceData {
  const characters = config.characters.map(
    (item) =>
      ({
        id: item.id,
        name: item.name ?? '角色',
        identity: item.identity ?? null,
        personality: item.personality ?? ''
      }) as CharacterEntity
  );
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
  const profiles = new Map(
    Object.entries(config.profiles ?? {}).map(([id, merged]) => [id, { profile_source: {}, merged }])
  ) as unknown as SubgraphSourceData['profiles'];

  return {
    work_id: randomUUID(),
    characters,
    characterById,
    profiles,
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

function draftOf(source: SubgraphSourceData): SubgraphDraft {
  const request = subgraphRequestSchema.parse({
    task_type: 'scene_write',
    focus_character_ids: [source.characters[0]?.id]
  });
  return expandSubgraph(source, request, selectSeeds(source, request));
}

describe('buildNodes · 节点视图', () => {
  it('合并视图覆盖作品列，标签≤20，种子与未建档判定正确', () => {
    const seed = randomUUID();
    const linked = randomUUID();
    const empty = randomUUID();
    const source = makeSource({
      characters: [
        { id: seed, name: '沈砚', identity: '青云宗首徒', personality: '冷静、护短' },
        { id: linked, name: '叶秋', identity: '作品列身份', personality: '作品列性格' },
        { id: empty, name: '无名' }
      ],
      relations: [
        { id: 'r1', source: seed, target: linked, code: 'emotion_lover', group: 'emotion' },
        { id: 'r2', source: seed, target: empty, code: 'camp_nemesis', group: 'camp' }
      ],
      tags: {
        [linked]: Array.from({ length: 25 }, (_, index) => `标签${index}`)
      },
      profiles: {
        [linked]: {
          name: '叶秋',
          identity: '全局身份',
          personality: '全局性格',
          speech_style: '慢条斯理'
        }
      }
    });

    const nodes = buildNodes({ source, draft: draftOf(source) });
    expect(nodes.map((node) => node.character_id)).toEqual([seed, linked, empty]);

    const seedNode = nodes[0];
    expect(seedNode).toMatchObject({ name: '沈砚', identity: '青云宗首徒', is_seed: true, profile_missing: false });

    const linkedNode = nodes[1];
    expect(linkedNode).toMatchObject({
      identity: '全局身份',
      personality: '全局性格',
      speech_style: '慢条斯理',
      is_seed: false,
      profile_missing: false
    });
    expect(linkedNode?.tags).toHaveLength(20);

    const emptyNode = nodes[2];
    expect(emptyNode).toMatchObject({
      identity: null,
      personality: '',
      speech_style: null,
      tags: [],
      profile_missing: true
    });
  });
});

describe('truncateDraft · 截断', () => {
  it('超出 maxEdges 时按排序截边，并移除只由被截断边引入的纯邻居', () => {
    const seed = randomUUID();
    const strong = randomUUID();
    const weak = randomUUID();
    const source = makeSource({
      characters: [{ id: seed }, { id: strong }, { id: weak }],
      relations: [
        { id: 'r-strong', source: seed, target: strong, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-weak', source: seed, target: weak, code: 'camp_nemesis', group: 'camp' }
      ]
    });
    const draft = draftOf(source);
    expect(draft.node_ids).toEqual([seed, strong, weak]);

    const outcome = truncateDraft({ draft, maxEdges: 1 });
    expect(outcome.draft.edges.map((edge) => edge.id)).toEqual(['r-strong']);
    expect(outcome.draft.node_ids).toEqual([seed, strong]);
    expect(outcome.dropped_node_ids).toEqual([weak]);
    expect(outcome.dropped_edge_ids).toEqual(['r-weak']);
    expect(outcome.truncated).toBe(true);
  });

  it('未超限时原样返回（truncated=false），种子始终保留', () => {
    const seed = randomUUID();
    const other = randomUUID();
    const source = makeSource({
      characters: [{ id: seed }, { id: other }],
      relations: [{ id: 'r1', source: seed, target: other, code: 'kinship_sibling', group: 'kinship' }]
    });
    const draft = draftOf(source);

    const outcome = truncateDraft({ draft, maxNodes: 1 });
    expect(outcome.draft.node_ids).toEqual([seed]);
    expect(outcome.draft.edges).toEqual([]);
    expect(outcome.truncated).toBe(true);

    const untouched = truncateDraft({ draft });
    expect(untouched.draft).toEqual(draft);
    expect(untouched.truncated).toBe(false);
  });

  it('邻居超限时按标签加成优先保留（标签设计 §4.3）', () => {
    const seed = randomUUID();
    const boosted = randomUUID();
    const plain = randomUUID();
    const source = makeSource({
      characters: [{ id: seed }, { id: boosted }, { id: plain }],
      relations: [
        { id: 'r-boosted', source: seed, target: boosted, code: 'kinship_sibling', group: 'kinship' },
        { id: 'r-plain', source: seed, target: plain, code: 'camp_nemesis', group: 'camp' }
      ]
    });
    const draft = draftOf(source);

    const outcome = truncateDraft({
      draft,
      maxNodes: 2,
      nodeBoost: new Map([
        [boosted, 50],
        [plain, 0]
      ])
    });
    expect(outcome.draft.node_ids).toEqual([seed, boosted]);
    expect(outcome.draft.edges.map((edge) => edge.id)).toEqual(['r-boosted']);
  });
});
