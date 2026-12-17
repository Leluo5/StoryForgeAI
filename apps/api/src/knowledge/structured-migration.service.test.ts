// W18 T03 旧 structured 分批迁移（真实 PostgreSQL）
// 覆盖：dry_run 只统计不写库、真实迁移写回新结构并重算 search_text、
//       失败标记 failed 且保留原结构化与原文、已符合新结构跳过、类型过滤与分批 limit。
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeStructuredMigrationService } from './structured-migration.service';

let fixture: WritingFixture;
let service: KnowledgeStructuredMigrationService;

const LONG_TEXT =
  '这是一段足够长的原文内容，用于在旧摘要不足一百字时补齐摘要长度。写作素材的结构化迁移需要保证摘要字段满足一百到三百字的契约区间，因此测试数据必须足够长。若原文本身偏短，转换会因摘要不足而失败，并由服务层标记待人工处理。';

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new KnowledgeStructuredMigrationService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

async function addEntry(
  overrides: Partial<KnowledgeEntryEntity> & Pick<KnowledgeEntryEntity, 'title' | 'entry_type'>
): Promise<KnowledgeEntryEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      title_key: overrides.title,
      original_text: LONG_TEXT,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
      structure_status: 'ready',
      ...overrides
    })
  );
}

const legacyArticle = {
  paragraphs: ['第一段旧内容。', '第二段旧内容。'],
  key_points: ['要点一', '要点二', '要点三'],
  summary: '旧摘要。',
  tag_list: ['主题']
};

describe('KnowledgeStructuredMigrationService · 预览与迁移', () => {
  it('dry_run 只统计不改库', async () => {
    const entry = await addEntry({ title: '旧文章', entry_type: 'article', structured: legacyArticle });

    const result = await service.migrate(fixture.authorId, { dry_run: true });
    expect(result.dry_run).toBe(true);
    expect(result.totals).toMatchObject({ scanned: 1, migrated: 1, failed: 0 });
    expect(result.items[0]).toMatchObject({ entry_type: 'article', migrated: 1 });

    const row = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(row.structured).toEqual(legacyArticle);
    expect(row.structure_status).toBe('ready');
  });

  it('真实迁移写回新结构并重算 search_text（含要点）', async () => {
    const entry = await addEntry({ title: '旧文章', entry_type: 'article', structured: legacyArticle });

    const result = await service.migrate(fixture.authorId, { dry_run: false });
    expect(result.totals).toMatchObject({ migrated: 1, failed: 0 });

    const row = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    const structured = row.structured as {
      paragraphs: Array<{ order: number; content: string }>;
      key_points: string[];
      summary: string;
      tag_list: string[];
    };
    expect(structured.paragraphs).toEqual([
      { order: 1, content: '第一段旧内容。' },
      { order: 2, content: '第二段旧内容。' }
    ]);
    expect(structured.key_points).toEqual(['要点一', '要点二', '要点三']);
    expect(structured.summary.length).toBeGreaterThanOrEqual(100);
    expect(row.search_text).toContain('要点一');
    // 原文与哈希不变
    expect(row.original_text).toBe(LONG_TEXT);
  });

  it('转换失败只标 failed，保留旧结构并回退原文展示', async () => {
    const legacy = { paragraphs: ['正文。'], key_points: ['只有一个要点'], summary: LONG_TEXT };
    const entry = await addEntry({ title: '无法迁移', entry_type: 'article', structured: legacy });

    const result = await service.migrate(fixture.authorId, { dry_run: false });
    expect(result.totals).toMatchObject({ migrated: 0, failed: 1 });
    expect(result.items[0]!.samples[0]).toMatchObject({ entry_id: entry.id, status: 'failed' });

    const row = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(row.structured).toEqual(legacy);
    expect(row.structure_status).toBe('failed');
    expect((row.structure_error as { code?: string }).code).toBe('KNOWLEDGE_STRUCTURED_MIGRATION_FAILED');
  });

  it('已符合新结构的条目计入 skipped，不重复迁移', async () => {
    await addEntry({
      title: '新文章',
      entry_type: 'article',
      structured: {
        paragraphs: [{ order: 1, content: '正文' }],
        key_points: ['一', '二', '三'],
        summary: LONG_TEXT,
        tag_list: []
      }
    });

    const result = await service.migrate(fixture.authorId, { dry_run: false });
    expect(result.totals).toMatchObject({ scanned: 1, migrated: 0, skipped: 1 });
  });
});

describe('KnowledgeStructuredMigrationService · 分批与类型过滤', () => {
  it('按 entry_types 只处理指定类型', async () => {
    await addEntry({ title: '旧文章', entry_type: 'article', structured: legacyArticle });
    await addEntry({
      title: '旧小说',
      entry_type: 'novel',
      structured: { characters: ['甲'], plot_lines: ['主线'], narrative_style: [], world_setting: '世界' }
    });

    const result = await service.migrate(fixture.authorId, { dry_run: false, entry_types: ['novel'] });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ entry_type: 'novel', migrated: 1 });

    const articles = await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ title: '旧文章' });
    expect(articles.structured).toEqual(legacyArticle);
  });

  it('limit 控制单批迁移数量，多次调用可续跑', async () => {
    for (let i = 0; i < 3; i += 1) {
      await addEntry({ title: `旧文章${i}`, entry_type: 'article', structured: legacyArticle });
    }

    const first = await service.migrate(fixture.authorId, { dry_run: false, limit: 2 });
    expect(first.totals.migrated).toBe(2);

    const second = await service.migrate(fixture.authorId, { dry_run: false, limit: 2 });
    expect(second.totals).toMatchObject({ migrated: 1, skipped: 2 });
  });
});
