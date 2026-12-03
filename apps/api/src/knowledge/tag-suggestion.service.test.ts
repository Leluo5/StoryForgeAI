// M3c-5 T05 标签建议服务单测（真实 PostgreSQL）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2、§3.2、§8.1
// 覆盖：入队参数校验（空 / 超上限 / 越权 404）、作业状态流转、建议表写入与查询。
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeJobService } from './jobs.processor';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';

let fixture: WritingFixture;
let entries: KnowledgeEntriesService;
let jobs: KnowledgeJobService;
let service: KnowledgeTagSuggestionService;
let queueAdds: string[];

// 内存队列：只记录入队，不依赖真实 Redis
const fakeQueue = {
  async add(jobId: string): Promise<void> {
    queueAdds.push(jobId);
  },
  async close(): Promise<void> {}
};

beforeEach(async () => {
  fixture = await createWritingFixture();
  queueAdds = [];
  entries = new KnowledgeEntriesService(fixture.dataSource);
  jobs = new KnowledgeJobService(fixture.dataSource, fakeQueue);
  service = new KnowledgeTagSuggestionService(fixture.dataSource, jobs);
});

afterEach(() => destroyWritingFixture(fixture));

async function createEntry(text: string): Promise<string> {
  const entry = await entries.createEntry(fixture.authorId, {
    scope: 'global',
    text,
    allow_structure: false
  } as Parameters<KnowledgeEntriesService['createEntry']>[1]);
  return entry.id;
}

describe('KnowledgeTagSuggestionService · 入队参数校验', () => {
  it('空列表 → 400', async () => {
    await expect(service.enqueueBatchSuggest(fixture.authorId, [])).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(queueAdds).toEqual([]);
  });

  it('超过 200 条 → 400，且不查库不入队', async () => {
    const ids = Array.from({ length: 201 }, () => randomUUID());
    await expect(service.enqueueBatchSuggest(fixture.authorId, ids)).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(queueAdds).toEqual([]);
  });

  it('条目不存在 / 属于他人 → 404（不泄露存在性）', async () => {
    const entryId = await createEntry('归属校验条目');
    await expect(service.enqueueBatchSuggest(fixture.otherAuthorId, [entryId])).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      service.enqueueBatchSuggest(fixture.authorId, [randomUUID()])
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(queueAdds).toEqual([]);
  });

  it('去重后入队：kind=tag_suggest、queued、只入队一次', async () => {
    const entryId = await createEntry('入队成功条目');
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entryId, entryId]);

    expect(job.kind).toBe('tag_suggest');
    expect(job.status).toBe('queued');
    expect(job.library_scope).toBe('global');
    expect((job.input as { entry_ids: string[] }).entry_ids).toEqual([entryId]);
    expect(queueAdds).toEqual([job.id]);
  });

  it('全部条目同属一个作品时落作品域作业', async () => {
    const entry = await entries.createEntry(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      text: '作品域建议条目',
      allow_structure: false
    } as Parameters<KnowledgeEntriesService['createEntry']>[1]);
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entry.id]);
    expect(job.library_scope).toBe('work');
    expect(job.work_id).toBe(fixture.workId);
  });
});

describe('KnowledgeTagSuggestionService · 作业状态流转', () => {
  it('queued → running → succeeded，result 记录建议统计', async () => {
    const entryId = await createEntry('状态流转条目');
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entryId]);

    const running = await jobs.startRunning(job.id);
    expect(running.status).toBe('running');

    const done = await jobs.finishSucceeded(job.id, { suggested: 2, written: 0, entry_count: 1 });
    expect(done.status).toBe('succeeded');
    expect(done.result).toEqual({ suggested: 2, written: 0, entry_count: 1 });
    expect(done.finished_at).not.toBeNull();
  });
});

describe('KnowledgeTagSuggestionService · 建议表持久化与查询', () => {
  it('写入待处理建议并按 created_at 倒序查询', async () => {
    const entryId = await createEntry('建议落库条目');
    const written = await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '玄幻', slug: '玄幻', category: 'theme', confidence: 0.9, source: 'rule' },
      {
        name: '伏笔',
        slug: '伏笔',
        category: 'craft',
        confidence: 0.75,
        source: 'llm',
        reason: '开篇埋线'
      }
    ]);
    expect(written).toHaveLength(2);

    const list = await service.listSuggestions(fixture.authorId, entryId);
    expect(list).toHaveLength(2);
    const byName = new Map(list.map((item) => [item.name, item]));
    expect(byName.get('玄幻')).toMatchObject({
      category: 'theme',
      confidence: 0.9,
      source: 'rule',
      status: 'pending',
      reason: null
    });
    expect(byName.get('伏笔')).toMatchObject({
      confidence: 0.75,
      source: 'llm',
      reason: '开篇埋线'
    });
  });

  it('再次写入替换旧 pending 建议，其他状态不受影响', async () => {
    const entryId = await createEntry('建议替换条目');
    await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '旧建议', slug: '旧建议', category: 'custom', confidence: 0.6, source: 'rule' }
    ]);
    const replaced = await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '新建议', slug: '新建议', category: 'custom', confidence: 0.8, source: 'both' }
    ]);
    expect(replaced).toHaveLength(1);

    const pending = await service.listSuggestions(fixture.authorId, entryId, 'pending');
    expect(pending.map((item) => item.name)).toEqual(['新建议']);
    expect(await service.listSuggestions(fixture.authorId, entryId, 'accepted')).toEqual([]);
  });

  it('查询他人条目建议 → 404', async () => {
    const entryId = await createEntry('查询越权条目');
    await expect(
      service.listSuggestions(fixture.otherAuthorId, entryId)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('写入他人条目建议 → 404', async () => {
    const entryId = await createEntry('写入越权条目');
    await expect(
      service.persistSuggestions(fixture.otherAuthorId, entryId, [
        { name: '越权', slug: '越权', category: 'custom', confidence: 0.5, source: 'rule' }
      ])
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
