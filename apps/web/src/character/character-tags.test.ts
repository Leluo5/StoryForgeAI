import { describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { EMPTY_CHARACTER_TAG_INDEX, loadCharacterTagIndex } from './character-tags';

const workId = '11111111-1111-4111-8111-111111111111';
const characterA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const characterB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const characterC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const board: CharacterBoardResponse['characters'] = [
  { id: characterA, name: '林墨', status: 'active', avatar_asset_id: null, six_dim: { country_region: null, faith: null, faction: null, race: null, occupation: null, age_band: null } },
  { id: characterB, name: '沈星河', status: 'active', avatar_asset_id: null, six_dim: { country_region: null, faith: null, faction: null, race: null, occupation: null, age_band: null } }
];

function listClient(items: unknown[]): CharacterClient {
  return {
    listCharacters: vi.fn(async () => ({ items, next_cursor: null }))
  } as unknown as CharacterClient;
}

function knowledgeStub(byScope: Record<string, unknown[]>) {
  return {
    listEntries: vi.fn(async (query: { scope: string }) => ({
      items: byScope[query.scope] ?? [],
      total: (byScope[query.scope] ?? []).length,
      next_cursor: null
    }))
  };
}

describe('loadCharacterTagIndex', () => {
  it('按 profile_source.source_character_id 关联知识库标签，并只保留版图成员', async () => {
    const client = listClient([
      { id: characterA, profile_source: { source_character_id: 'e1' } },
      { id: characterB },
      { id: characterC, profile_source: { source_character_id: 'e3' } }
    ]);
    const knowledge = knowledgeStub({
      global: [{ id: 'e1', entry_type: 'character', tags: ['权谋', '主角', '主角'] }],
      work: [{ id: 'e3', entry_type: 'character', tags: ['配角'] }]
    });

    const index = await loadCharacterTagIndex(workId, board, {
      client,
      knowledge: knowledge as never
    });

    expect(index.byCharacter).toEqual({ [characterA]: ['主角', '权谋'] });
    expect(index.tags).toEqual(['主角', '权谋']);
    expect(knowledge.listEntries).toHaveBeenCalledWith(expect.objectContaining({ scope: 'global', types: ['character'] }));
    expect(knowledge.listEntries).toHaveBeenCalledWith(expect.objectContaining({ scope: 'work', work_id: workId }));
  });

  it('无 linked 档案时直接返回空索引（不再打知识库）', async () => {
    const client = listClient([{ id: characterA }, { id: characterB }]);
    const knowledge = knowledgeStub({});
    const index = await loadCharacterTagIndex(workId, board, { client, knowledge: knowledge as never });
    expect(index).toEqual(EMPTY_CHARACTER_TAG_INDEX);
    expect(knowledge.listEntries).not.toHaveBeenCalled();
  });

  it('知识库请求失败时降级为空，不影响版图', async () => {
    const client = listClient([{ id: characterA, profile_source: { source_character_id: 'e1' } }]);
    const knowledge = { listEntries: vi.fn(async () => { throw new Error('403'); }) };
    const index = await loadCharacterTagIndex(workId, board, { client, knowledge: knowledge as never });
    expect(index).toEqual(EMPTY_CHARACTER_TAG_INDEX);
  });

  it('客户端不支持角色列表时安全降级', async () => {
    const index = await loadCharacterTagIndex(workId, board, { client: {} as CharacterClient });
    expect(index).toEqual(EMPTY_CHARACTER_TAG_INDEX);
  });
});
