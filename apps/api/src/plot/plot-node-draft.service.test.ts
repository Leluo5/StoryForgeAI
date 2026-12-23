import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { replaceDocumentOperations } from '@storyforge/editor-schema';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AgentService } from '../agent/agent.service';
import { AiTaskService } from '../ai/ai-task.service';
import { AiTaskEventBus } from '../ai/ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { PlotAnchorService } from './plot-anchor.service';
import { PlotHealthService } from './plot-health.service';
import { PlotNodeDraftService } from './plot-node-draft.service';
import { PlotTreeService } from './plot-tree.service';
import { RevisionService } from '../revision/revision.service';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { env } from '../config/env';

// W17 T08 节点到正文服务测试（真实 PostgreSQL + 队列桩）
// 覆盖：起草任务上下文与幂等、接受后回写 draft 锚点、段落失效跳过、越权 404、任务未完成 409。

let fixture: WritingFixture;
let drafts: PlotNodeDraftService;
let plotTree: PlotTreeService;
let enqueued: string[];
let treeId: string;
let parentId: string;
let nodeId: string;
let characterId: string;
const basePid = randomUUID();
const audit = { record: vi.fn(async () => ({ id: randomUUID() })) };

beforeEach(async () => {
  fixture = await createWritingFixture();
  audit.record.mockClear();
  enqueued = [];
  const queue = {
    enqueue: vi.fn(async (taskId: string) => {
      enqueued.push(taskId);
    }),
    remove: vi.fn(async () => undefined)
  };
  const agentService = new AgentService(
    fixture.dataSource,
    audit as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  );
  const tasks = new AiTaskService(
    fixture.dataSource,
    audit as never,
    queue as never,
    new AiTaskEventBus(),
    agentService
  );
  const health = new PlotHealthService(fixture.dataSource, audit as never);
  const anchors = new PlotAnchorService(fixture.dataSource, audit as never, health);
  drafts = new PlotNodeDraftService(
    fixture.dataSource,
    tasks,
    new RevisionService(fixture.dataSource, audit as never),
    anchors
  );
  plotTree = new PlotTreeService(fixture.dataSource, audit as never);

  const tree = await plotTree.createTree(fixture.authorId, fixture.workId, { title: '主线' });
  treeId = tree.tree!.id;
  const parent = await plotTree.createNode(fixture.authorId, fixture.workId, {
    title: '开端',
    content: '主角登场',
    position: { x: 0, y: 0 }
  });
  parentId = parent.node.id;
  const node = await plotTree.createNode(fixture.authorId, fixture.workId, {
    title: '初遇',
    summary: '主角在旅馆初遇线人',
    content: '',
    position: { x: 1, y: 0 },
    parent_id: parentId
  });
  nodeId = node.node.id;

  // 章节首段带 pid，便于断言「接受后新增段落」被选为锚点
  const chapterRepository = fixture.dataSource.getRepository(ChapterEntity);
  await chapterRepository.update(
    { id: fixture.chapterId },
    {
      document: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { pid: basePid }, content: [{ type: 'text', text: '原有正文' }] }
        ]
      } as never
    }
  );

  const characterRepository = fixture.dataSource.getRepository(CharacterEntity);
  const character = await characterRepository.save(
    characterRepository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      name: '林远',
      name_key: 'linyuan'
    })
  );
  characterId = character.id;
  const owners = fixture.dataSource.getRepository(PlotNodeCharacterOwnerEntity);
  await owners.save(
    owners.create({ id: randomUUID(), work_id: fixture.workId, node_id: nodeId, character_id: characterId })
  );
});

afterEach(() => destroyWritingFixture(fixture));

/** 模拟 worker 产出：按候选文档生成 AI 修订集并标记任务成功 */
async function completeTask(taskId: string, appendedText: string): Promise<string> {
  const chapterRepository = fixture.dataSource.getRepository(ChapterEntity);
  const chapter = await chapterRepository.findOneByOrFail({ id: fixture.chapterId });
  const document = chapter.document as { content?: unknown[] };
  const candidate = {
    type: 'doc',
    content: [
      ...(document.content ?? []),
      { type: 'paragraph', content: [{ type: 'text', text: appendedText }] }
    ]
  };
  const operations = replaceDocumentOperations(chapter.document, candidate);
  const revisionRepository = fixture.dataSource.getRepository(RevisionSetEntity);
  const revisionSet = await revisionRepository.save(
    revisionRepository.create({
      id: randomUUID(),
      chapter_id: fixture.chapterId,
      base_version: chapter.version,
      actor_type: 'ai',
      actor_id: null,
      operations: operations.map((step, index) => ({ index, step, status: 'pending' })),
      status: 'pending',
      ai_set: true
    })
  );
  await fixture.dataSource.getRepository(AiTaskEntity).update(
    { id: taskId },
    { status: 'succeeded', result_revision_set_id: revisionSet.id }
  );
  return revisionSet.id;
}

