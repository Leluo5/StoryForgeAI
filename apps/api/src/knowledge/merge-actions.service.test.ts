// W18 T02 合并 / 撤销 / 失效引用清理（真实 PostgreSQL）
// 覆盖：接受建议迁移标签/引用/关联并软删来源、忽略、30 天内撤销恢复、过期撤销 409、
//       无快照 404、跨库合并 409、失效引用清理 dry_run 预览与真实删除（只删引用不删条目）。
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeRefsService } from './refs.service';
import { KnowledgeMergeActionsService } from './merge-actions.service';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import { KnowledgeMergeSuggestionEntity } from '../database/knowledge-merge-suggestion.entity';
import { KnowledgeMergeSnapshotEntity } from '../database/knowledge-merge-snapshot.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';

let fixture: WritingFixture;
let entries: KnowledgeEntriesService;
let refs: KnowledgeRefsService;
let actions: KnowledgeMergeActionsService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  entries = new KnowledgeEntriesService(fixture.dataSource);
  refs = new KnowledgeRefsService(fixture.dataSource);
  actions = new KnowledgeMergeActionsService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

async function makeEntry(title: string, tags: string[] = []): Promise<string> {
  const created = await entries.createEntry(fixture.authorId, {
    scope: 'global',
    title,
    text: `${title} 的正文内容，用于合并测试。`,
    ...(tags.length > 0 ? { tags } : {})
  });
  return created.id;
}

async function addSuggestion(
  sourceEntryId: string,
  targetEntryId: string,
  overrides: Partial<KnowledgeMergeSuggestionEntity> = {}
): Promise<KnowledgeMergeSuggestionEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeMergeSuggestionEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      author_id: fixture.authorId,
      source_entry_id: sourceEntryId,
      target_entry_id: targetEntryId,
      score: '0.9500',
      status: 'pending',
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      ...overrides
    })
  );
}

async function addLink(sourceEntryId: string, targetEntryId: string): Promise<string> {  const repo = fixture.dataSource.getRepository(KnowledgeEntryLinkEntity);
  return (
    await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.authorId,
        library_scope: 'global',
        work_id: null,
        source_entry_id: sourceEntryId,
        target_entry_id: targetEntryId,
        kind: 'manual',
        score: null,
        created_by: fixture.authorId
      })
    )
  ).id;
}

describe('KnowledgeMergeActionsService · 接受合并', () => {
  it('标签/引用/关联迁移到目标，来源软删并写入 30 天快照', async () => {
    const source = await makeEntry('来源条目', ['主题甲', '主题乙']);
    const target = await makeEntry('目标条目', ['主题甲']);
    const third = await makeEntry('第三个条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [source]);
    const linkId = await addLink(source, third);
    const suggestion = await addSuggestion(source, target);

    const result = await actions.accept(fixture.authorId, suggestion.id);

    expect(result).toMatchObject({
      suggestion_id: suggestion.id,
      moved_tags: 1,
      moved_refs: 1,
      moved_links: 1
    });
    expect(result.undo_expires_at).toBeTruthy();

    // 目标拿到来源独有标签，来源软删
    const targetDetail = await entries.getEntry(fixture.authorId, target, { scope: 'global' });
    expect([...targetDetail.tags].sort()).toEqual(['主题乙', '主题甲'].sort());
    const sourceRow = await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: source });
    expect(sourceRow.deleted_at).not.toBeNull();

    // 引用改指目标
    const ref = await fixture.dataSource
      .getRepository(KnowledgeWorkRefEntity)
      .findOneByOrFail({ work_id: fixture.workId, entry_id: target });
    expect(ref).toBeTruthy();

    // 关联改指目标
    const link = await fixture.dataSource
      .getRepository(KnowledgeEntryLinkEntity)
      .findOneByOrFail({ id: linkId });
    expect(link.source_entry_id).toBe(target);

    // 建议 accepted + 快照留痕
    const suggestionRow = await fixture.dataSource
      .getRepository(KnowledgeMergeSuggestionEntity)
      .findOneByOrFail({ id: suggestion.id });
    expect(suggestionRow.status).toBe('accepted');
    const snapshot = await fixture.dataSource
      .getRepository(KnowledgeMergeSnapshotEntity)
      .findOneByOrFail({ suggestion_id: suggestion.id });
    expect(snapshot.source_entry_id).toBe(source);
    expect(snapshot.undone_at).toBeNull();
  });

  it('重复接受同一建议返回 409', async () => {
    const source = await makeEntry('甲条目');
    const target = await makeEntry('乙条目');
    const suggestion = await addSuggestion(source, target);

    await actions.accept(fixture.authorId, suggestion.id);
    await expect(actions.accept(fixture.authorId, suggestion.id)).rejects.toMatchObject({
      response: { code: 'KNOWLEDGE_MERGE_SUGGESTION_NOT_PENDING' }
    });
  });

  it('跨库（全局 ↔ 作品）合并返回 409', async () => {
    const source = await makeEntry('全局条目');
    const workEntry = await entries.createEntry(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      title: '作品条目',
      text: '作品库条目正文。'
    });
    const suggestion = await addSuggestion(source, workEntry.id);

    await expect(actions.accept(fixture.authorId, suggestion.id)).rejects.toMatchObject({
      response: { code: 'KNOWLEDGE_MERGE_SCOPE_MISMATCH' }
    });
  });
});

