import { describe, expect, it } from 'vitest';
import type { CharacterBoardResponse, CharacterRelation } from '@storyforge/contracts';
import { groupCharacterRelations, resolveEgoIds } from './character-graph';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function character(id: string, name: string): CharacterBoardResponse['characters'][number] {
  return {
    id,
    name,
    status: 'active',
    avatar_asset_id: null,
    six_dim: { country_region: null, faith: null, faction: null, race: null, occupation: null, age_band: null }
  };
}

function relation(
  seed: number,
  sourceId: string,
  targetId: string,
  overrides: Partial<CharacterRelation> = {}
): CharacterRelation {
  return {
    id: `00000000-0000-4000-8000-${seed.toString(16).padStart(12, '0')}`,
    work_id: '99999999-9999-4999-8999-999999999999',
    source_id: sourceId,
    target_id: targetId,
    type_id: `11111111-1111-4111-8111-${seed.toString(16).padStart(12, '0')}`,
    directed: true,
    label: `关系${seed}`,
    reverse_label: null,
    color: '#3b82f6',
    line_style: 'solid',
    tag: `标签${seed}`,
    origin: 'manual',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

const characters = [character(A, '甲'), character(B, '乙'), character(C, '丙'), character(D, '丁')];

describe('resolveEgoIds', () => {
  // 链：A—B—C，D 为无关系孤立节点
  const chain = [relation(1, A, B), relation(2, B, C)];

  it('1 跳默认：只含中心与直接邻居', () => {
    expect([...resolveEgoIds(characters, chain, A, 1)!].sort()).toEqual([A, B].sort());
  });

  it('2 跳封顶：沿链扩散到二级邻居', () => {
    expect([...resolveEgoIds(characters, chain, A, 2)!].sort()).toEqual([A, B, C].sort());
  });

  it('方向不敏感：反向边同样计入邻域', () => {
    const reversed = [relation(1, B, A), relation(2, C, B)];
    expect([...resolveEgoIds(characters, reversed, A, 2)!].sort()).toEqual([A, B, C].sort());
  });

  it('无关系节点：聚焦后只有自己', () => {
    expect([...resolveEgoIds(characters, chain, D, 2)!]).toEqual([D]);
  });

  it('未聚焦或中心不在可见集内返回 null（调用方退出聚焦）', () => {
    expect(resolveEgoIds(characters, chain, null, 1)).toBeNull();
    expect(resolveEgoIds([character(B, '乙')], chain, A, 1)).toBeNull();
  });

  it('只在传入的可见节点集内扩散：标签过滤后以交集为准', () => {
    // C 被标签过滤掉：B 仍然可见，但到 C 的边不再扩散
    expect([...resolveEgoIds([character(A, '甲'), character(B, '乙')], chain, A, 2)!].sort()).toEqual([A, B].sort());
  });

  it('忽略两端未全部可见的关系，不产生跨界邻域', () => {
    const filtered = [character(B, '乙')];
    expect([...resolveEgoIds(filtered, chain, B, 1)!]).toEqual([B]);
  });
});

describe('groupCharacterRelations', () => {
  const visible = new Set([A, B, C]);

  it('同一对节点的多条边（不同类型/方向）聚合为一条，计数为关系条数', () => {
    const relations = [
      relation(1, A, B, { tag: '师徒', color: '#ef4444', directed: true }),
      relation(2, B, A, { tag: '仇敌', color: '#f97316', directed: false }),
      relation(3, A, B, { tag: '盟友', color: '#22c55e', line_style: 'dashed' })
    ];
    const groups = groupCharacterRelations(relations, visible);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.relations).toHaveLength(3);
    expect(groups[0]!.relations.map((item) => item.tag)).toEqual(['师徒', '仇敌', '盟友']);
  });

  it('不同节点对各自成组，单条关系也保留分组', () => {
    const relations = [relation(1, A, B), relation(2, B, C)];
    const groups = groupCharacterRelations(relations, visible);
    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.relations.length === 1)).toBe(true);
  });

  it('两端并非都可见的关系不参与聚合', () => {
    const relations = [relation(1, A, D)];
    expect(groupCharacterRelations(relations, visible)).toHaveLength(0);
  });

  it('无关系节点不产生分组；分组 key 与输入顺序无关', () => {
    expect(groupCharacterRelations([], visible)).toHaveLength(0);
    const forward = groupCharacterRelations([relation(1, A, B)], visible)[0]!;
    const backward = groupCharacterRelations([relation(1, B, A)], visible)[0]!;
    expect(forward.key).toBe(backward.key);
  });
});
