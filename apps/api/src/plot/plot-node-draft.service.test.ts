import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { replaceDocumentOperations } from '@storyforge/editor-schema';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { env } from '../config/env';
import { RevisionService } from '../revision/revision.service';
import { PlotHealthService } from './plot-health.service';
import { PlotNodeDraftService } from './plot-node-draft.service';
import { PlotTreeService } from './plot-tree.service';

// W17 T08 节点到正文服务测试（真实 PostgreSQL；AI 任务创建用桩隔离队列）
// 覆盖：上下文来源字段、前置节点、归属角色、跨作品章节 404、
// 接受后建 draft 锚点并重算状态、重复接受幂等、开关关闭 / 无变化不建锚点。

let fixture: WritingFixture;
let service: PlotNodeDraftService;
let health: PlotHealthService;
let treeId: string;
let rootId: string;
let parentId: string;
let nodeId: string;
let originalFlag: boolean;

const audit = { record: vi.fn(async () => undefined) };
const createTask = vi.fn();

function fakeTask(overrides: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    work_id: fixture.workId,
    chapter_id: fixture.chapterId,
    scope: 'chapter',
    tool: 'continue',
    agent_id: null,
    input_summary: {},
    base_version: 1,
    status: 'queued',
    event_seq: 0,
    result_revision_set_id: null,
    error: null,
    attempts: 0,
    created_by: fixture.authorId,
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

function doc(blocks: Array<{ pid: string; text: string }>) {
  return {
    type: 'doc',
    content: blocks.map((block) => ({
      type: 'paragraph',
      attrs: { pid: block.pid },
      content: block.text ? [{ type: 'text', text: block.text }] : []
    }))
  };
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  originalFlag = env.PLOT_NODE_DRAFT;
  env.PLOT_NODE_DRAFT = true;
  audit.record.mockClear();
  createTask.mockReset();
  createTask.mockImplementation(async () => ({ task: fakeTask(), created: true }));

  health = new PlotHealthService(fixture.dataSource, audit as never);
  service = new PlotNodeDraftService(
    fixture.dataSource,
    { createTask } as never,
    audit as never,
    health
  );

  const treeService = new PlotTreeService(fixture.dataSource, audit as never);
  const tree = await treeService.createTree(fixture.authorId, fixture.workId, { title: '主线' });
  treeId = tree.tree!.id;
  rootId = (await treeService.createNode(fixture.authorId, fixture.workId, {
    title: '开端',
    summary: '接到委托',
    content: '开端正文',
    position: { x: 0, y: 0 }
  })).node.id;
  parentId = (await treeService.createNode(fixture.authorId, fixture.workId, {
    title: '线索',
    content: '线索正文',
    parent_id: rootId,
    position: { x: 100, y: 0 }
  })).node.id;
  nodeId = (await treeService.createNode(fixture.authorId, fixture.workId, {
    title: '雨夜追踪',
    summary: '主角追查失踪案',
    content: '节点正文',
    parent_id: parentId,
    position: { x: 200, y: 0 }
  })).node.id;
});

