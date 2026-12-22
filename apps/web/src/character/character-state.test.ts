import { describe, expect, it } from 'vitest';
import type { CharacterBoardResponse } from '@storyforge/contracts';
import {
  apiErrorCode,
  characterErrorMessage,
  filterCharacters,
  findLayoutEntry,
  fromViewFilters,
  hasArranged,
  isApiConflict,
  normalizeViewFilters,
  toBoardData,
  toViewFilters,
  viewFiltersEqual,
  withoutTagFilters
} from './character-state';
import type { CharacterFilters, CharacterLayoutPosition } from './character-state';
import { ApiError } from '../api/client';

const characterIdA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const characterIdB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const characterIdC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const baseCharacters: CharacterBoardResponse['characters'] = [
  { id: characterIdA, name: '林墨', status: 'active', avatar_asset_id: null, six_dim: { country_region: '中原', faith: '道家', faction: '正派', race: '汉人', occupation: '侠客', age_band: '青年' } },
  { id: characterIdB, name: '沈星河', status: 'active', avatar_asset_id: null, six_dim: { country_region: '江南', faith: null, faction: '邪派', race: '汉人', occupation: null, age_band: '青年' } },
  { id: characterIdC, name: '老鬼', status: 'archived', avatar_asset_id: null, six_dim: { country_region: null, faith: '佛家', faction: null, race: null, occupation: '和尚', age_band: '老年' } }
];

describe('filterCharacters', () => {
  it('returns all when filters are empty', () => {
    expect(filterCharacters(baseCharacters, {})).toHaveLength(3);
  });
  it('matches keyword against name and six_dim fields', () => {
    expect(filterCharacters(baseCharacters, { keyword: '墨' }).map((c) => c.id)).toEqual([characterIdA]);
    expect(filterCharacters(baseCharacters, { keyword: '老' }).map((c) => c.id)).toEqual([characterIdC]);
    expect(filterCharacters(baseCharacters, { keyword: '   ' })).toHaveLength(3);
    expect(filterCharacters(baseCharacters, { keyword: '不存在' })).toHaveLength(0);
  });
  it('filters by six dims', () => {
    expect(filterCharacters(baseCharacters, { faction: '正派' }).map((c) => c.id)).toEqual([characterIdA]);
    expect(filterCharacters(baseCharacters, { age_band: '青年' })).toHaveLength(2);
    expect(filterCharacters(baseCharacters, { country_region: '中原', occupation: '侠客' }).map((c) => c.id)).toEqual([characterIdA]);
  });
  it('treats null as match-empty-value vs undefined as no-filter', () => {
    expect(filterCharacters(baseCharacters, {} as CharacterFilters)).toHaveLength(3);
    expect(filterCharacters(baseCharacters, { country_region: null })).toHaveLength(1);
  });
});

describe('toViewFilters / toBoardData', () => {
  it('serializes only non-undefined filter keys', () => {
    const result = toViewFilters({ keyword: '墨', faction: '正派', faith: null });
    expect(result).toEqual({ keyword: '墨', faction: '正派', faith: null });
    expect(Object.keys(result)).not.toContain('age_band');
  });
  it('wraps board response into local data shape', () => {
    const board = (chars: CharacterBoardResponse['characters']): CharacterBoardResponse => ({
      view: { id: 'view-1', name: '默认视图', filters: {}, version: 1, is_default: true },
      characters: chars, relations: [], relation_types: [], layout: []
    });
    const data = toBoardData(board(baseCharacters));
    expect(data.characters).toHaveLength(3);
    expect(data.view.name).toBe('默认视图');
  });
});

describe('layout helpers', () => {
  const layout: CharacterLayoutPosition[] = [
    { character_id: characterIdA, x: 100, y: 200, arranged: true, sort_index: 0 },
    { character_id: characterIdB, x: null, y: null, arranged: false, sort_index: 1 },
    { character_id: characterIdC, x: 300, y: 400, arranged: true, sort_index: 2 }
  ];
  it('finds entry by character id', () => {
    const found = findLayoutEntry(layout, characterIdB);
    expect(found).toMatchObject({ arranged: false, x: null });
    expect(findLayoutEntry(layout, 'missing')).toBeNull();
  });
  it('detects whether any entry has been arranged', () => {
    expect(hasArranged(layout)).toBe(true);
    expect(hasArranged([{ character_id: characterIdB, x: null, y: null, arranged: false, sort_index: 0 }])).toBe(false);
    expect(hasArranged([])).toBe(false);
  });
});

