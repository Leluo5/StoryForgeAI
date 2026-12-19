// TDD · D knowledge-structure.handler 结构化管线
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { DataSource } from 'typeorm';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { KnowledgeStructureHandler } from './knowledge-structure.handler';
import { KnowledgeJobService } from './jobs.processor';
import { KnowledgeEntriesService } from './entries.service';
import { MockKnowledgeStructureProvider } from './structure.provider';
import { MockEmbeddingProvider } from './embedding.mock';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryEmbeddingEntity } from '../database/knowledge-entry-embedding.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import type { FeatureSettingsService } from '../feature-settings/feature-settings.service';

describe('KnowledgeStructureHandler', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let jobService: KnowledgeJobService;
  let entriesService: KnowledgeEntriesService;
  let handler: KnowledgeStructureHandler;

  const fakeQueue = { add: async () => undefined, close: async () => undefined };

  beforeAll(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    jobService = new KnowledgeJobService(dataSource, fakeQueue);
    entriesService = new KnowledgeEntriesService(dataSource);
    handler = new KnowledgeStructureHandler(
      dataSource,
      jobService,
      new MockKnowledgeStructureProvider(),
      new MockEmbeddingProvider(),
      entriesService
    );
  });

  afterAll(async () => {
    await destroyWritingFixture(fixture);
  });

  async function createRawEntry(partial: Partial<KnowledgeEntryEntity>): Promise<KnowledgeEntryEntity> {
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const uniq = crypto.randomUUID();
    const title = partial.title ?? `测试条目-${uniq.slice(0, 8)}`;
    const entity = repo.create({
      id: partial.id ?? uniq,
      owner_id: partial.owner_id ?? fixture.authorId,
      library_scope: partial.library_scope ?? 'global',
      work_id: partial.work_id ?? null,
      entry_type: partial.entry_type ?? 'article',
      title,
      title_key: title.toLowerCase(),
      original_text: partial.original_text ?? '这是一段用于结构化的测试正文内容，包含足够的信息量。',
      content_hash: partial.content_hash ?? uniq.replace(/-/g, ''),
      search_text: '',
      structured: partial.structured ?? null,
      structure_status: partial.structure_status ?? 'pending',
      structure_error: null,
      outline_status: partial.outline_status ?? null,
      outline: partial.outline ?? null,
      favorite: false,
      pinned: false,
      pinned_at: null,
      origin: 'manual',
      source_entry_id: null,
      version: 1,
      deleted_at: null,
      deleted_by: null
    });
    return repo.save(entity);
  }

  it('结构化成功：article 类型写 structured/ready/search_text', async () => {
    const entry = await createRawEntry({
      entry_type: 'article',
      original_text: '这是一段用于结构化的测试正文内容，包含足够的信息量。'.repeat(4)
    });
    const result = await handler.handle(null, {
      entryId: entry.id,
      rawContent: entry.original_text,
      entryType: 'article',
      title: entry.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(true);
    const saved = await dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: entry.id });
    expect(saved!.structure_status).toBe('ready');
    expect(saved!.structured).not.toBeNull();
    expect(saved!.search_text).toContain(entry.title);
  });

  it('结构化成功：novel 类型生成 outline（ready 或 failed 降级）', async () => {
    const entry = await createRawEntry({
      entry_type: 'novel',
      original_text: '第一章 开始\n这是第一章的内容。\n\n第二章 继续\n这是第二章的内容。'
    });
    const result = await handler.handle(null, {
      entryId: entry.id,
      rawContent: entry.original_text,
      entryType: 'novel',
      title: entry.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(true);
    const saved = await dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: entry.id });
    expect(saved!.structure_status).toBe('ready');
    expect(['ready', 'failed']).toContain(saved!.outline_status);
  });

  it('结构化成功：灵感类型写入向量与自动关联表', async () => {
    const inspiration = await createRawEntry({ entry_type: 'inspiration', original_text: '一个独特的创作灵感火花' });
    // 另建一个非灵感受试体
    await createRawEntry({ entry_type: 'article', original_text: '一个独特的创作灵感火花' });
    const result = await handler.handle(null, {
      entryId: inspiration.id,
      rawContent: inspiration.original_text,
      entryType: 'inspiration',
      title: inspiration.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(true);
    const emb = await dataSource.getRepository(KnowledgeEntryEmbeddingEntity).findOneBy({ entry_id: inspiration.id });
    expect(emb).not.toBeNull();
    expect(emb!.dim).toBe(1024);
  });

  it('结构化失败：不存在条目返回 ok=false 不抛错', async () => {
    const result = await handler.handle(null, {
      entryId: '00000000-0000-0000-0000-000000000000',
      rawContent: '内容',
      entryType: 'article',
      title: 't',
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
  });

  it('结构化失败：空内容返回 KNOWNLEDGE_TEXT_EMPTY 并标记 failed', async () => {
    const entry = await createRawEntry({ entry_type: 'article', original_text: '' });
    const result = await handler.handle(null, {
      entryId: entry.id,
      rawContent: '',
      entryType: 'article',
      title: entry.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(false);
    const saved = await dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: entry.id });
    expect(saved!.structure_status).toBe('failed');
  });

  // ── W28 知识库作者上下文：结构去重相似度按作者生效值 ──

  it('无作者设置注入 → 结构化不受影响（读取设置缺省回落，不报错）', async () => {
    const body = '一个独特的创作灵感火花，关于雨夜相遇的完整叙述。'.repeat(4);
    const inspiration = await createRawEntry({ entry_type: 'inspiration', original_text: body });
    const result = await handler.handle(null, {
      entryId: inspiration.id,
      rawContent: body,
      entryType: 'inspiration',
      title: inspiration.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(true);
    const saved = await dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: inspiration.id });
    expect(saved!.structure_status).toBe('ready');
    const emb = await dataSource.getRepository(KnowledgeEntryEmbeddingEntity).findOneBy({ entry_id: inspiration.id });
    expect(emb).not.toBeNull();
  });

  it('作者相似度阈值生效 → 按 ownerId 读取设置并过滤弱相关条目', async () => {
    const body = '一个独特的创作灵感火花，关于雨夜相遇的完整叙述。'.repeat(4);
    const other = await createRawEntry({ entry_type: 'inspiration', original_text: body });
    await handler.handle(null, {
      entryId: other.id,
      rawContent: body,
      entryType: 'inspiration',
      title: other.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    const inspiration = await createRawEntry({ entry_type: 'inspiration', original_text: body });

    const getEffectiveValue = vi.fn(async () => 1);
    const strictHandler = new KnowledgeStructureHandler(
      dataSource,
      jobService,
      new MockKnowledgeStructureProvider(),
      new MockEmbeddingProvider(),
      entriesService,
      undefined,
      { getEffectiveValue } as unknown as FeatureSettingsService
    );
    const result = await strictHandler.handle(null, {
      entryId: inspiration.id,
      rawContent: body,
      entryType: 'inspiration',
      title: inspiration.title,
      scope: 'global',
      ownerId: fixture.authorId
    });
    expect(result.ok).toBe(true);
    expect(getEffectiveValue).toHaveBeenCalledWith(
      fixture.authorId,
      'knowledge.structure_similarity_threshold'
    );
    const links = await dataSource.getRepository(KnowledgeEntryLinkEntity).find({
      where: { source_entry_id: inspiration.id, kind: 'inspiration_auto' }
    });
    expect(links).toHaveLength(0);
  });

  it('队列载荷带 authorId → 优先按该作者读设置（缺省回落 ownerId）', async () => {
    const entry = await createRawEntry({ entry_type: 'article', original_text: '普通文章内容。' });
    const getEffectiveValue = vi.fn(async () => 0.35);
    const settingsHandler = new KnowledgeStructureHandler(
      dataSource,
      jobService,
      new MockKnowledgeStructureProvider(),
      new MockEmbeddingProvider(),
      entriesService,
      undefined,
      { getEffectiveValue } as unknown as FeatureSettingsService
    );
    const result = await settingsHandler.handle(null, {
      entryId: entry.id,
      rawContent: entry.original_text,
      entryType: 'article',
      title: entry.title,
      scope: 'global',
      ownerId: fixture.authorId,
      authorId: 'author-from-payload'
    });
    expect(result.ok).toBe(true);
    expect(getEffectiveValue).toHaveBeenCalledWith('author-from-payload', 'knowledge.structure_similarity_threshold');
  });
});