afterEach(async () => {
  env.PLOT_NODE_DRAFT = originalFlag;
  await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

async function seedOwner(name: string, identity: string): Promise<string> {
  const character = await fixture.dataSource.getRepository(CharacterEntity).save(
    fixture.dataSource.getRepository(CharacterEntity).create({
      id: randomUUID(),
      work_id: fixture.workId,
      name,
      name_key: name,
      identity,
      personality: '',
      experience: '',
      attributes: [],
      status: 'active',
      origin: 'manual',
      version: 1
    })
  );
  await fixture.dataSource.getRepository(PlotNodeCharacterOwnerEntity).save(
    fixture.dataSource.getRepository(PlotNodeCharacterOwnerEntity).create({
      id: randomUUID(),
      work_id: fixture.workId,
      node_id: nodeId,
      character_id: character.id,
      is_exclusive: false
    })
  );
  return character.id;
}

async function seedDraftTask(inputSummary: Record<string, unknown>, revisionSetId: string): Promise<string> {
  const repository = fixture.dataSource.getRepository(AiTaskEntity);
  const task = await repository.save(
    repository.create({
      id: randomUUID(),
      idempotency_key: `draft-${randomUUID()}`,
      work_id: fixture.workId,
      chapter_id: fixture.chapterId,
      scope: 'chapter',
      tool: 'continue',
      agent_id: null,
      input_summary: inputSummary,
      base_version: 1,
      status: 'succeeded',
      event_seq: 1,
      result_revision_set_id: revisionSetId,
      error: null,
      attempts: 1,
      created_by: fixture.authorId
    })
  );
  return task.id;
}

describe('PlotNodeDraftService · 起草任务上下文', () => {
  it('写来源节点/版本/前置节点，并带入归属角色快照', async () => {
    const characterId = await seedOwner('沈砚', '冷静的捕快');
    const tree = await fixture.dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ id: treeId });

    const response = await service.createDraft(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      tool: 'continue'
    });

    expect(createTask).toHaveBeenCalledTimes(1);
    const [, workId, chapterId, request] = createTask.mock.calls[0]!;
    expect(workId).toBe(fixture.workId);
    expect(chapterId).toBe(fixture.chapterId);
    expect(request.tool).toBe('continue');
    expect(request.idempotency_key).toContain(`plot-node-draft:${nodeId}:${fixture.chapterId}:`);

    expect(request.input_summary).toMatchObject({
      sourceNodeId: nodeId,
      sourceNodeVersion: tree.version,
      precedingNodeIds: [rootId, parentId],
      character_ids: [characterId]
    });
    const context = request.input_summary.plot_node_draft;
    expect(context.node).toMatchObject({ id: nodeId, title: '雨夜追踪', summary: '主角追查失踪案' });
    expect(context.preceding.map((item: { title: string }) => item.title)).toEqual(['开端', '线索']);
    expect(context.characters).toEqual([{ character_id: characterId, name: '沈砚', one_line: '冷静的捕快' }]);
    expect(response).toMatchObject({
      node_id: nodeId,
      chapter_id: fixture.chapterId,
      source_node_version: tree.version
    });
    expect(audit.record).toHaveBeenCalledWith(
      fixture.authorId,
      'plot_node_draft_create',
      'ai_task',
      response.task_id,
      expect.objectContaining({ node_id: nodeId, chapter_id: fixture.chapterId }),
      fixture.workId
    );
  });

  it('跨作品章节与不存在节点返回 404，不创建任务', async () => {
    await expect(
      service.createDraft(fixture.authorId, fixture.workId, nodeId, {
        chapter_id: randomUUID(),
        tool: 'continue'
      })
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      service.createDraft(fixture.otherAuthorId, fixture.workId, nodeId, {
        chapter_id: fixture.chapterId,
        tool: 'continue'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(createTask).not.toHaveBeenCalled();
  });
});

describe('PlotNodeDraftService · 接受后锚点回写', () => {
  it('接受后按首个变更段落建 draft 锚点，并重算节点落笔状态', async () => {
    const revisionSetId = randomUUID();
    const taskId = await seedDraftTask(
      { sourceNodeId: nodeId, sourceNodeVersion: 1, precedingNodeIds: [] },
      revisionSetId
    );
    const before = doc([{ pid: 'p1', text: '旧文' }]);
    const after = doc([{ pid: 'p1', text: '旧文' }, { pid: 'p2', text: 'AI 起草正文' }]);

    const result = await service.writeAcceptedAnchors(fixture.dataSource.manager, {
      authorId: fixture.authorId,
      workId: fixture.workId,
      revisionSetId,
      chapterId: fixture.chapterId,
      beforeDocument: before,
      afterDocument: after
    });

    expect(result.created).toBe(true);
    const anchor = await fixture.dataSource
      .getRepository(PlotNodeTextAnchorEntity)
      .findOneByOrFail({ id: result.anchor_id! });
    expect(anchor).toMatchObject({
      node_id: nodeId,
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p2',
      excerpt: 'AI 起草正文',
      source: 'draft',
      status: 'active'
    });
    const node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: nodeId });
    expect(node.derived_status).toBe('written');
    expect(audit.record).toHaveBeenCalledWith(
      fixture.authorId,
      'plot_anchor_create',
      'plot_text_anchor',
      result.anchor_id,
      expect.objectContaining({ source: 'draft', task_id: taskId }),
      fixture.workId,
      expect.anything()
    );

    // 重复接受幂等：同段落不再建第二条
    const again = await service.writeAcceptedAnchors(fixture.dataSource.manager, {
      authorId: fixture.authorId,
      workId: fixture.workId,
      revisionSetId,
      chapterId: fixture.chapterId,
      beforeDocument: before,
      afterDocument: after
    });
    expect(again.created).toBe(false);
    expect(await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).countBy({ node_id: nodeId })).toBe(1);
  });

  it('开关关闭、正文无变化或任务无来源节点时均不建锚点（拒绝无副作用）', async () => {
    const revisionSetId = randomUUID();
    await seedDraftTask({ sourceNodeId: nodeId }, revisionSetId);
    const unchanged = doc([{ pid: 'p1', text: '正文' }]);
    const input = {
      authorId: fixture.authorId,
      workId: fixture.workId,
      revisionSetId,
      chapterId: fixture.chapterId,
      beforeDocument: unchanged,
      afterDocument: unchanged
    };

    expect((await service.writeAcceptedAnchors(fixture.dataSource.manager, input)).created).toBe(false);

    env.PLOT_NODE_DRAFT = false;
    const changed = doc([{ pid: 'p2', text: '新正文' }]);
    expect(
      (await service.writeAcceptedAnchors(fixture.dataSource.manager, { ...input, afterDocument: changed })).created
    ).toBe(false);
    env.PLOT_NODE_DRAFT = true;

    const plainRevisionSetId = randomUUID();
    await seedDraftTask({ chapter_id: fixture.chapterId }, plainRevisionSetId);
    expect(
      (
        await service.writeAcceptedAnchors(fixture.dataSource.manager, {
          ...input,
          revisionSetId: plainRevisionSetId,
          afterDocument: changed
        })
      ).created
    ).toBe(false);

    expect(await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).countBy({ node_id: nodeId })).toBe(0);
  });
});