describe('KnowledgeMergeActionsService · 忽略', () => {
  it('忽略只改建议状态，不动条目', async () => {
    const source = await makeEntry('来源甲');
    const target = await makeEntry('目标乙');
    const suggestion = await addSuggestion(source, target);

    const result = await actions.ignore(fixture.authorId, suggestion.id);
    expect(result).toEqual({ suggestion_id: suggestion.id, status: 'ignored' });

    const sourceRow = await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: source });
    expect(sourceRow.deleted_at).toBeNull();
  });
});

describe('KnowledgeMergeActionsService · 撤销合并', () => {
  it('30 天内撤销恢复来源条目、标签、引用与关联', async () => {
    const source = await makeEntry('来源条目', ['主题甲', '主题乙']);
    const target = await makeEntry('目标条目', ['主题甲']);
    const third = await makeEntry('第三个条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [source]);
    const linkId = await addLink(source, third);
    const suggestion = await addSuggestion(source, target);

    await actions.accept(fixture.authorId, suggestion.id);
    const undo = await actions.undo(fixture.authorId, target);

    expect(undo).toMatchObject({
      entry_id: source,
      target_entry_id: target,
      restored_tags: 2,
      restored_refs: 1,
      restored_links: 1
    });

    const sourceDetail = await entries.getEntry(fixture.authorId, source, { scope: 'global' });
    expect([...sourceDetail.tags].sort()).toEqual(['主题乙', '主题甲'].sort());
    const targetDetail = await entries.getEntry(fixture.authorId, target, { scope: 'global' });
    expect(targetDetail.tags).toEqual(['主题甲']);

    const ref = await fixture.dataSource
      .getRepository(KnowledgeWorkRefEntity)
      .findOneByOrFail({ work_id: fixture.workId, entry_id: source });
    expect(ref).toBeTruthy();
    const link = await fixture.dataSource
      .getRepository(KnowledgeEntryLinkEntity)
      .findOneByOrFail({ id: linkId });
    expect(link.source_entry_id).toBe(source);
  });

  it('超过 30 天窗口撤销返回 409', async () => {
    const source = await makeEntry('来源甲');
    const target = await makeEntry('目标乙');
    const suggestion = await addSuggestion(source, target);
    await actions.accept(fixture.authorId, suggestion.id);
    await fixture.dataSource
      .getRepository(KnowledgeMergeSnapshotEntity)
      .update({ suggestion_id: suggestion.id }, { undo_expires_at: new Date(Date.now() - 1000) });

    await expect(actions.undo(fixture.authorId, target)).rejects.toMatchObject({
      response: { code: 'KNOWLEDGE_MERGE_UNDO_EXPIRED' }
    });
  });

  it('没有合并记录时撤销返回 404', async () => {
    const target = await makeEntry('无快照条目');
    await expect(actions.undo(fixture.authorId, target)).rejects.toMatchObject({
      response: { statusCode: 404 }
    });
  });
});

describe('KnowledgeMergeActionsService · 失效引用清理', () => {
  it('dry_run 只预览不删除，显式 dry_run=false 才删引用且保留条目', async () => {
    const entry = await makeEntry('被引用条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [entry]);
    await entries.softDelete(fixture.authorId, entry);

    const preview = await actions.cleanupRefs(fixture.authorId, {});
    expect(preview).toMatchObject({ dry_run: true, scanned: 1, invalid: 1, deleted: 0 });
    expect(preview.candidates[0]).toMatchObject({
      entry_id: entry,
      title: '被引用条目',
      status: 'source_deleted'
    });
    expect(
      await fixture.dataSource.getRepository(KnowledgeWorkRefEntity).countBy({ work_id: fixture.workId })
    ).toBe(1);

    const cleaned = await actions.cleanupRefs(fixture.authorId, { dry_run: false });
    expect(cleaned).toMatchObject({ dry_run: false, invalid: 1, deleted: 1 });
    expect(
      await fixture.dataSource.getRepository(KnowledgeWorkRefEntity).countBy({ work_id: fixture.workId })
    ).toBe(0);
    // 条目本身仍在回收站，不被清理动作影响
    const row = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry });
    expect(row.deleted_at).not.toBeNull();
  });

  it('来源被彻底删除（entry_id 为空）的引用标记 invalid', async () => {
    const entry = await makeEntry('将彻底删除条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [entry]);
    await fixture.dataSource.query('UPDATE knowledge_work_refs SET entry_id = NULL WHERE work_id = $1', [
      fixture.workId
    ]);

    const preview = await actions.cleanupRefs(fixture.authorId, { dry_run: true });
    expect(preview.candidates[0]).toMatchObject({ entry_id: null, status: 'invalid' });
  });

  it('按作品过滤时只统计指定作品', async () => {
    const entry = await makeEntry('跨作品条目');
    await refs.createRefs(fixture.authorId, fixture.workId, [entry]);
    await entries.softDelete(fixture.authorId, entry);

    const otherScoped = await actions.cleanupRefs(fixture.authorId, {
      dry_run: true,
      work_id: randomUUID()
    });
    expect(otherScoped).toMatchObject({ scanned: 0, invalid: 0, deleted: 0, work_id: otherScoped.work_id });
  });
});
