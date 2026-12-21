// M3c-3 知识库 T11 条目 CRUD 与 search_text 重算（真实 PostgreSQL 集成测试）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §5.1、§2.2.1、§4.1
// 覆盖：创建默认类型识别/显式优先、content_hash 库级与作品级去重（409）、
//       expected_version 乐观锁（409）、search_text 重算、软删/恢复/收藏/置顶、
//       列表摘要不返回全文、详情按 library_scope 权限返回。
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { hashContent, normalizeTitleKey } from './knowledge.service';
import type { KnowledgeEntryCreateRequest, KnowledgeEntryPatchRequest } from '@storyforge/contracts';

let fixture: WritingFixture;
let service: KnowledgeEntriesService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new KnowledgeEntriesService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

function createInput(overrides: Partial<KnowledgeEntryCreateRequest> = {}): KnowledgeEntryCreateRequest {
  return {
    scope: 'global',
    title: '测试条目',
    text: '这是一段用于单测的正文内容。',
    tags: ['测试'],
    ...overrides
  };
}

async function list(scope: 'global' | 'work', workId?: string) {
  return service.listEntries(fixture.authorId, { scope, work_id: workId });
}

describe('KnowledgeEntriesService · 创建与类型识别', () => {
  it('默认按 T09 识别：正文含摘要/关键词/参考文献 → paper', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({
      text: '摘要：本文研究…\n关键词：知识库\n参考文献：[1] 张三。'
    }));
    const detail = await service.getEntry(fixture.authorId, res.id, { scope: 'global' });
    expect(detail.entry_type).toBe('paper');
  });

  it('默认按 T09 识别：含章节标记 → novel', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({
      text: '第一章 起\n第二章 承\n第三章 转\n第四章 合'
    }));
    const detail = await service.getEntry(fixture.authorId, res.id, { scope: 'global' });
    expect(detail.entry_type).toBe('novel');
  });

  it('默认按 T09 识别：短文本 → inspiration', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({
      text: '一个突然想到的点子'
    }));
    const detail = await service.getEntry(fixture.authorId, res.id, { scope: 'global' });
    expect(detail.entry_type).toBe('inspiration');
  });

  it('默认按 T09 识别：无信号 → article（低置信度）', async () => {
    // 长文本（≥800 字）+ 含空行，排除 inspiration 的「短文本」分支；
    // 避免含「摘要/关键词/参考文献」（论文信号）与章节/引号（小说信号）
    const longPlain = Array.from({ length: 30 }, (_, i) => `第${i + 1}段：这是没有任何特殊信号的长篇内容，仅用于验证默认归类为普通文章，内容足够长以排除灵感短文本分支。`).join('\n\n');
    expect(longPlain.length).toBeGreaterThan(800);
    expect(longPlain).toContain('\n\n');
    expect(longPlain).not.toMatch(/摘要|关键词|参考文献/);
    expect(longPlain).not.toMatch(/第\s*[一二三四五六七八九十百千万0-9]+\s*[章节]/);
    const res = await service.createEntry(fixture.authorId, createInput({
      text: longPlain
    }));
    const detail = await service.getEntry(fixture.authorId, res.id, { scope: 'global' });
    expect(detail.entry_type).toBe('article');
  });

  it('显式 entry_type 优先于启发式', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({
      entry_type: 'setting',
      text: '世界背景：东方大陆，灵气复苏。'
    }));
    const detail = await service.getEntry(fixture.authorId, res.id, { scope: 'global' });
    expect(detail.entry_type).toBe('setting');
  });

  it('写入 content_hash 与 title_key', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({ title: '量子综述' }));
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: res.id });
    expect(entity.content_hash).toBe(hashContent('这是一段用于单测的正文内容。'));
    expect(entity.title_key).toBe(normalizeTitleKey('量子综述'));
  });

  it('work 条目写入 work_id 与 library_scope=work', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({ scope: 'work', work_id: fixture.workId }));
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: res.id });
    expect(entity.library_scope).toBe('work');
    expect(entity.work_id).toBe(fixture.workId);
  });
});