describe('filterCharacters · 标签过滤（卷 S2 §六）', () => {
  const tagsByCharacter = {
    [characterIdA]: ['主角', '权谋'],
    [characterIdB]: ['配角'],
    [characterIdC]: ['反派']
  };
  const hardTypeId = 'tttttttt-tttt-4ttt-8ttt-tttttttttttt';
  const softTypeId = 'ssssssss-ssss-4sss-8sss-ssssssssssss';
  const context = {
    tagsByCharacter,
    relations: [
      { source_id: characterIdA, target_id: characterIdB, type_id: hardTypeId },
      { source_id: characterIdA, target_id: characterIdC, type_id: softTypeId }
    ],
    relationTypes: [
      { id: hardTypeId, code: 'kinship_sibling' },
      { id: softTypeId, code: 'other_acquaintance' }
    ]
  };

  it('any：命中任一标签', () => {
    const ids = filterCharacters(baseCharacters, { tags: ['主角', '反派'], protect_hard_neighbors: false }, context).map((c) => c.id);
    expect(ids).toEqual([characterIdA, characterIdC]);
  });

  it('all：需包含全部标签', () => {
    expect(filterCharacters(baseCharacters, { tags: ['主角', '权谋'], tag_mode: 'all', protect_hard_neighbors: false }, context).map((c) => c.id))
      .toEqual([characterIdA]);
    expect(filterCharacters(baseCharacters, { tags: ['主角', '反派'], tag_mode: 'all', protect_hard_neighbors: false }, context)).toHaveLength(0);
  });

  it('默认保留硬关系一跳邻居，关闭保护后仅剩命中节点', () => {
    expect(filterCharacters(baseCharacters, { tags: ['主角'] }, context).map((c) => c.id))
      .toEqual([characterIdA, characterIdB]);
    expect(filterCharacters(baseCharacters, { tags: ['主角'], protect_hard_neighbors: false }, context).map((c) => c.id))
      .toEqual([characterIdA]);
  });

  it('标签与六维筛选取交集', () => {
    expect(filterCharacters(baseCharacters, { tags: ['主角'], faction: '邪派', protect_hard_neighbors: false }, context)).toHaveLength(0);
  });

  it('未选标签时不参与过滤', () => {
    expect(filterCharacters(baseCharacters, { tags: [] }, context)).toHaveLength(3);
  });
});

describe('characterErrorMessage', () => {
  it('translates 409 VERSION_CONFLICT to actionable Chinese', () => {
    expect(characterErrorMessage(new ApiError(409, 'CHARACTER_VERSION_CONFLICT', 'c', {}, 'r1'))).toContain('刷新');
  });
  it('falls back to server message or generic wording', () => {
    expect(characterErrorMessage(new ApiError(500, 'UNKNOWN', 'boom', {}, 'r1'))).toBe('boom');
    expect(characterErrorMessage(new Error('网络'))).toBe('网络');
    expect(characterErrorMessage(null)).toBe('角色操作失败');
  });
  it('maps documented character error codes', () => {
    const codes = [
      'CHARACTER_DEFAULT_VIEW_LOCKED',
      'CHARACTER_RELATION_SELF',
      'CHARACTER_RELATION_EXISTS',
      'CHARACTER_RELATION_TYPE_IN_USE',
      'CHARACTER_ARCHIVE_SCAN_RUNNING',
      'AI_TOOL_DISABLED'
    ];
    for (const code of codes) {
      const msg = characterErrorMessage(new ApiError(409, code, '', {}, 'r1'));
      expect(msg).not.toBe('角色操作失败');
      expect(msg.length).toBeGreaterThan(0);
    }
  });

  it('视图业务码优先取 details.code（后端把业务码放在 details）', () => {
    const conflict = new ApiError(409, 'CONFLICT', '版本冲突', { code: 'VIEW_VERSION_CONFLICT' }, 'r1');
    expect(apiErrorCode(conflict)).toBe('VIEW_VERSION_CONFLICT');
    expect(characterErrorMessage(conflict)).toContain('重试');
    const undeletable = new ApiError(409, 'CONFLICT', '默认视图不可删除', { code: 'VIEW_DEFAULT_UNDELETABLE' }, 'r1');
    expect(characterErrorMessage(undeletable)).toBe('默认视图不可删除');
    expect(isApiConflict(conflict)).toBe(true);
    expect(isApiConflict(new ApiError(500, 'UNKNOWN', 'boom', {}, 'r1'))).toBe(false);
  });
});

describe('视图筛选归一化与回填（T2.3）', () => {
  it('normalizeViewFilters 去掉空关键词与 undefined，保留显式 null', () => {
    expect(normalizeViewFilters({ keyword: '  ', faction: null, faith: undefined })).toEqual({ faction: null });
    expect(normalizeViewFilters({ keyword: ' 林 ', faction: '正派' })).toEqual({ keyword: '林', faction: '正派' });
  });

  it('viewFiltersEqual 区分「未填写(null)」与「不筛选(undefined)」', () => {
    expect(viewFiltersEqual({}, { country_region: undefined })).toBe(true);
    expect(viewFiltersEqual({ keyword: '' }, {})).toBe(true);
    expect(viewFiltersEqual({ country_region: null }, {})).toBe(false);
    expect(viewFiltersEqual({ country_region: null }, { country_region: null })).toBe(true);
    expect(viewFiltersEqual({ keyword: '林' }, { keyword: '林 ' })).toBe(true);
    expect(viewFiltersEqual({ keyword: '林' }, { keyword: '沈' })).toBe(false);
  });

  it('fromViewFilters 回填关键词与六维，保留仅渲染的标签状态', () => {
    const filters = fromViewFilters(
      { keyword: '林', faction: '正派', faith: null },
      { tags: ['主角'], tag_mode: 'all', protect_hard_neighbors: false }
    );
    expect(filters).toMatchObject({
      keyword: '林',
      faction: '正派',
      faith: null,
      tags: ['主角'],
      tag_mode: 'all',
      protect_hard_neighbors: false
    });
    expect(fromViewFilters({})).toEqual({ keyword: '' });
  });

  it('withoutTagFilters 只保留关键词与六维（角色库没有标签索引）', () => {
    const scoped = withoutTagFilters({ keyword: '林', faction: '正派', tags: ['主角'], tag_mode: 'all', protect_hard_neighbors: false });
    expect(scoped).toEqual({ keyword: '林', faction: '正派' });
  });
});
