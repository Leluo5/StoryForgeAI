// M3c-5 T11 引用计数（真实 PostgreSQL）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §3.1、§5.5；03-任务规划.md T11
// 覆盖：批量聚合与逐条 GROUP BY 一致、空数组不查库、0 计数不输出、owner 权限过滤、列表仅一次聚合。
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeRefsService } from './refs.service';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkService } from '../writing/work.service';

let fixture: WritingFixture;
let entries: KnowledgeEntriesService;
let refs: KnowledgeRefsService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  entries = new KnowledgeEntriesService(fixture.dataSource);
  refs = new KnowledgeRefsService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

async function makeEntry(title: string, text: string): Promise<string> {
  return (await entries.createEntry(fixture.authorId, { scope: 'global', title, text })).id;
}

async function makeWork(authorId: string, title: string): Promise<string> {
  return (await new WorkService(fixture.dataSource).create(authorId, { title, description: '' })).work.id;
}

// 逐条 GROUP BY 基线（与批量结果对照）
async function singleEntryCount(ownerId: string, entryId: string): Promise<number> {
  const rows: Array<{ c: number }> = await fixture.dataSource.query(
    'SELECT COUNT(DISTINCT work_id)::int AS c FROM knowledge_work_refs WHERE owner_id = $1 AND entry_id = $2',
    [ownerId, entryId]
  );
  return rows[0]?.c ?? 0;
}

describe('引用计数（T11）', () => {
  it('批量结果与逐条 GROUP BY 对照一致（按不同作品去重）', async () => {
    const e1 = await makeEntry('条目一', '条目一正文，引用计数测试。');
    const e2 = await makeEntry('条目二', '条目二正文，引用计数测试。');
    const secondWork = await makeWork(fixture.authorId, '第二作品');

    await refs.createRefs(fixture.authorId, fixture.workId, [e1, e2]);
    await refs.createRefs(fixture.authorId, secondWork, [e1]);

    const batch = await refs.countReferencesByEntryIds(fixture.authorId, [e1, e2]);
    expect(batch.get(e1)).toBe(2);
    expect(batch.get(e2)).toBe(1);
    expect(batch.get(e1)).toBe(await singleEntryCount(fixture.authorId, e1));
    expect(batch.get(e2)).toBe(await singleEntryCount(fixture.authorId, e2));
  });

  it('空数组返回空 Map 且不发起查询', async () => {
    const spy = vi.spyOn(fixture.dataSource, 'getRepository');
    const counts = await refs.countReferencesByEntryIds(fixture.authorId, []);
    expect(counts.size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('列表与详情仅对 >0 的条目输出 ref_work_count（0 不显示）', async () => {
    const referenced = await makeEntry('被引用条目', '被引用条目正文。');
    const zero = await makeEntry('零引用条目', '零引用条目正文。');
    const secondWork = await makeWork(fixture.authorId, '第二作品');
    await refs.createRefs(fixture.authorId, fixture.workId, [referenced]);
    await refs.createRefs(fixture.authorId, secondWork, [referenced]);

    const list = await entries.listEntries(fixture.authorId, { scope: 'global' });
    const byId = new Map(list.items.map((item) => [item.id, item]));
    expect(byId.get(referenced)!.ref_work_count).toBe(2);
    expect(byId.get(zero)).not.toHaveProperty('ref_work_count');

    const detailReferenced = await entries.getEntry(fixture.authorId, referenced, { scope: 'global' });
    expect(detailReferenced.ref_work_count).toBe(2);
    const detailZero = await entries.getEntry(fixture.authorId, zero, { scope: 'global' });
    expect(detailZero).not.toHaveProperty('ref_work_count');
  });

  it('只统计当前作者的引用（跨作者引用不可见）', async () => {
    const entry = await makeEntry('共享计数条目', '共享计数正文。');
    const mySecondWork = await makeWork(fixture.authorId, '我的第二作品');
    await refs.createRefs(fixture.authorId, fixture.workId, [entry]);
    await refs.createRefs(fixture.authorId, mySecondWork, [entry]);

    // 直接插入一条「他人」引用行，验证 owner 过滤
    const otherWork = await makeWork(fixture.otherAuthorId, '他人作品');
    const repo = fixture.dataSource.getRepository(KnowledgeWorkRefEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.otherAuthorId,
        work_id: otherWork,
        entry_id: entry,
        snapshot_title: '他人引用',
        snapshot_type: 'article',
        snapshot_tags: [],
        snapshot_excerpt: '',
        snapshot_structured: null,
        favorite: false,
        pinned: false,
        pinned_at: null,
        added_by: fixture.otherAuthorId
      })
    );

    const counts = await entries.countReferencesByEntryIds(fixture.authorId, [entry]);
    expect(counts.get(entry)).toBe(2);
    expect(await singleEntryCount(fixture.authorId, entry)).toBe(2);
    // 不加 owner 过滤时为 3，证明过滤生效
    const all: Array<{ c: number }> = await fixture.dataSource.query(
      'SELECT COUNT(DISTINCT work_id)::int AS c FROM knowledge_work_refs WHERE entry_id = $1',
      [entry]
    );
    expect(all[0]!.c).toBe(3);
  });

  it('列表对当前页只调用一次批量聚合（无 N+1）', async () => {
    await makeEntry('计数A', '计数A正文。');
    await makeEntry('计数B', '计数B正文。');

    const spy = vi.spyOn(entries, 'countReferencesByEntryIds');
    await entries.listEntries(fixture.authorId, { scope: 'global' });

    expect(spy).toHaveBeenCalledTimes(1);
    expect((spy.mock.calls[0]![1] as string[]).length).toBe(2);
    spy.mockRestore();
  });
});