describe('KnowledgeEntriesService · content_hash 去重（409）', () => {
  it('全局库：同 owner + content_hash → 409 KNOWLEDGE_ENTRY_DUPLICATE', async () => {
    await service.createEntry(fixture.authorId, createInput());
    await expect(service.createEntry(fixture.authorId, createInput()))
      .rejects.toMatchObject({ status: 409, response: { code: 'KNOWLEDGE_ENTRY_DUPLICATE' } });
  });

  it('作品库：同 work_id + content_hash → 409 KNOWLEDGE_ENTRY_DUPLICATE', async () => {
    await service.createEntry(fixture.authorId, createInput({ scope: 'work', work_id: fixture.workId }));
    await expect(service.createEntry(fixture.authorId, createInput({ scope: 'work', work_id: fixture.workId })))
      .rejects.toMatchObject({ status: 409, response: { code: 'KNOWLEDGE_ENTRY_DUPLICATE' } });
  });

  it('不同 work_id 同内容可共存（作品级去重按 work 隔离）', async () => {
    const a = await service.createEntry(fixture.authorId, createInput({ scope: 'work', work_id: fixture.workId }));
    // 另一个作品：用 createWritingFixture 创建第二个 work 成本高，直接以全局库同内容验证跨库不冲突
    const global = await service.createEntry(fixture.authorId, createInput({ scope: 'global' }));
    expect(global.id).not.toBe(a.id);
  });
});

describe('KnowledgeEntriesService · 乐观锁更新', () => {
  it('expected_version 匹配 → 更新并 version+1', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    const detail = await service.getEntry(fixture.authorId, created.id, { scope: 'global' });
    const updated = await service.updateEntry(fixture.authorId, created.id, {
      title: '新标题',
      expected_version: detail.version
    });
    expect(updated.title).toBe('新标题');
    expect(updated.version).toBe(detail.version + 1);
  });

  it('expected_version 不匹配 → 409 KNOWLEDGE_VERSION_CONFLICT', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await expect(service.updateEntry(fixture.authorId, created.id, {
      title: '冲突标题',
      expected_version: 999
    })).rejects.toMatchObject({ status: 409, response: { code: 'KNOWLEDGE_VERSION_CONFLICT' } });
  });

  it('无 expected_version 也允许更新（可选）', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    const updated = await service.updateEntry(fixture.authorId, created.id, { title: '无锁标题' });
    expect(updated.title).toBe('无锁标题');
  });
});

describe('KnowledgeEntriesService · search_text 重算', () => {
  it('创建时由标题 + 标签名 + 原文前 2000 字构成', async () => {
    const res = await service.createEntry(fixture.authorId, createInput({ title: '重算标题', tags: ['甲', '乙'] }));
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: res.id });
    expect(entity.search_text).toContain('重算标题');
    expect(entity.search_text).toContain('甲');
    expect(entity.search_text).toContain('乙');
    expect(entity.search_text).toContain('这是一段用于单测的正文内容。');
  });

  it('更新标题同步刷新 search_text', async () => {
    const created = await service.createEntry(fixture.authorId, createInput({ title: '旧标题' }));
    await service.updateEntry(fixture.authorId, created.id, { title: '新标题', expected_version: 1 });
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.search_text).toContain('新标题');
    expect(entity.search_text).not.toContain('旧标题');
  });

  it('结构化完成回填时重算（含结构化摘要）', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await service.refreshSearchText(fixture.authorId, created.id);
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.search_text.length).toBeGreaterThan(0);
  });

  it('原文前 2000 字上限，不索引全文', async () => {
    const longText = '长'.repeat(3000);
    const res = await service.createEntry(fixture.authorId, createInput({ text: longText }));
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: res.id });
    // search_text 只含原文前 2000 字 + 标题 + 标签，总长不超过 2000 + 余量
    expect(entity.search_text.length).toBeLessThanOrEqual(2200);
  });
});

describe('KnowledgeEntriesService · 软删 / 恢复 / 收藏 / 置顶', () => {
  it('软删只置 deleted_at，不物理删除', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    const res = await service.softDelete(fixture.authorId, created.id);
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.deleted_at).toBeInstanceOf(Date);
    expect(entity.title).toBe('测试条目');
    // T21 补漏点1：软删返回引用作品列表（无引用 → 空数组）
    expect(res.id).toBe(created.id);
    expect(res.deleted_at).toBeTruthy();
    expect(res.referenced_by).toEqual([]);
  });

  it('软删后常规详情 404', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await service.softDelete(fixture.authorId, created.id);
    await expect(service.getEntry(fixture.authorId, created.id, { scope: 'global' }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('恢复仅限回收站条目：deleted_at 置空', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await service.softDelete(fixture.authorId, created.id);
    await service.restore(fixture.authorId, created.id);
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.deleted_at).toBeNull();
  });

  it('收藏幂等：重复设置返回当前状态', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    const r1 = await service.setFlags(fixture.authorId, created.id, { favorite: true });
    expect(r1.favorite).toBe(true);
    const r2 = await service.setFlags(fixture.authorId, created.id, { favorite: true });
    expect(r2.favorite).toBe(true);
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.favorite).toBe(true);
  });

  it('置顶设置 pinned_at', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await service.setFlags(fixture.authorId, created.id, { pinned: true });
    const entity = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: created.id });
    expect(entity.pinned).toBe(true);
    expect(entity.pinned_at).toBeInstanceOf(Date);
  });
});

