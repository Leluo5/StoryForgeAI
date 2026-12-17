// W22 选区菜单 P1/P2 · 实体索引服务测试（真实 PostgreSQL）
// 覆盖：角色索引（active 过滤 / 别名 / 最近出场按章节序）、设定词索引（知识条目 + 设定集合并 /
//   私有条目隔离 / 标签）、阈值下发、服务端缓存（30s TTL 内不重查）、跨作者 404。

import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { WorkService } from '../writing/work.service';
import { SelectionIndexService } from './selection-index.service';

interface InsertCharacterOptions {
  status?: 'active' | 'archived' | 'merged';
  identity?: string | null;
  archivedAt?: string | null;
  mergedInto?: string | null;
}

describe('SelectionIndexService（真实 PostgreSQL）', () => {
  let fixture: WritingFixture;
  let service: SelectionIndexService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    service = new SelectionIndexService(fixture.dataSource);
    service.clearCache();
  });

  afterEach(async () => {
    service.clearCache();
    await destroyWritingFixture(fixture);
  });

  async function createChapter(position: number, title: string): Promise<string> {
    const id = randomUUID();
    const rows = await fixture.dataSource.query(
      'SELECT document, content_hash FROM chapters WHERE id = $1',
      [fixture.chapterId]
    );
    await fixture.dataSource.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, fixture.workId, fixture.volumeId, title, position, rows[0].document, rows[0].content_hash]
    );
    return id;
  }

  async function createCharacter(name: string, options: InsertCharacterOptions = {}): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO characters
        (id, work_id, name, name_key, identity, status, archived_at, merged_into_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        fixture.workId,
        name,
        name.toLowerCase(),
        options.identity ?? null,
        options.status ?? 'active',
        options.archivedAt ?? null,
        options.mergedInto ?? null
      ]
    );
    return id;
  }

  async function addAlias(characterId: string, alias: string): Promise<void> {
    await fixture.dataSource.query(
      `INSERT INTO character_aliases (id, work_id, character_id, alias, alias_key)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), fixture.workId, characterId, alias, alias.toLowerCase()]
    );
  }

  async function addAppearance(chapterId: string, characterId: string): Promise<void> {
    await fixture.dataSource.query(
      `INSERT INTO chapter_character_appearances (id, work_id, chapter_id, character_id, source, confidence)
       VALUES ($1, $2, $3, $4, 'manual', 1)`,
      [randomUUID(), fixture.workId, chapterId, characterId]
    );
  }

  async function createEntry(input: {
    type: string;
    title: string;
    scope?: 'work' | 'global';
    visibility?: 'global' | 'work';
    homeWorkId?: string | null;
  }): Promise<string> {
    const id = randomUUID();
    const scope = input.scope ?? 'work';
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entries
        (id, owner_id, library_scope, work_id, visibility, home_work_id, entry_type, type_source,
         title, title_key, original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', $8, $9, $10, $11, $10, 'ready')`,
      [
        id,
        fixture.authorId,
        scope,
        scope === 'work' ? fixture.workId : null,
        input.visibility ?? 'global',
        input.homeWorkId ?? null,
        input.type,
        input.title,
        input.title.toLowerCase(),
        input.title,
        randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)
      ]
    );
    return id;
  }

  async function addTag(entryId: string, name: string): Promise<void> {
    const tagId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO knowledge_tags (id, owner_id, scope, work_id, slug, name, category, status)
       VALUES ($1, $2, 'author', NULL, $3, $4, 'custom', 'active')`,
      [tagId, fixture.authorId, name.toLowerCase(), name]
    );
    await fixture.dataSource.query(
      'INSERT INTO knowledge_entry_tags (entry_id, tag_id) VALUES ($1, $2)',
      [entryId, tagId]
    );
  }

  it('角色索引：只含 active 角色，别名去重，最近出场按章节序取最大', async () => {
    const firstChapter = fixture.chapterId;
    const secondChapter = await createChapter(1, '第二章 雪夜');
    const hero = await createCharacter('林晚', { identity: '主角' });
    await addAlias(hero, '晚晚');
    const elder = await createCharacter('贺兰策');
    // 先出现的章节记录反而更晚插入，确保按章序而非插入时间取最近
    await addAppearance(secondChapter, hero);
    await addAppearance(firstChapter, hero);
    await addAppearance(firstChapter, elder);

    const archived = await createCharacter('旧角色', { status: 'archived', archivedAt: new Date().toISOString() });
    const merged = await createCharacter('别名角色', { status: 'merged', mergedInto: hero });
    void archived;
    void merged;

    const result = await service.characterIndex(fixture.authorId, fixture.workId);

    expect(result.work_id).toBe(fixture.workId);
    expect(result.thresholds).toEqual({ semantic: 0.6, name: 0.7 });
    expect(result.characters.map((item) => item.name).sort()).toEqual(['林晚', '贺兰策']);
    const heroEntry = result.characters.find((item) => item.id === hero)!;
    expect(heroEntry.identity).toBe('主角');
    expect(heroEntry.aliases).toEqual(['晚晚']);
    expect(heroEntry.last_appearance).toMatchObject({
      chapter_id: secondChapter,
      chapter_title: '第二章 雪夜'
    });
    expect(heroEntry.last_appearance!.chapter_position).toBeGreaterThan(
      result.characters.find((item) => item.id === elder)!.last_appearance!.chapter_position
    );
    // 无出场记录：最近出场为 null，不臆造数据
    const elderEntry = result.characters.find((item) => item.id === elder)!;
    expect(elderEntry.last_appearance).not.toBeNull();
    const noAppearance = await createCharacter('无出场');
    service.clearCache();
    const again = await service.characterIndex(fixture.authorId, fixture.workId);
    expect(again.characters.find((item) => item.id === noAppearance)!.last_appearance).toBeNull();
  });

  it('设定词索引：设定集与其它条目合并、标签合并、作品私有条目只对归属作品可见', async () => {
    const setting = await createEntry({ type: 'setting', title: '灵力体系' });
    await addTag(setting, '世界观');
    await createEntry({ type: 'article', title: '宗门志', scope: 'global' });

    const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '别人的作品',
      description: ''
    });
    await createEntry({
      type: 'setting',
      title: '异世界私有设定',
      scope: 'global',
      visibility: 'work',
      homeWorkId: otherWork.work.id
    });

    const result = await service.knowledgeIndex(fixture.authorId, fixture.workId);

    expect(result.entries.map((entry) => entry.title).sort()).toEqual(['宗门志', '灵力体系']);
    const settingEntry = result.entries.find((entry) => entry.id === setting)!;
    expect(settingEntry.entry_type).toBe('setting');
    expect(settingEntry.tags).toEqual(['世界观']);
    expect(settingEntry.library_scope).toBe('work');
    expect(result.entries.find((entry) => entry.title === '宗门志')!.library_scope).toBe('global');
    expect(result.thresholds).toEqual({ semantic: 0.6, name: 0.7 });
  });

  it('服务端缓存：TTL 内不重查，清缓存后读到新数据（前端只需按 version 覆盖本地兜底）', async () => {
    const character = await createCharacter('缓存角色');
    const first = await service.characterIndex(fixture.authorId, fixture.workId);
    expect(first.characters.map((item) => item.id)).toEqual([character]);
    const versionBefore = first.version;

    await fixture.dataSource.query(
      `UPDATE characters SET name = '缓存角色改名', updated_at = now() + interval '1 second' WHERE id = $1`,
      [character]
    );
    const cached = await service.characterIndex(fixture.authorId, fixture.workId);
    expect(cached.characters[0]!.name).toBe('缓存角色');

    service.clearCache();
    const fresh = await service.characterIndex(fixture.authorId, fixture.workId);
    expect(fresh.characters[0]!.name).toBe('缓存角色改名');
    expect(Number(fresh.version)).toBeGreaterThan(Number(versionBefore));
  });

  it('跨作者访问作品索引返回 404，不泄露存在性', async () => {
    await expect(service.characterIndex(fixture.otherAuthorId, fixture.workId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.knowledgeIndex(fixture.otherAuthorId, fixture.workId)).rejects.toBeInstanceOf(NotFoundException);
  });
});
