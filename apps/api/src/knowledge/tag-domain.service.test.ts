// M3c-5 T03 标签分域服务 · 真实 PostgreSQL 集成测试
// 覆盖：分域校验、系统词表分类、同域合并去重、跨域/跨作品/跨作者拒绝、
//       source merged + merged_into_id、search_text 刷新、禁用/启用、搜索过滤与分页、使用计数。
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeTagsService } from './tags.service';
import { KnowledgeEntriesService } from './entries.service';
import { WorkService } from '../writing/work.service';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';

let fixture: WritingFixture;
let tags: KnowledgeTagsService;
let entries: KnowledgeEntriesService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  tags = new KnowledgeTagsService(fixture.dataSource);
  entries = new KnowledgeEntriesService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

let seq = 0;
async function makeEntry(title: string, tagsInput: string[] = []): Promise<string> {
  seq += 1;
  const res = await entries.createEntry(fixture.authorId, {
    scope: 'global',
    title,
    text: `${title}-正文-${seq}-唯一的测试内容用于避免 content_hash 冲突。`,
    tags: tagsInput
  });
  return res.id;
}

async function makeSecondWork(): Promise<string> {
  const created = await new WorkService(fixture.dataSource).create(fixture.authorId, {
    title: '第二作品',
    description: ''
  });
  return created.work.id;
}

