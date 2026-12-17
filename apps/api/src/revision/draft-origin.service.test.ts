import { randomUUID } from 'node:crypto';
import { Fragment, Slice } from 'prosemirror-model';
import { ReplaceStep } from 'prosemirror-transform';
import { schema } from '@storyforge/editor-schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterDraftOriginEntity } from '../database/chapter-draft-origin.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { env } from '../config/env';
import { DraftOriginService } from './draft-origin.service';
import { RevisionService } from './revision.service';
import { ChapterSaveService } from '../writing/chapter-save.service';
import { changedParagraphPids, paragraphTextMap } from './draft-origin.diff';

// W25b F5 §2.12 草稿可追溯（真实 PostgreSQL）
// 覆盖：段级 diff、只给变化段落写 manual、来源历史链、导入整章、AI 接受写 ai_task、
//       开关关闭不写、越权 404。

let fixture: WritingFixture;
let service: DraftOriginService;
let originalFlag: boolean;

const P1 = randomUUID();
const P2 = randomUUID();

const doc = (paragraphs: Array<{ pid: string; text: string }>) => ({
  type: 'doc',
  content: paragraphs.map((item) => ({
    type: 'paragraph',
    attrs: { pid: item.pid },
    content: item.text ? [{ type: 'text', text: item.text }] : []
  }))
});

beforeEach(async () => {
  fixture = await createWritingFixture();
  originalFlag = env.PLOT_DRAFT_TRACE;
  env.PLOT_DRAFT_TRACE = true;
  service = new DraftOriginService(fixture.dataSource);
  await fixture.dataSource.getRepository(ChapterEntity).update(
    { id: fixture.chapterId },
    { document: doc([{ pid: P1, text: '旧文' }, { pid: P2, text: '未变' }]) as never, version: 1 }
  );
});