async function createDraftTask(): Promise<string> {
  const { draft } = await drafts.createDraft(fixture.authorId, fixture.workId, nodeId, {
    chapter_id: fixture.chapterId,
    tool: 'continue'
  });
  return draft.task_id;
}

/** 通用修订面板使用的 RevisionService：ModuleRef 惰性拿 PlotNodeDraftService（与生产接线一致） */
function generalRevisionService(): RevisionService {
  const moduleRef = { get: () => drafts } as never;
  return new RevisionService(
    fixture.dataSource,
    audit as never,
    undefined,
    undefined,
    moduleRef,
    new RuntimeFlagsService(fixture.dataSource)
  );
}

async function draftAnchorRows(): Promise<Array<{ paragraph_pid: string; excerpt: string; source: string }>> {
  return fixture.dataSource.query(
    'SELECT paragraph_pid, excerpt, source FROM plot_node_text_anchors WHERE node_id = $1 ORDER BY created_at',
    [nodeId]
  );
}

describe('plot node draft service (W17 T08, real PostgreSQL)', () => {
  it('creates a chapter-scope draft task with node context and enqueues it', async () => {
    await fixture.dataSource.getRepository(CharacterEntity).update({ id: characterId }, { identity: '雾都侦探' });
    const { draft } = await drafts.createDraft(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      tool: 'continue'
    });
    expect(draft.created).toBe(true);
    expect(draft.base_version).toBe(0);
    expect(draft.revision_set_id).toBeNull();
    expect(draft.context).toMatchObject({
      node_id: nodeId,
      node_title: '初遇',
      node_summary: '主角在旅馆初遇线人',
      preceding_node_ids: [parentId],
      character_ids: [characterId],
      node_content: '',
      // 快照增量：供 <PLOT_NODE_CONTEXT> 渲染中文上下文
      preceding: [{ node_id: parentId, title: '开端' }],
      characters: [{ character_id: characterId, name: '林远', one_line: '雾都侦探' }]
    });
    expect(enqueued).toEqual([draft.task_id]);

    const task = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: draft.task_id });
    expect(task.scope).toBe('chapter');
    expect(task.chapter_id).toBe(fixture.chapterId);
    expect(task.tool).toBe('continue');
    expect(task.input_summary).toMatchObject({
      plot_node_draft: { node_id: nodeId, version: 1 },
      character_ids: [characterId],
      scene_node_ids: [nodeId]
    });
    // 正文未接受前零写入
    const chapter = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    expect(chapter.version).toBe(0);
  });

  it('keeps the same idempotency key after the result exists and rejects duplicates while queued', async () => {
    const taskId = await createDraftTask();
    await expect(
      drafts.createDraft(fixture.authorId, fixture.workId, nodeId, {
        chapter_id: fixture.chapterId,
        tool: 'continue'
      })
    ).rejects.toBeInstanceOf(ConflictException);

    await completeTask(taskId, '起草正文');
    const again = await drafts.createDraft(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      tool: 'continue'
    });
    expect(again.draft.created).toBe(false);
    expect(again.draft.task_id).toBe(taskId);
    expect(again.draft.revision_set_id).not.toBeNull();
    expect(enqueued).toEqual([taskId]);
  });

  it('accepts the draft, writes the chapter and creates a draft-source anchor', async () => {
    const taskId = await createDraftTask();
    await completeTask(taskId, '林远在雾都旅馆遇见线人。');

    const result = await drafts.acceptDraft(fixture.authorId, fixture.workId, nodeId, taskId, {});
    expect(result.chapter_version).toBe(1);
    expect(result.accepted_operations).toBe(1);
    expect(result.anchor_created).toBe(true);
    expect(result.anchor_skipped_reason).toBeNull();
    expect(result.anchor?.source).toBe('draft');
    expect(result.anchor?.excerpt).toBe('林远在雾都旅馆遇见线人。');
    expect(result.anchor?.paragraph_pid).not.toBe(basePid);

    const chapter = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    expect(chapter.version).toBe(1);
    expect(JSON.stringify(chapter.document)).toContain('林远在雾都旅馆遇见线人。');
    const node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: nodeId });
    expect(node.derived_status).toBe('written');

    // 重复接受幂等：返回同一锚点，不再建第二条
    const repeated = await drafts.acceptDraft(fixture.authorId, fixture.workId, nodeId, taskId, {});
    expect(repeated.anchor?.id).toBe(result.anchor?.id);
    expect(repeated.anchor_created).toBe(false);
    expect(repeated.chapter_version).toBe(1);
    const anchors = await fixture.dataSource.query(
      "SELECT count(*)::int AS count FROM plot_node_text_anchors WHERE node_id = $1 AND source = 'draft'",
      [nodeId]
    );
    expect(anchors[0].count).toBe(1);
  });

  it('skips the anchor when the explicit paragraph is missing but still accepts the revision', async () => {
    const taskId = await createDraftTask();
    await completeTask(taskId, '接受但不回写锚点。');

    const result = await drafts.acceptDraft(fixture.authorId, fixture.workId, nodeId, taskId, {
      paragraph_pid: randomUUID()
    });
    expect(result.anchor).toBeNull();
    expect(result.anchor_created).toBe(false);
    expect(result.anchor_skipped_reason).toBe('paragraph_missing');
    expect(result.chapter_version).toBe(1);
    const anchors = await fixture.dataSource.query(
      'SELECT count(*)::int AS count FROM plot_node_text_anchors WHERE node_id = $1',
      [nodeId]
    );
    expect(anchors[0].count).toBe(0);
  });

  it('rejects accept before the task result exists', async () => {
    const taskId = await createDraftTask();
    await expect(
      drafts.acceptDraft(fixture.authorId, fixture.workId, nodeId, taskId, {})
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects accept when the task belongs to another node', async () => {
    const taskId = await createDraftTask();
    await completeTask(taskId, '其他节点不应回写。');
    const other = await plotTree.createNode(fixture.authorId, fixture.workId, {
      title: '支线',
      content: '',
      position: { x: 2, y: 0 }
    });
    await expect(
      drafts.acceptDraft(fixture.authorId, fixture.workId, other.node.id, taskId, {})
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('hides other authors works and unknown nodes behind 404', async () => {
    await expect(
      drafts.createDraft(fixture.otherAuthorId, fixture.workId, nodeId, {
        chapter_id: fixture.chapterId,
        tool: 'continue'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      drafts.createDraft(fixture.authorId, fixture.workId, randomUUID(), {
        chapter_id: fixture.chapterId,
        tool: 'continue'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      drafts.acceptDraft(fixture.authorId, fixture.workId, nodeId, randomUUID(), {})
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(treeId).toBeTruthy();
  });

  it('writes a draft anchor when the general revision panel accepts the draft result', async () => {
    const originalFlag = env.PLOT_NODE_DRAFT;
    env.PLOT_NODE_DRAFT = true;
    try {
      const taskId = await createDraftTask();
      const revisionSetId = await completeTask(taskId, '通用面板接受起草正文。');
      const general = generalRevisionService();

      const accepted = await general.resolveOperation(
        fixture.authorId,
        fixture.workId,
        revisionSetId,
        0,
        'accept'
      );
      expect(accepted.operation.status).toBe('accepted');
      const rows = await draftAnchorRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.source).toBe('draft');
      expect(rows[0]!.excerpt).toBe('通用面板接受起草正文。');

      // 幂等重放：同一条操作再次接受不重复写锚点
      await general.resolveOperation(fixture.authorId, fixture.workId, revisionSetId, 0, 'accept');
      expect(await draftAnchorRows()).toHaveLength(1);
    } finally {
      env.PLOT_NODE_DRAFT = originalFlag;
    }
  });

  it('skips the draft anchor on the general path when PLOT_NODE_DRAFT is off', async () => {
    const originalFlag = env.PLOT_NODE_DRAFT;
    env.PLOT_NODE_DRAFT = false;
    try {
      const taskId = await createDraftTask();
      const revisionSetId = await completeTask(taskId, '开关关闭时只接受正文。');
      await generalRevisionService().resolveOperation(fixture.authorId, fixture.workId, revisionSetId, 0, 'accept');
      expect(await draftAnchorRows()).toHaveLength(0);
      const chapter = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
      expect(chapter.version).toBe(1);
    } finally {
      env.PLOT_NODE_DRAFT = originalFlag;
    }
  });

  it('keeps the accept when the node already reached the anchor limit and audits the failure', async () => {
    const originalFlag = env.PLOT_NODE_DRAFT;
    env.PLOT_NODE_DRAFT = true;
    try {
      const taskId = await createDraftTask();
      const revisionSetId = await completeTask(taskId, '超出锚点上限时正文仍可接受。');
      // 预置 50 条锚点（PLOT_ANCHOR_MAX），再走通用接受路径应命中 PLOT_ANCHOR_LIMIT 并留痕
      await fixture.dataSource.query(
        `INSERT INTO plot_node_text_anchors
           (id, work_id, tree_id, node_id, chapter_id, paragraph_pid, excerpt, status, source, created_by)
         SELECT gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid()::text, '', 'active', 'manual', $5
         FROM generate_series(1, 50)`,
        [fixture.workId, treeId, nodeId, fixture.chapterId, fixture.authorId]
      );

      const accepted = await generalRevisionService().resolveOperation(
        fixture.authorId,
        fixture.workId,
        revisionSetId,
        0,
        'accept'
      );
      expect(accepted.operation.status).toBe('accepted');
      expect(await draftAnchorRows()).toHaveLength(50);
      expect(audit.record).toHaveBeenCalledWith(
        fixture.authorId,
        'plot_anchor_write_failed',
        'chapter',
        fixture.chapterId,
        { revision_set_id: revisionSetId },
        fixture.workId,
        expect.anything()
      );
    } finally {
      env.PLOT_NODE_DRAFT = originalFlag;
    }
  });
});