describe('KnowledgeTagsService · createDomainTag 分域与分类', () => {
  it('缺省作者域；系统词表分类，自定义落 custom', async () => {
    const themeTag = await tags.createDomainTag(fixture.authorId, { name: '玄幻' });
    expect(themeTag.scope).toBe('author');
    expect(themeTag.work_id).toBeNull();
    expect(themeTag.category).toBe('theme');
    expect(themeTag.is_system).toBe(false);

    const customTag = await tags.createDomainTag(fixture.authorId, { name: '我的专属标签' });
    expect(customTag.category).toBe('custom');
  });

  it('作者域带 work_id → 400', async () => {
    await expect(
      tags.createDomainTag(fixture.authorId, { scope: 'author', work_id: fixture.workId, name: '非法' })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('作品域缺 work_id → 400', async () => {
    await expect(
      tags.createDomainTag(fixture.authorId, { scope: 'work', name: '非法' })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('作品域校验作品归属：非本人作品 → 404', async () => {
    await expect(
      tags.createDomainTag(fixture.otherAuthorId, {
        scope: 'work',
        work_id: fixture.workId,
        name: '他人作品标签'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('作品域创建成功：scope=work、work_id 正确、可指定 entity 分类', async () => {
    const created = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      name: '角色甲',
      category: 'entity'
    });
    expect(created.scope).toBe('work');
    expect(created.work_id).toBe(fixture.workId);
    expect(created.category).toBe('entity');
  });

  it('同域同名 → 409；跨域同名允许', async () => {
    await tags.createDomainTag(fixture.authorId, { name: '同名标签' });
    await expect(tags.createDomainTag(fixture.authorId, { name: '同名标签' }))
      .rejects.toBeInstanceOf(ConflictException);
    const workTag = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      name: '同名标签'
    });
    expect(workTag.scope).toBe('work');
  });
});

describe('KnowledgeTagsService · mergeTags 合并', () => {
  it('同域同库合并：5 条关联去重为 target 4 条、source merged、search_text 刷新', async () => {
    const source = await tags.createDomainTag(fixture.authorId, { name: '源标签' });
    const target = await tags.createDomainTag(fixture.authorId, { name: '目标标签' });

    const entryIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      entryIds.push(await makeEntry(`合并条目${i}`, ['源标签']));
    }
    // 第一条同时已有目标标签：5 条关联（source 4 + target 1）里有 1 条重叠 → 合并后 target 4 条
    await entries.updateEntry(fixture.authorId, entryIds[0]!, {
      tags: ['源标签', '目标标签'],
      expected_version: 1
    });

    const result = await tags.mergeTags(fixture.authorId, source.id, target.id);
    expect(result.moved_links).toBe(3);
    expect(result.dropped_links).toBe(1);

    const et = fixture.dataSource.getRepository(KnowledgeEntryTagEntity);
    const targetLinks = await et.find({ where: { tag_id: target.id } });
    expect(targetLinks).toHaveLength(4);
    expect(new Set(targetLinks.map((l) => l.entry_id)).size).toBe(4);
    expect(await et.countBy({ tag_id: source.id })).toBe(0);

    const storedSource = await fixture.dataSource
      .getRepository(KnowledgeTagEntity)
      .findOneByOrFail({ id: source.id });
    expect(storedSource.status).toBe('merged');
    expect(storedSource.merged_into_id).toBe(target.id);
    expect(storedSource.is_system).toBe(false);

    const entryRepo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
    for (const entryId of entryIds) {
      const entry = await entryRepo.findOneByOrFail({ id: entryId });
      expect(entry.search_text).toContain('目标标签');
      expect(entry.search_text).not.toContain('源标签');
    }
  });

  it('跨域合并 → 400', async () => {
    const authorTag = await tags.createDomainTag(fixture.authorId, { name: '作者标签' });
    const workTag = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      name: '作品标签'
    });
    await expect(tags.mergeTags(fixture.authorId, authorTag.id, workTag.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('跨作品合并 → 400', async () => {
    const secondWorkId = await makeSecondWork();
    const a = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      name: '作品标签-A'
    });
    const b = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: secondWorkId,
      name: '作品标签-B'
    });
    await expect(tags.mergeTags(fixture.authorId, a.id, b.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('自合并 → 400', async () => {
    const tag = await tags.createDomainTag(fixture.authorId, { name: '自合并' });
    await expect(tags.mergeTags(fixture.authorId, tag.id, tag.id))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('系统标签作为源合并 → 409', async () => {
    const repo = fixture.dataSource.getRepository(KnowledgeTagEntity);
    const system = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.authorId,
        scope: 'author',
        work_id: null,
        slug: 'system-merge-x',
        name: '系统测试标签',
        category: 'theme',
        description: null,
        is_system: true,
        is_pinned: false,
        status: 'active',
        merged_into_id: null
      })
    );
    const target = await tags.createDomainTag(fixture.authorId, { name: '普通标签' });
    await expect(tags.mergeTags(fixture.authorId, system.id, target.id))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('目标非 active → 409', async () => {
    const source = await tags.createDomainTag(fixture.authorId, { name: '源' });
    const target = await tags.createDomainTag(fixture.authorId, { name: '目标' });
    await tags.disableTag(fixture.authorId, target.id);
    await expect(tags.mergeTags(fixture.authorId, source.id, target.id))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('跨作者合并 → 404（不泄露存在性）', async () => {
    const mine = await tags.createDomainTag(fixture.authorId, { name: '我的标签' });
    const other = await tags.createDomainTag(fixture.otherAuthorId, { name: '他人标签' });
    await expect(tags.mergeTags(fixture.authorId, mine.id, other.id))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('KnowledgeTagsService · 禁用/启用与系统标签保护', () => {
  it('禁用后默认搜索不可见但关联保留；启用后恢复', async () => {
    const tag = await tags.createDomainTag(fixture.authorId, { name: '停用标签' });
    await makeEntry('停用条目', ['停用标签']);

    const disabled = await tags.disableTag(fixture.authorId, tag.id);
    expect(disabled.status).toBe('disabled');
    expect(disabled.usage_count).toBe(1);

    const activeOnly = await tags.searchTags(fixture.authorId, {});
    expect(activeOnly.items.some((item) => item.id === tag.id)).toBe(false);

    const all = await tags.searchTags(fixture.authorId, { status: 'all' });
    expect(all.items.some((item) => item.id === tag.id)).toBe(true);

    const enabled = await tags.enableTag(fixture.authorId, tag.id);
    expect(enabled.status).toBe('active');
  });

  it('已合并标签切换状态 → 409', async () => {
    const source = await tags.createDomainTag(fixture.authorId, { name: '合并源' });
    const target = await tags.createDomainTag(fixture.authorId, { name: '合并目标' });
    await tags.mergeTags(fixture.authorId, source.id, target.id);
    await expect(tags.disableTag(fixture.authorId, source.id))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('系统标签删除 → 409', async () => {
    const repo = fixture.dataSource.getRepository(KnowledgeTagEntity);
    const system = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.authorId,
        scope: 'author',
        work_id: null,
        slug: 'system-delete-x',
        name: '系统删除标签',
        category: 'usage',
        description: null,
        is_system: true,
        is_pinned: false,
        status: 'active',
        merged_into_id: null
      })
    );
    await expect(tags.deleteTag(fixture.authorId, system.id))
      .rejects.toBeInstanceOf(ConflictException);
  });
});

describe('KnowledgeTagsService · searchTags 搜索与过滤', () => {
  it('按名称模糊与分类过滤', async () => {
    await tags.createDomainTag(fixture.authorId, { name: '玄幻' });
    await tags.createDomainTag(fixture.authorId, { name: '伏笔' });
    await tags.createDomainTag(fixture.authorId, { name: '我的标签' });

    const byKeyword = await tags.searchTags(fixture.authorId, { q: '标签' });
    expect(byKeyword.items.map((t) => t.name)).toEqual(['我的标签']);

    const byCategory = await tags.searchTags(fixture.authorId, { category: 'craft' });
    expect(byCategory.items.map((t) => t.name)).toEqual(['伏笔']);
  });

  it('作品域过滤：缺 work_id → 400；指定后只返回该作品标签', async () => {
    await tags.createDomainTag(fixture.authorId, { name: '作者标签' });
    const workTag = await tags.createDomainTag(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      name: '作品标签'
    });

    await expect(tags.searchTags(fixture.authorId, { scope: 'work' }))
      .rejects.toBeInstanceOf(BadRequestException);

    const workResult = await tags.searchTags(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId
    });
    expect(workResult.items.map((t) => t.id)).toEqual([workTag.id]);

    // 不指定 scope：当前作者可见的作者域 + 本人作品域
    const all = await tags.searchTags(fixture.authorId, {});
    expect(all.total).toBe(2);
  });

  it('分页：total 与 page_size 正确', async () => {
    for (const name of ['分页A', '分页B', '分页C', '分页D', '分页E']) {
      await tags.createDomainTag(fixture.authorId, { name });
    }
    const first = await tags.searchTags(fixture.authorId, { page: 1, page_size: 2 });
    expect(first.total).toBe(5);
    expect(first.items).toHaveLength(2);
    expect(first.page).toBe(1);
    expect(first.page_size).toBe(2);

    const third = await tags.searchTags(fixture.authorId, { page: 3, page_size: 2 });
    expect(third.items).toHaveLength(1);
  });

  it('不返回其他作者的标签', async () => {
    await tags.createDomainTag(fixture.otherAuthorId, { name: '他人标签' });
    const result = await tags.searchTags(fixture.authorId, {});
    expect(result.total).toBe(0);
  });
});

describe('KnowledgeTagsService · countEntriesByTag 使用计数', () => {
  it('聚合统计且不重复查询；软删条目不计入', async () => {
    const tag = await tags.createDomainTag(fixture.authorId, { name: '计数标签' });
    const entryId = await makeEntry('计数条目', ['计数标签']);

    const before = await tags.countEntriesByTag([tag.id]);
    expect(before[tag.id]).toBe(1);

    await entries.softDelete(fixture.authorId, entryId);
    const after = await tags.countEntriesByTag([tag.id]);
    expect(after[tag.id] ?? 0).toBe(0);

    const empty = await tags.countEntriesByTag([]);
    expect(empty).toEqual({});
  });
});