afterEach(async () => {
  env.PLOT_DRAFT_TRACE = originalFlag;
  await fixture.dataSource.getRepository(ChapterDraftOriginEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

async function record(before: unknown, after: unknown, sourceType: 'manual' | 'ai_task' = 'manual') {
  return fixture.dataSource.transaction((manager) =>
    service.recordDocumentChange(manager, {
      workId: fixture.workId,
      chapterId: fixture.chapterId,
      sourceType,
      sourceId: sourceType === 'ai_task' ? randomUUID() : null,
      fromVersion: 1,
      toVersion: 2,
      summary: sourceType === 'ai_task' ? '接受 AI 修订' : '手工保存',
      before,
      after
    })
  );
}

describe('draft-origin diff', () => {
  it('只返回新增或文本变化的 pid；无法解析返回 null', () => {
    expect(changedParagraphPids(doc([{ pid: P1, text: 'a' }]), doc([{ pid: P1, text: 'b' }, { pid: P2, text: 'c' }]))).toEqual([
      P1,
      P2
    ]);
    expect(changedParagraphPids(doc([{ pid: P1, text: 'a' }]), doc([{ pid: P1, text: 'a' }]))).toEqual([]);
    expect(changedParagraphPids(null, doc([{ pid: P1, text: 'a' }]))).toEqual([P1]);
    expect(changedParagraphPids(null, { type: 'nope' })).toBeNull();
    expect(paragraphTextMap(doc([{ pid: P1, text: '雨夜' }]))!.get(P1)).toBe('雨夜');
  });
});

describe('DraftOriginService · 记录与历史', () => {
  it('手工保存只给变化段落写 manual，未变段落保留原来源', async () => {
    const before = doc([{ pid: P1, text: '旧文' }, { pid: P2, text: '未变' }]);
    const after = doc([{ pid: P1, text: '新文' }, { pid: P2, text: '未变' }]);
    expect(await record(before, after)).toBe(1);

    const list = await service.list(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(list.origins).toHaveLength(1);
    expect(list.origins[0]).toMatchObject({
      paragraph_pid: P1,
      source_type: 'manual',
      source_id: null,
      from_version: 1,
      to_version: 2,
      superseded_at: null
    });

    // 再改一次：旧当前行被替代，历史链保留
    await record(after, doc([{ pid: P1, text: '再改' }, { pid: P2, text: '未变' }]));
    const current = await service.list(fixture.authorId, fixture.workId, fixture.chapterId, P1);
    expect(current.origins).toHaveLength(1);
    const history = await service.history(fixture.authorId, fixture.workId, fixture.chapterId, P1);
    expect(history.origins).toHaveLength(2);
    expect(history.origins.filter((item) => item.superseded_at !== null)).toHaveLength(1);
  });

  it('导入整章记为 import 并共享批次 id', async () => {
    const batchId = randomUUID();
    await fixture.dataSource.transaction((manager) =>
      service.recordChapterImport(manager, {
        workId: fixture.workId,
        chapterId: fixture.chapterId,
        fromVersion: 0,
        toVersion: 0,
        after: doc([{ pid: P1, text: '导入一' }, { pid: P2, text: '导入二' }]),
        importBatchId: batchId
      })
    );
    const list = await service.list(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(list.origins).toHaveLength(2);
    expect(list.origins.every((item) => item.source_type === 'import' && item.source_id === batchId)).toBe(true);
  });

  it('开关关闭不写；越权 404', async () => {
    env.PLOT_DRAFT_TRACE = false;
    expect(await record(doc([{ pid: P1, text: 'a' }]), doc([{ pid: P1, text: 'b' }]))).toBe(0);
    expect(await fixture.dataSource.getRepository(ChapterDraftOriginEntity).countBy({ chapter_id: fixture.chapterId })).toBe(0);

    await expect(service.list(fixture.otherAuthorId, fixture.workId, fixture.chapterId)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      service.history(fixture.otherAuthorId, fixture.workId, fixture.chapterId, P1)
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('DraftOriginService · 写入点集成', () => {
  it('章节保存只给文本变化段落写 manual', async () => {
    env.PLOT_DRAFT_TRACE = true;
    const save = new ChapterSaveService(fixture.dataSource, service);
    const operations = [new ReplaceStep(1, 1, new Slice(Fragment.from(schema.text('新')), 0, 0)).toJSON()];
    await save.save(fixture.authorId, fixture.workId, fixture.chapterId, {
      change_id: randomUUID(),
      client_id: fixture.clientId,
      sequence: 1,
      base_version: 1,
      operations
    });
    const list = await service.list(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(list.origins).toHaveLength(1);
    expect(list.origins[0]).toMatchObject({ paragraph_pid: P1, source_type: 'manual' });
  });

  it('接受 AI 修订写 ai_task 与任务 id', async () => {
    const tasks = fixture.dataSource.getRepository(AiTaskEntity);
    const task = await tasks.save(
      tasks.create({
        id: randomUUID(),
        idempotency_key: `draft-origin-${randomUUID()}`,
        work_id: fixture.workId,
        chapter_id: fixture.chapterId,
        scope: 'chapter',
        tool: 'continue',
        agent_id: null,
        input_summary: {},
        base_version: 1,
        status: 'succeeded',
        created_by: fixture.authorId
      })
    );
    const revisions = new RevisionService(fixture.dataSource, { record: async () => undefined } as never, service);
    const operation = new ReplaceStep(1, 1, new Slice(Fragment.from(schema.text('AI')), 0, 0)).toJSON();
    const created = await revisions.createRevisionSet(fixture.authorId, fixture.workId, fixture.chapterId, {
      base_version: 1,
      actor_type: 'ai',
      operations: [operation]
    });
    await fixture.dataSource.getRepository(AiTaskEntity).update({ id: task.id }, { result_revision_set_id: created.revision_set.id });
    await revisions.resolveOperation(fixture.authorId, fixture.workId, created.revision_set.id, 0, 'accept');

    const list = await service.list(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(list.origins).toHaveLength(1);
    expect(list.origins[0]).toMatchObject({ paragraph_pid: P1, source_type: 'ai_task', source_id: task.id });
  });
});
