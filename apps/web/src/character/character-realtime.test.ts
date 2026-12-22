import { describe, expect, it } from 'vitest';
import type { CharacterBoardResponse, CharacterRelation, CharacterRelationType } from '@storyforge/contracts';
import type { CharacterBoardData } from './character-state';
import {
  characterBoardSignature,
  characterBoardVersion,
  diffCharacterBoard,
  mergeBoardSnapshot,
  toGraphChangeEvents
} from './character-realtime';

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';

function uid(seed: number): string {
  return `00000000-0000-4000-8000-${seed.toString(16).padStart(12, '0')}`;
}

type BoardCharacter = CharacterBoardResponse['characters'][number];
type BoardRelation = CharacterRelation;
type BoardRelationType = CharacterRelationType;

function character(seed: number, overrides: Partial<BoardCharacter> = {}): BoardCharacter {
  return {
    id: uid(seed),
    name: `角色${seed}`,
    status: 'active',
    avatar_asset_id: null,
    six_dim: {
      country_region: '中原',
      faith: '道家',
      faction: '正派',
      race: '汉人',
      occupation: '侠客',
      age_band: '青年'
    },
    ...overrides
  };
}

function relation(seed: number, sourceId: string, targetId: string, typeId = uid(2000), overrides: Partial<BoardRelation> = {}): BoardRelation {
  return {
    id: uid(1000 + seed),
    work_id: workId,
    source_id: sourceId,
    target_id: targetId,
    type_id: typeId,
    directed: true,
    label: `关系${seed}`,
    reverse_label: null,
    color: '#3b82f6',
    line_style: 'solid',
    tag: `标签${seed}`,
    origin: 'manual',
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
    ...overrides
  };
}

function relationType(seed: number, overrides: Partial<BoardRelationType> = {}): BoardRelationType {
  return {
    id: uid(2000 + seed),
    work_id: workId,
    code: `code_${seed}`,
    label: `类型${seed}`,
    group_key: 'camp',
    group_label: '阵营',
    directed: false,
    reverse_label: null,
    is_builtin: true,
    is_disabled: false,
    sort_order: seed,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
    ...overrides
  };
}

function board(
  characters: BoardCharacter[],
  relations: BoardRelation[] = [],
  relationTypes: BoardRelationType[] = [],
  layout: CharacterBoardData['layout'] = []
): CharacterBoardData {
  return {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters,
    relations,
    relation_types: relationTypes,
    layout
  };
}

describe('角色版图实时更新 · 签名与幂等', () => {
  it('内容相同的快照签名与版本一致，重复合并返回原引用', () => {
    const a = character(1);
    const b = character(2);
    const first = board([a, b], [relation(1, a.id, b.id)]);
    const second = board([character(1), character(2)], [relation(1, a.id, b.id)]);

    expect(characterBoardSignature(first)).toBe(characterBoardSignature(second));
    expect(characterBoardVersion(characterBoardSignature(first))).toBe(characterBoardVersion(characterBoardSignature(second)));

    const { board: merged, diff } = mergeBoardSnapshot(first, second);
    expect(diff.changed).toBe(false);
    expect(merged).toBe(first);
  });

  it('名称变化使版本前进，并产生 alias_change 事件', () => {
    const before = board([character(1, { name: '旧名' })]);
    const after = board([character(1, { name: '新名' })]);
    expect(characterBoardSignature(before)).not.toBe(characterBoardSignature(after));

    const diff = diffCharacterBoard(before, after);
    expect(diff.renamedCharacterIds).toEqual([character(1).id]);
    expect(toGraphChangeEvents(diff, workId)).toEqual([
      { type: 'alias_change', characterId: character(1).id, workId }
    ]);
  });
});

describe('角色版图实时更新 · 增量合并', () => {
  it('新增节点/边只追加，未变化节点保留原对象引用', () => {
    const a = character(1);
    const b = character(2);
    const prev = board([a, b], [relation(1, a.id, b.id)]);

    const c = character(3);
    const next = board([a, b, c], [relation(1, a.id, b.id), relation(2, b.id, c.id)]);
    const { board: merged, diff } = mergeBoardSnapshot(prev, next);

    expect(diff.changed).toBe(true);
    expect(diff.addedCharacterIds).toEqual([c.id]);
    expect(diff.addedRelations.map((item) => item.id)).toEqual([relation(2, b.id, c.id).id]);
    expect(merged.characters).toHaveLength(3);
    expect(merged.characters[0]).toBe(prev.characters[0]);
    expect(merged.characters[1]).toBe(prev.characters[1]);
    expect(merged.characters[2]).toBe(c);
    expect(merged.relations[0]).toBe(prev.relations[0]);
    expect(toGraphChangeEvents(diff, workId)).toEqual([
      { type: 'node_upsert', characterId: c.id, workId },
      { type: 'edge_upsert', characterId: b.id, workId }
    ]);
  });

  it('删除节点/边只移除自身，其余节点坐标与引用不重排', () => {
    const a = character(1);
    const b = character(2);
    const layout: CharacterBoardData['layout'] = [
      { character_id: a.id, x: 40, y: 40, arranged: true, sort_index: 0 },
      { character_id: b.id, x: 260, y: 40, arranged: true, sort_index: 1 }
    ];
    const prev = board([a, b], [relation(1, a.id, b.id)], [], layout);
    const next = board([a], [], [], [{ ...layout[0]! }]);
    const { board: merged, diff } = mergeBoardSnapshot(prev, next);

    expect(diff.removedCharacterIds).toEqual([b.id]);
    expect(diff.removedRelations.map((item) => item.id)).toEqual([relation(1, a.id, b.id).id]);
    expect(merged.characters).toEqual([a]);
    expect(merged.layout).toEqual([layout[0]]);
    expect(merged.layout[0]).toBe(prev.layout[0]);
    expect(toGraphChangeEvents(diff, workId)).toEqual([
      { type: 'node_remove', characterId: b.id, workId },
      { type: 'edge_upsert', characterId: a.id, workId }
    ]);
  });

  it('关系类型变化触发 edge_rebuild；仅布局变化不发领域事件', () => {
    const a = character(1);
    const b = character(2);
    const type = relationType(1);
    const prev = board([a, b], [relation(1, a.id, b.id, type.id)], [type]);
    const nextTypes = board([a, b], [relation(1, a.id, b.id, type.id)], [relationType(1, { label: '新类型名' })]);
    const typesDiff = diffCharacterBoard(prev, nextTypes);
    expect(typesDiff.typesChanged).toBe(true);
    expect(toGraphChangeEvents(typesDiff, workId)).toEqual([{ type: 'edge_rebuild', workId }]);

    const movedLayout = board([a, b], prev.relations, prev.relation_types, [
      { character_id: a.id, x: 300, y: 300, arranged: true, sort_index: 0 }
    ]);
    const layoutDiff = diffCharacterBoard(prev, movedLayout);
    expect(layoutDiff.changed).toBe(true);
    expect(layoutDiff.layoutChanged).toBe(true);
    expect(toGraphChangeEvents(layoutDiff, workId)).toEqual([]);
  });

  it('同一快照连续合并两次结果稳定（重复事件幂等）', () => {
    const a = character(1);
    const prev = board([a]);
    const next = board([a, character(2)], [relation(1, a.id, character(2).id)]);
    const first = mergeBoardSnapshot(prev, next);
    const second = mergeBoardSnapshot(first.board, next);
    expect(second.diff.changed).toBe(false);
    expect(second.board).toBe(first.board);
    expect(second.board.characters).toHaveLength(2);
    expect(second.board.relations).toHaveLength(1);
  });
});