describe('PlotNodeDraftService · 修订接受链路', () => {
  async function setChapterDoc(document: unknown): Promise<void> {
    await fixture.dataSource.getRepository(ChapterEntity).update(
      { id: fixture.chapterId },
      { document: document as never, version: 1, content_hash: '0'.repeat(64) }
    );
  }

  async function seedAiRevisionSet(baseDocument: unknown, candidateDocument: unknown): Promise<string> {
    const operations = replaceDocumentOperations(baseDocument, candidateDocument);
    const repository = fixture.dataSource.getRepository(RevisionSetEntity);
    const set = await repository.save(
      repository.create({
        id: randomUUID(),
        chapter_id: fixture.chapterId,
        base_version: 1,
        actor_type: 'ai',
        actor_id: null,
        operations: operations.map((step, index) => ({ index, step, status: 'pending' })),
        status: 'pending',
        ai_set: true
      })
    );
    return set.id;
  }

  it('接受起草修订时由 RevisionService 回写锚点；拒绝不建锚点', async () => {
    const base = doc([{ pid: 'p1', text: '旧文' }]);
    await setChapterDoc(base);
    const revision = new RevisionService(fixture.dataSource, audit as never, service);

    const acceptSetId = await seedAiRevisionSet(base, doc([
      { pid: 'p1', text: '旧文' },
      { pid: 'p2', text: '接受的起草正文' }
    ]));
    await seedDraftTask({ sourceNodeId: nodeId }, acceptSetId);
    await revision.resolveOperation(fixture.authorId, fixture.workId, acceptSetId, 0, 'accept');

    const anchors = await fixture.dataSource
      .getRepository(PlotNodeTextAnchorEntity)
      .findBy({ node_id: nodeId });
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({ source: 'draft', excerpt: '接受的起草正文' });
    const chapter = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    expect(chapter.version).toBe(2);

    await setChapterDoc(base);
    const rejectSetId = await seedAiRevisionSet(base, doc([{ pid: 'p1', text: '被拒绝的改写' }]));
    await seedDraftTask({ sourceNodeId: nodeId }, rejectSetId);
    await revision.resolveOperation(fixture.authorId, fixture.workId, rejectSetId, 0, 'reject');

    expect(
      await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).countBy({ node_id: nodeId })
    ).toBe(1);
  });
});