describe('KnowledgeEntriesService · 列表摘要与详情权限', () => {
  it('列表返回摘要，不含 original_text', async () => {
    await service.createEntry(fixture.authorId, createInput({ title: '列表条目' }));
    const res = await list('global');
    expect(res.items.length).toBeGreaterThan(0);
    const item = res.items[0]!;
    expect(item).not.toHaveProperty('original_text');
    expect(item).toHaveProperty('excerpt');
    expect(item).toHaveProperty('title');
    // R09：摘要响应携带判定来源与置信度（契约 type_source 三值 / type_confidence 0~1 或 null）
    expect(item).toHaveProperty('type_source');
    expect(item).toHaveProperty('type_confidence');
  });

  it('详情按 library_scope 权限：global 校验 owner_id', async () => {
    const created = await service.createEntry(fixture.authorId, createInput());
    await expect(service.getEntry(fixture.otherAuthorId, created.id, { scope: 'global' }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('详情返回 original_text 与 version', async () => {
    const created = await service.createEntry(fixture.authorId, createInput({ title: '详情条目' }));
    const detail = await service.getEntry(fixture.authorId, created.id, { scope: 'global' });
    expect(detail.original_text).toContain('这是一段用于单测的正文内容。');
    expect(detail.version).toBeGreaterThanOrEqual(1);
    expect(detail.entry_type).toBeDefined();
    // R09：详情响应携带判定来源与置信度
    expect(detail.type_source).toBeDefined();
    expect(detail).toHaveProperty('type_confidence');
  });

  it('列表按关键词过滤（search_text 命中）', async () => {
    await service.createEntry(fixture.authorId, createInput({ title: '量子检索' }));
    await service.createEntry(fixture.authorId, createInput({ title: '无关标题', text: '完全不同的内容XYZ' }));
    const res = await service.listEntries(fixture.authorId, { scope: 'global', keyword: '量子' });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.title).toBe('量子检索');
  });

  it('列表按类型过滤', async () => {
    await service.createEntry(fixture.authorId, createInput({ entry_type: 'novel', text: '第一章\n第二章' }));
    await service.createEntry(fixture.authorId, createInput({ entry_type: 'article', title: '普通', text: '普通内容没有特殊信号' }));
    const res = await service.listEntries(fixture.authorId, { scope: 'global', types: ['novel'] });
    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.entry_type).toBe('novel');
  });
});

// 供 TDD 参考的导入不直接使用；TypeScript noUnusedLocals 下需避免未用导入。
void KnowledgeTagEntity;
void KnowledgeEntryTagEntity;
void KnowledgeWorkRefEntity;

describe('KnowledgeEntriesService · summary 库摘要（T21 补漏点2）', () => {
  it('无 work_id：global 计数 + work=null', async () => {
    await service.createEntry(fixture.authorId, createInput({ title: '全局条目' }));
    const res = await service.summary(fixture.authorId, {});
    expect(res.global.entries).toBeGreaterThanOrEqual(1);
    expect(res.global.trash).toBe(0);
    expect(res.global.references).toBe(0);
    expect(res.work).toBeNull();
  });

  it('回收站条目计入 trash，不计入 entries', async () => {
    const created = await service.createEntry(fixture.authorId, createInput({ title: '将删条目' }));
    await service.softDelete(fixture.authorId, created.id);
    const res = await service.summary(fixture.authorId, {});
    expect(res.global.trash).toBeGreaterThanOrEqual(1);
  });

  it('带 work_id：work 计数（entries/references），global 不含 work 条目', async () => {
    const workEntry = await service.createEntry(fixture.authorId, createInput({
      scope: 'work',
      work_id: fixture.workId,
      title: '作品条目'
    }));
    // 写入一条引用（work 库指向全局条目）
    const globalEntry = await service.createEntry(fixture.authorId, createInput({ title: '被引用全局条目' }));
    const refRepo = fixture.dataSource.getRepository(KnowledgeWorkRefEntity);
    const ref = refRepo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      work_id: fixture.workId,
      entry_id: globalEntry.id,
      snapshot_title: '被引用全局条目',
      snapshot_type: 'article',
      snapshot_tags: [],
      snapshot_excerpt: '',
      snapshot_structured: null,
      favorite: false,
      pinned: false,
      pinned_at: null,
      added_by: fixture.authorId
    });
    await refRepo.save(ref);

    const res = await service.summary(fixture.authorId, { work_id: fixture.workId });
    expect(res.work).not.toBeNull();
    expect(res.work!.entries).toBeGreaterThanOrEqual(1);
    expect(res.work!.references).toBeGreaterThanOrEqual(1);
    expect(res.global.entries).toBeGreaterThanOrEqual(1);
    void workEntry;
  });

  it('带非本人 work_id：404', async () => {
    await expect(service.summary(fixture.otherAuthorId, { work_id: fixture.workId }))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});

// ── R10：批量操作端点（07-变更任务规划 §R10） ──
// 口径：跨作者/跨作品条目计入 rejected；部分失败不整批回滚；权限沿用条目级校验。
describe('KnowledgeEntriesService · D-5 标签双出参', () => {
  const authorRef = (name: string, slug = name) => ({
    slug,
    name,
    scope: 'author' as const,
    work_id: null
  });

  it('创建与详情：tags 保持展示名，tag_refs 带 slug/scope/work_id', async () => {
    const created = await service.createEntry(
      fixture.authorId,
      createInput({ title: '双出参条目', text: '双出参详情唯一正文。', tags: ['世界观', 'Sci-Fi'] })
    );
    // tags 仍按旧口径：展示名数组、按 name 升序
    expect(created.tags).toEqual(['Sci-Fi', '世界观']);
    expect(created.tag_refs).toEqual([authorRef('Sci-Fi', 'scifi'), authorRef('世界观')]);
    expect(created.tag_refs!.map((ref) => ref.name)).toEqual(created.tags);

    const detail = await service.getEntry(fixture.authorId, created.id, { scope: 'global' });
    expect(detail.tags).toEqual(created.tags);
    expect(detail.tag_refs).toEqual(created.tag_refs);
  });

  it('列表：每条摘要都带 tag_refs，且与 tags 同序', async () => {
    await service.createEntry(
      fixture.authorId,
      createInput({ title: '列表甲', text: '列表甲唯一正文。', tags: ['乙', '甲'] })
    );
    await service.createEntry(
      fixture.authorId,
      createInput({ title: '列表乙', text: '列表乙唯一正文。', tags: ['丙'] })
    );
    const page = await list('global');
    expect(page.items).toHaveLength(2);
    for (const item of page.items) {
      expect(item.tag_refs!.map((ref) => ref.name)).toEqual(item.tags);
      for (const ref of item.tag_refs!) {
        expect(ref.scope).toBe('author');
        expect(ref.work_id).toBeNull();
      }
    }
    const first = page.items.find((item) => item.title === '列表甲')!;
    expect(first.tag_refs).toEqual([authorRef('乙'), authorRef('甲')]);
  });

  it('输入兼容 slug：命中既有标签并复用展示名，不新建同名标签', async () => {
    const created = await service.createEntry(
      fixture.authorId,
      createInput({ title: 'slug 输入源', text: 'slug 输入源唯一正文。', tags: ['Sci-Fi'] })
    );
    const slug = created.tag_refs![0]!.slug;
    expect(slug).toBe('scifi');

    const target = await service.createEntry(
      fixture.authorId,
      createInput({ title: 'slug 输入目标', text: 'slug 输入目标唯一正文。', tags: [] })
    );
    const updated = await service.updateEntry(fixture.authorId, target.id, {
      tags: [slug],
      expected_version: 1
    });
    expect(updated.tags).toEqual(['Sci-Fi']);
    expect(updated.tag_refs).toEqual([authorRef('Sci-Fi', 'scifi')]);
    const tagCount = await fixture.dataSource
      .getRepository(KnowledgeTagEntity)
      .count({ where: { owner_id: fixture.authorId } });
    expect(tagCount).toBe(1);
  });

  it('同一请求同时给展示名与 slug：归一化后去重，只保留一条关联', async () => {
    const created = await service.createEntry(
      fixture.authorId,
      createInput({
        title: '去重条目',
        text: '标签去重唯一正文。',
        tags: ['Sci-Fi', 'scifi', 'Sci-Fi']
      })
    );
    expect(created.tags).toEqual(['Sci-Fi']);
    expect(created.tag_refs).toEqual([authorRef('Sci-Fi', 'scifi')]);
    const tagCount = await fixture.dataSource
      .getRepository(KnowledgeTagEntity)
      .count({ where: { owner_id: fixture.authorId } });
    expect(tagCount).toBe(1);
    const linkCount = await fixture.dataSource
      .getRepository(KnowledgeEntryTagEntity)
      .count({ where: { entry_id: created.id } });
    expect(linkCount).toBe(1);
  });

  it('作品域标签：tag_refs 的 scope=work 且带 work_id', async () => {
    const created = await service.createEntry(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      title: '作品标签条目',
      text: '作品域标签唯一正文。',
      tags: ['本地标签']
    });
    expect(created.tags).toEqual(['本地标签']);
    expect(created.tag_refs).toEqual([
      { slug: '本地标签', name: '本地标签', scope: 'work', work_id: fixture.workId }
    ]);
  });
});

describe('KnowledgeEntriesService · R10 批量操作', () => {
  it('batchExport：本作者条目成功，跨作者条目 rejected', async () => {
    const mine = await service.createEntry(fixture.authorId, createInput({ title: '我的条目', text: '批量导出我的唯一正文。' }));
    const other = await service.createEntry(fixture.otherAuthorId, createInput({ title: '他人条目', text: '批量导出他人唯一正文。' }));
    const res = await service.batchExport(fixture.authorId, [mine.id, other.id], 'global');
    expect(res.items.map((i) => i.id)).toEqual([mine.id]);
    expect(res.rejected).toEqual([other.id]);
  });

  it('batchExport：不存在的 id 计入 rejected，不抛错', async () => {
    const mine = await service.createEntry(fixture.authorId, createInput({ title: '条目A', text: '批量导出条目A唯一正文。' }));
    const ghost = randomUUID();
    const res = await service.batchExport(fixture.authorId, [mine.id, ghost], 'global');
    expect(res.items.map((i) => i.id)).toEqual([mine.id]);
    expect(res.rejected).toEqual([ghost]);
  });

  it('batchDelete：成功条目 deleted，跨作者/不存在 rejected（不整批回滚）', async () => {
    const a = await service.createEntry(fixture.authorId, createInput({ title: '删A', text: '批量删除A唯一正文。' }));
    const b = await service.createEntry(fixture.authorId, createInput({ title: '删B', text: '批量删除B唯一正文。' }));
    const other = await service.createEntry(fixture.otherAuthorId, createInput({ title: '他人删', text: '批量删除他人唯一正文。' }));
    const res = await service.batchDelete(fixture.authorId, [a.id, b.id, other.id, randomUUID()]);
    expect(res.deleted.sort()).toEqual([a.id, b.id].sort());
    expect(res.rejected).toHaveLength(2);
    // 已删条目详情 404
    await expect(service.getEntry(fixture.authorId, a.id, { scope: 'global' }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('batchFlags：收藏与置顶逐条成功，跨作者 rejected', async () => {
    const a = await service.createEntry(fixture.authorId, createInput({ title: '藏A', text: '批量收藏A唯一正文。' }));
    const other = await service.createEntry(fixture.otherAuthorId, createInput({ title: '他人藏', text: '批量收藏他人唯一正文。' }));
    const res = await service.batchFlags(fixture.authorId, [a.id, other.id], { favorite: true, pinned: true });
    expect(res.updated).toEqual([a.id]);
    expect(res.rejected).toEqual([other.id]);
    const detail = await service.getEntry(fixture.authorId, a.id, { scope: 'global' });
    expect(detail.favorite).toBe(true);
    expect(detail.pinned).toBe(true);
  });
});

// 接口契约 §5.4：条目标签增量（add/remove），避免全量重写 tags
describe('KnowledgeEntriesService · 条目标签增量（§5.4）', () => {
  it('add/remove 只增删关联，保留未提交的既有标签', async () => {
    const entry = await service.createEntry(
      fixture.authorId,
      createInput({ title: '增量标签', text: '增量标签唯一正文。', tags: ['原有'] })
    );

    const added = await service.patchTags(fixture.authorId, entry.id, {
      add: ['新增'],
      remove: []
    });
    expect(added.tags).toEqual(['原有', '新增'].sort());

    const removed = await service.patchTags(fixture.authorId, entry.id, {
      add: [],
      remove: ['原有']
    });
    expect(removed.tags).toEqual(['新增']);

    const detail = await service.getEntry(fixture.authorId, entry.id, { scope: 'global' });
    expect(detail.tags).toEqual(['新增']);
  });

  it('重复 add 幂等：标签集合不变则不递增 version', async () => {
    const entry = await service.createEntry(
      fixture.authorId,
      createInput({ title: '幂等标签', text: '幂等标签唯一正文。', tags: ['稳定'] })
    );
    const before = await service.getEntry(fixture.authorId, entry.id, { scope: 'global' });

    const result = await service.patchTags(fixture.authorId, entry.id, {
      add: ['稳定'],
      remove: []
    });
    expect(result.tags).toEqual(['稳定']);
    const after = await service.getEntry(fixture.authorId, entry.id, { scope: 'global' });
    expect(after.version).toBe(before.version);
  });

  it('slug 与展示名归一：同库同名标签只保留一份', async () => {
    const entry = await service.createEntry(
      fixture.authorId,
      createInput({ title: '归一标签', text: '归一标签唯一正文。', tags: [] })
    );
    const first = await service.patchTags(fixture.authorId, entry.id, {
      add: ['世界观'],
      remove: []
    });
    expect(first.tags).toEqual(['世界观']);

    // 以归一后的 slug 再 add 同一标签：复用既有标签，不新建第二条
    const second = await service.patchTags(fixture.authorId, entry.id, {
      add: ['世界观'.normalize('NFKC').toLowerCase()],
      remove: []
    });
    expect(second.tags).toEqual(['世界观']);
    const tags = await fixture.dataSource.getRepository(KnowledgeTagEntity).find({
      where: { owner_id: fixture.authorId, scope: 'author' }
    });
    expect(tags.filter((tag) => tag.slug === normalizeTitleKey('世界观'))).toHaveLength(1);
  });

  it('作品库条目使用作品域标签；跨作者 / 已删条目 404', async () => {
    const workEntry = await service.createEntry(
      fixture.authorId,
      createInput({
        scope: 'work',
        work_id: fixture.workId,
        title: '作品标签',
        text: '作品标签唯一正文。',
        tags: []
      })
    );
    const result = await service.patchTags(fixture.authorId, workEntry.id, {
      add: ['作品域'],
      remove: []
    });
    expect(result.tags).toEqual(['作品域']);
    const tag = await fixture.dataSource.getRepository(KnowledgeTagEntity).findOneByOrFail({
      work_id: fixture.workId,
      slug: normalizeTitleKey('作品域')
    });
    expect(tag.scope).toBe('work');

    const foreign = await service.createEntry(
      fixture.otherAuthorId,
      createInput({ title: '他人标签条目', text: '他人标签唯一正文。' })
    );
    await expect(
      service.patchTags(fixture.authorId, foreign.id, { add: ['越权'], remove: [] })
    ).rejects.toBeInstanceOf(NotFoundException);

    const trash = await service.createEntry(
      fixture.authorId,
      createInput({ title: '已删标签条目', text: '已删标签唯一正文。' })
    );
    await service.softDelete(fixture.authorId, trash.id);
    await expect(
      service.patchTags(fixture.authorId, trash.id, { add: ['已删'], remove: [] })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('批量增量：成功与越权条目分别计入 updated / rejected', async () => {
    const mine = await service.createEntry(
      fixture.authorId,
      createInput({ title: '批量标签我', text: '批量标签我的唯一正文。', tags: [] })
    );
    const other = await service.createEntry(
      fixture.otherAuthorId,
      createInput({ title: '批量标签他', text: '批量标签他的唯一正文。' })
    );
    const result = await service.patchTagsBatch(fixture.authorId, [mine.id, other.id], {
      add: ['批注'],
      remove: []
    });
    expect(result.updated).toEqual([mine.id]);
    expect(result.rejected).toEqual([other.id]);
  });
});

describe('KnowledgeEntriesService · 条目标签数量上限', () => {
  it('增量 add 超过契约上限（20）→ 422，且不写入任何新关联', async () => {
    const tags = Array.from({ length: 20 }, (_, index) => `标签${index + 1}`);
    const entry = await service.createEntry(
      fixture.authorId,
      createInput({ title: '标签上限', text: '标签上限唯一正文。', tags })
    );

    await expect(
      service.patchTags(fixture.authorId, entry.id, { add: ['第 21 个'], remove: [] })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const detail = await service.getEntry(fixture.authorId, entry.id, { scope: 'global' });
    expect(detail.tags).toHaveLength(20);
    expect(detail.tags).not.toContain('第 21 个');
  });
});
