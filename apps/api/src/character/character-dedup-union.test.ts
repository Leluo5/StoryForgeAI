import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { CharacterService } from './character.service';
import { env } from '../config/env';

let fixture: WritingFixture;
let service: CharacterService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new CharacterService(fixture.dataSource, { record: vi.fn() } as never);
});

afterEach(() => destroyWritingFixture(fixture));

// 翻转开关必须 try/finally 恢复原值（isolate:false 单进程共享 env）
async function withLinking(enabled: boolean, run: () => Promise<void>): Promise<void> {
  const original = env.CHARACTER_PROFILE_LINKING;
  try {
    env.CHARACTER_PROFILE_LINKING = enabled;
    await run();
  } finally {
    env.CHARACTER_PROFILE_LINKING = original;
  }
}

async function createGlobalEntry(structured: Record<string, unknown>): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const entry = await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'character',
      type_source: 'manual',
      title: '全局档案',
      title_key: randomUUID(),
      original_text: '原始素材',
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
      search_text: '',
      structured,
      structure_status: 'ready',
      deleted_at: null,
      origin: 'manual',
      version: 1
    })
  );
  return entry.id;
}

async function linkCharacter(characterId: string, entryId: string): Promise<void> {
  await fixture.dataSource.getRepository(CharacterEntity).update(
    { id: characterId },
    { profile_mode: 'linked', source_character_id: entryId, profile_linked_at: new Date() }
  );
}

describe('T05 车道A · findDuplicates linked 别名并集', () => {
  it('开关开：linked 角色全局 structured.aliases 与另一角色作品别名并集命中 → alias 分组', async () => {
    await withLinking(true, async () => {
      const entryId = await createGlobalEntry({ name: '林砚', aliases: ['阿离'] });
      const linkedChar = await service.create(fixture.authorId, fixture.workId, { name: '林砚' });
      await linkCharacter(linkedChar.id, entryId);
      const other = await service.create(fixture.authorId, fixture.workId, {
        name: '路人甲',
        aliases: ['阿离']
      });

      const groups = await service.findDuplicates(fixture.authorId, fixture.workId);
      const aliasGroup = groups.find((g) => g.matched_on === 'alias');
      expect(aliasGroup).toBeDefined();
      expect(new Set(aliasGroup!.character_ids)).toEqual(new Set([linkedChar.id, other.id]));
    });
  });

  it('开关开：两个 linked 角色仅凭全局别名相同即可分组', async () => {
    await withLinking(true, async () => {
      const entryA = await createGlobalEntry({ name: '甲', aliases: ['阿离'] });
      const entryB = await createGlobalEntry({ name: '乙', aliases: ['阿离'] });
      const charA = await service.create(fixture.authorId, fixture.workId, { name: '林砚' });
      const charB = await service.create(fixture.authorId, fixture.workId, { name: '江离' });
      await linkCharacter(charA.id, entryA);
      await linkCharacter(charB.id, entryB);

      const groups = await service.findDuplicates(fixture.authorId, fixture.workId);
      const aliasGroup = groups.find((g) => g.matched_on === 'alias');
      expect(aliasGroup).toBeDefined();
      expect(new Set(aliasGroup!.character_ids)).toEqual(new Set([charA.id, charB.id]));
    });
  });

  it('开关关闭：全局别名不参与，行为回到现状（回归）', async () => {
    await withLinking(false, async () => {
      const entryId = await createGlobalEntry({ name: '林砚', aliases: ['阿离'] });
      const linkedChar = await service.create(fixture.authorId, fixture.workId, { name: '林砚' });
      await linkCharacter(linkedChar.id, entryId);
      await service.create(fixture.authorId, fixture.workId, {
        name: '路人甲',
        aliases: ['阿离']
      });

      const groups = await service.findDuplicates(fixture.authorId, fixture.workId);
      expect(groups.find((g) => g.matched_on === 'alias')).toBeUndefined();
    });
  });

  it('开关开：linked 角色按合并后的 name（=characters.name）现算 name_key 参与名称分组', async () => {
    await withLinking(true, async () => {
      const entryId = await createGlobalEntry({ name: '江离' });
      const linkedChar = await service.create(fixture.authorId, fixture.workId, { name: '江离' });
      await linkCharacter(linkedChar.id, entryId);
      const plainChar = await service.create(fixture.authorId, fixture.workId, { name: '江 - 离' });

      const groups = await service.findDuplicates(fixture.authorId, fixture.workId);
      const nameGroup = groups.find((g) => g.matched_on === 'name');
      expect(nameGroup).toBeDefined();
      expect(new Set(nameGroup!.character_ids)).toEqual(new Set([linkedChar.id, plainChar.id]));
    });
  });
});
