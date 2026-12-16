// W18 T06 作品私有条目与可见性（真实 PostgreSQL）
// 覆盖：私有创建（home_work_id）、全局列表过滤、作品库可见、全局↔私有切换（标签域重建 + 审计）、
//       被引用时禁止转私有、缺 home_work_id 400、私有条目不可被引用、越权 404。
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeRefsService } from './refs.service';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { WorkService } from '../writing/work.service';

let fixture: WritingFixture;
let entries: KnowledgeEntriesService;
let refs: KnowledgeRefsService;
let originalFlag: boolean;

beforeEach(async () => {
  fixture = await createWritingFixture();
  entries = new KnowledgeEntriesService(fixture.dataSource);
  refs = new KnowledgeRefsService(fixture.dataSource);
  const { env } = await import('../config/env');
  originalFlag = env.KNOWLEDGE_WORK_PRIVATE;
  env.KNOWLEDGE_WORK_PRIVATE = true;
});

afterEach(async () => {
  const { env } = await import('../config/env');
  env.KNOWLEDGE_WORK_PRIVATE = originalFlag;
  await destroyWritingFixture(fixture);
});

async function makeGlobal(title: string): Promise<string> {
  return (await entries.createEntry(fixture.authorId, { scope: 'global', title, text: `${title} 正文内容。` })).id;
}

async function makePrivate(title: string, workId = fixture.workId): Promise<string> {
  return (
    await entries.createEntry(fixture.authorId, {
      scope: 'work',
      work_id: workId,
      visibility: 'work',
      title,
      text: `${title} 私有正文。`
    })
  ).id;
}

describe('KnowledgeEntriesService · 私有条目创建与过滤', () => {
  it('作品私有条目写入 visibility/home_work_id，且不出现在全局列表', async () => {
    await makeGlobal('全局条目');
    const privateId = await makePrivate('私有条目');

    const detail = await entries.getEntry(fixture.authorId, privateId, { scope: 'work' });
    expect(detail).toMatchObject({ visibility: 'work', home_work_id: fixture.workId, kind: 'entry' });

    const globalList = await entries.listEntries(fixture.authorId, { scope: 'global' });
    expect(globalList.items.map((item) => item.id)).not.toContain(privateId);

    const workList = await entries.listEntries(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId
    });
    expect(workList.items.map((item) => item.id)).toContain(privateId);

    // 全局列表统计不含私有条目
    const summary = await entries.summary(fixture.authorId, { work_id: fixture.workId });
    expect(summary.global.entries).toBe(1);
    expect(summary.work?.entries).toBe(1);
  });

  it('开关关闭时忽略 visibility/home_work_id，按旧口径落库', async () => {
    const { env } = await import('../config/env');
    env.KNOWLEDGE_WORK_PRIVATE = false;
    const entry = await entries.createEntry(fixture.authorId, {
      scope: 'global',
      visibility: 'work',
      home_work_id: fixture.workId,
      title: '开关关闭条目',
      text: '开关关闭时按全局条目创建。'
    });
    expect(entry).toMatchObject({ visibility: 'global', home_work_id: null });
    const row = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(row.library_scope).toBe('global');
  });

  it('私有条目不可被作品引用（引用请求静默跳过）', async () => {
    const privateId = await makePrivate('不可引用条目');
    const created = await refs.createRefs(fixture.authorId, fixture.workId, [privateId]);
    expect(created).toEqual([]);
    const listed = await refs.listRefs(fixture.authorId, fixture.workId);
    expect(listed.map((item) => item.title)).not.toContain('不可引用条目');
  });
});

describe('KnowledgeEntriesService · 切换可见性', () => {
  it('私有 → 全局：库位与标签域切换并写审计', async () => {
    const entryId = await makePrivate('转全局条目');
    // 私有条目先加一个作品标签
    await entries.updateEntry(fixture.authorId, entryId, { tags: ['作品标签'] });

    const result = await entries.setVisibility(fixture.authorId, entryId, {
      visibility: 'global',
      confirm: true
    });
    expect(result).toMatchObject({ id: entryId, visibility: 'global', home_work_id: null, library_scope: 'global' });

    const detail = await entries.getEntry(fixture.authorId, entryId, { scope: 'global' });
    expect(detail.tags).toEqual(['作品标签']);
    const globalList = await entries.listEntries(fixture.authorId, { scope: 'global' });
    expect(globalList.items.map((item) => item.id)).toContain(entryId);

    const audit = await fixture.dataSource
      .getRepository(AuditLogEntity)
      .findOneByOrFail({ action: 'knowledge_visibility_change', target_id: entryId });
    expect(audit.detail).toMatchObject({ from: 'work', to: 'global' });
  });

  it('全局 → 私有：仍被引用时 409，解除引用后可切换', async () => {
    const entryId = await makeGlobal('被引用条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [entryId]);

    await expect(
      entries.setVisibility(fixture.authorId, entryId, { visibility: 'work', home_work_id: fixture.workId, confirm: true })
    ).rejects.toMatchObject({ response: { code: 'KNOWLEDGE_ENTRY_REFERENCED' } });

    const refsList = await refs.listRefs(fixture.authorId, fixture.workId);
    const refId = refsList.find((item) => item.title === '被引用条目')!.id;
    await refs.removeRef(fixture.authorId, fixture.workId, refId);

    const result = await entries.setVisibility(fixture.authorId, entryId, {
      visibility: 'work',
      home_work_id: fixture.workId,
      confirm: true
    });
    expect(result).toMatchObject({ visibility: 'work', home_work_id: fixture.workId, library_scope: 'work' });
  });

  it('转私有缺少 home_work_id 返回 400', async () => {
    const entryId = await makeGlobal('缺作品');
    await expect(
      entries.setVisibility(fixture.authorId, entryId, { visibility: 'work', confirm: true })
    ).rejects.toMatchObject({ response: { code: 'KNOWLEDGE_VISIBILITY_WORK_REQUIRED' } });
  });

  it('越权（他人条目）返回 404', async () => {
    const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他人作品',
      description: ''
    });
    const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
    const foreign = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.otherAuthorId,
        library_scope: 'global',
        work_id: null,
        visibility: 'global',
        home_work_id: null,
        entry_type: 'article',
        title: '他人条目',
        title_key: '他人条目',
        original_text: '他人条目正文。',
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)
      })
    );
    await expect(
      entries.setVisibility(fixture.authorId, foreign.id, { visibility: 'work', home_work_id: otherWork.work.id, confirm: true })
    ).rejects.toMatchObject({ response: { statusCode: 404 } });
  });
});
