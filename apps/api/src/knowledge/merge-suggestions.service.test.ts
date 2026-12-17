// W18 T01 合并建议服务集成测试（真实 PostgreSQL）
// 覆盖：相似度扫描落库、重复扫描幂等、dry_run 只算不写、过期建议转 expired、
//       列表隔离（作者 / 已删除条目）、状态过滤、任务投递参数。
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeMergeSuggestionEntity } from '../database/knowledge-merge-suggestion.entity';
import { KnowledgeJobService } from './jobs.processor';
import { normalizeTitleKey } from './knowledge.service';
import { KnowledgeMergeSuggestionsService } from './merge-suggestions.service';

let fixture: WritingFixture;
let service: KnowledgeMergeSuggestionsService;
let createdJobs: Array<Record<string, unknown>>;

beforeEach(async () => {
  fixture = await createWritingFixture();
  createdJobs = [];
  const jobs = {
    createJob: async (input: Record<string, unknown>) => {
      createdJobs.push(input);
      return { id: randomUUID() };
    }
  } as unknown as KnowledgeJobService;
  service = new KnowledgeMergeSuggestionsService(fixture.dataSource, jobs);
});

afterEach(() => destroyWritingFixture(fixture));

function hash(): string {
  return randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64);
}

async function addEntry(
  overrides: Partial<KnowledgeEntryEntity> & Pick<KnowledgeEntryEntity, 'title'>
): Promise<KnowledgeEntryEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'article',
      title_key: normalizeTitleKey(overrides.title),
      original_text: '正文内容',
      content_hash: hash(),
      structured: null,
      ...overrides
    })
  );
}

describe('KnowledgeMergeSuggestionsService · 扫描', () => {
  it('同标题条目生成一条 pending 建议，较新为 source', async () => {
    const older = await addEntry({ title: '雪中悍刀行', created_at: new Date('2026-12-01T00:00:00Z') });
    const newer = await addEntry({ title: '《雪中悍刀行》', created_at: new Date('2026-12-02T00:00:00Z') });

    const result = await service.scan(fixture.authorId);
    expect(result).toMatchObject({ scanned: 2, created: 1, skipped: 0, dry_run: false });

    const list = await service.list(fixture.authorId);
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({
      score: 1,
      status: 'pending',
      source: { id: newer.id, title: '《雪中悍刀行》' },
      target: { id: older.id, title: '雪中悍刀行' }
    });
  });

  it('重复扫描幂等：同一对条目只保留一条待处理建议', async () => {
    await addEntry({ title: '同名条目' });
    await addEntry({ title: '同名条目', created_at: new Date('2026-12-02T00:00:00Z') });

    await service.scan(fixture.authorId);
    const second = await service.scan(fixture.authorId);
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);
    expect((await service.list(fixture.authorId)).total).toBe(1);
  });

  it('dry_run 只算不写库', async () => {
    await addEntry({ title: '同名条目' });
    await addEntry({ title: '同名条目', created_at: new Date('2026-12-02T00:00:00Z') });

    const result = await service.scan(fixture.authorId, { dry_run: true });
    expect(result).toMatchObject({ created: 1, dry_run: true });
    expect(result.samples).toHaveLength(1);
    expect((await service.list(fixture.authorId)).total).toBe(0);
  });

  it('软删条目与跨类型不参与比较', async () => {
    await addEntry({ title: '同名条目' });
    await addEntry({ title: '同名条目', deleted_at: new Date(), deleted_by: fixture.authorId });
    await addEntry({ title: '同名条目', entry_type: 'inspiration', created_at: new Date('2026-12-02T00:00:00Z') });

    const result = await service.scan(fixture.authorId);
    expect(result.created).toBe(0);
  });

  it('扫描按作者隔离', async () => {
    const { AuthorEntity } = await import('../database/author.entity');
    const other = await fixture.dataSource.getRepository(AuthorEntity).save({
      email: `merge-${randomUUID()}@example.com`,
      display_name: 'Other',
      password_hash: 'x'
    });
    await addEntry({ title: '同名条目' });
    await addEntry({ title: '同名条目', owner_id: other.id, created_at: new Date('2026-12-02T00:00:00Z') });

    const result = await service.scan(fixture.authorId);
    expect(result.created).toBe(0);
  });
});

describe('KnowledgeMergeSuggestionsService · 列表与任务', () => {
  it('过期 pending 建议在列表时转 expired 且不再返回', async () => {
    const source = await addEntry({ title: '甲' });
    const target = await addEntry({ title: '乙', created_at: new Date('2026-12-02T00:00:00Z') });
    const repo = fixture.dataSource.getRepository(KnowledgeMergeSuggestionEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        author_id: fixture.authorId,
        source_entry_id: source.id,
        target_entry_id: target.id,
        score: '0.9000',
        status: 'pending',
        expires_at: new Date('2020-01-01T00:00:00Z')
      })
    );

    expect((await service.list(fixture.authorId)).total).toBe(0);
    const saved = await repo.findOneByOrFail({ id: (await repo.find())[0]!.id });
    expect(saved.status).toBe('expired');
  });

  it('状态过滤与 limit 生效', async () => {
    for (let i = 0; i < 3; i++) {
      await addEntry({ title: `同名${i}`, created_at: new Date(`2026-12-0${i + 1}T00:00:00Z`) });
    }
    await service.scan(fixture.authorId);

    const pending = await service.list(fixture.authorId, { status: 'pending', limit: 2 });
    expect(pending.items).toHaveLength(2);
    expect(pending.total).toBeGreaterThanOrEqual(2);
    expect((await service.list(fixture.authorId, { status: 'accepted' })).total).toBe(0);
  });

  it('投递扫描任务：kind=merge_scan 且 dry_run 透传', async () => {
    await service.enqueueScan(fixture.authorId, true);
    expect(createdJobs).toHaveLength(1);
    expect(createdJobs[0]).toMatchObject({
      ownerId: fixture.authorId,
      kind: 'merge_scan',
      input: { dry_run: true }
    });
  });
});
