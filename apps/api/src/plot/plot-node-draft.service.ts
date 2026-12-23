import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  CreatePlotNodeDraftRequest,
  PlotNodeDraft,
  PlotNodeDraftAcceptResponse,
  PlotNodeDraftContext
} from '@storyforge/contracts';
import {
  PLOT_NODE_DRAFT_CONTEXT_VERSION,
  PLOT_NODE_DRAFT_MAX_CHARACTERS,
  PLOT_NODE_DRAFT_MAX_PRECEDING,
  plotNodeDraftContextSchema
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { WorkEntity } from '../database/work.entity';
import { AiTaskService } from '../ai/ai-task.service';
import { RevisionService } from '../revision/revision.service';
import { PlotAnchorService } from './plot-anchor.service';
import { oneLineOf } from './plot-character-roster';
import { blockTextByPid, collectBlockPids, draftAnchorExcerpt, pickDraftAnchorPid } from './plot-node-draft';
import type {
  AcceptedDraftAnchorInput,
  AcceptedDraftAnchorResult,
  PlotNodeDraftWriter
} from './plot-node-draft.writer';

export const PLOT_NODE_DRAFT_DISABLED = 'PLOT_NODE_DRAFT_DISABLED';

/** 上下文快照字段时间上限（与契约 plotNodeDraftContextSchema 对齐） */
const NODE_CONTENT_MAX = 2000;
const CHARACTER_ONE_LINE_MAX = 255;

/**
 * W17 T08 节点到正文（剧情强化设计 §五 5.1/5.2）。
 *
 * - 起草：按 scope='chapter' 创建 AI 任务，上下文 = 节点概要 + 前置节点 + 归属角色；
 *   结果只进修订集，不直接写正文；任务上下文标记来源节点与版本，供接受回写校验。
 * - 接受：复用 M-Ed-2 的修订接受事务逐条接受；接受成功后按最新正文回写
 *   `plot_node_text_anchors`（source='draft'），拒绝/未接受不建锚点。
 */
@Injectable()
export class PlotNodeDraftService implements PlotNodeDraftWriter {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AiTaskService) private readonly tasks: AiTaskService,
    @Inject(RevisionService) private readonly revisions: RevisionService,
    @Inject(PlotAnchorService) private readonly anchors: PlotAnchorService
  ) {}

  /** 节点操作「起草本章」：创建章节起草任务，返回任务与上下文快照 */
  async createDraft(
    authorId: string,
    workId: string,
    nodeId: string,
    input: CreatePlotNodeDraftRequest
  ): Promise<{ draft: PlotNodeDraft }> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const { node } = await this.requireNode(manager, workId, nodeId);
    const chapter = await manager
      .getRepository(ChapterEntity)
      .findOneBy({ id: input.chapter_id, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');

    const preceding = await this.loadPrecedingNodes(manager, node);
    const characters = await this.loadOwnerCharacters(manager, workId, node.id);
    const context: PlotNodeDraftContext = {
      version: PLOT_NODE_DRAFT_CONTEXT_VERSION,
      node_id: node.id,
      node_title: node.title,
      node_summary: node.summary,
      preceding_node_ids: preceding.map((item) => item.id),
      character_ids: characters.map((character) => character.id),
      // 快照增量：供 <PLOT_NODE_CONTEXT> 渲染本章节点 / 前置剧情 / 归属角色中文上下文
      node_content: node.content ? node.content.slice(0, NODE_CONTENT_MAX) : '',
      preceding: preceding.map((item) => ({
        node_id: item.id,
        title: item.title,
        summary: item.summary ?? null
      })),
      characters: characters.map((character) => ({
        character_id: character.id,
        name: character.name,
        one_line: oneLineOf(character).slice(0, CHARACTER_ONE_LINE_MAX)
      }))
    };
    // 幂等键缺省按「节点 + 章节 + 章节基准版本」派生：同版本重复点击复用同一任务，改稿后版本变化可重新起草
    const idempotencyKey =
      input.idempotency_key ?? `plot_node_draft:${node.id}:${chapter.id}:v${chapter.version}`;

    const result = await this.tasks.createTask(authorId, workId, chapter.id, {
      tool: input.tool,
      input_summary: {
        plot_node_draft: context,
        // 复用子图注入的种子口径：节点归属角色作为 focus，节点自身作为场景节点
        character_ids: context.character_ids,
        scene_node_ids: [node.id]
      },
      idempotency_key: idempotencyKey
    });

    return {
      draft: {
        task_id: result.task.id,
        node_id: node.id,
        chapter_id: chapter.id,
        base_version: result.task.base_version,
        revision_set_id: result.task.result_revision_set_id,
        created: result.created,
        context
      }
    };
  }

  /** 接受起草结果：逐条接受任务修订集，并按接受后正文回写锚点（source='draft'） */
  async acceptDraft(
    authorId: string,
    workId: string,
    nodeId: string,
    taskId: string,
    input: { paragraph_pid?: string | undefined }
  ): Promise<PlotNodeDraftAcceptResponse> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const { node } = await this.requireNode(manager, workId, nodeId);

    const task = await manager.getRepository(AiTaskEntity).findOneBy({ id: taskId, work_id: workId });
    if (!task) throw new NotFoundException('起草任务不存在');
    const context = parseDraftContext(task.input_summary?.plot_node_draft);
    if (!context || context.node_id !== node.id) {
      throw new ConflictException({ code: 'PLOT_DRAFT_NODE_MISMATCH' });
    }
    if (task.status !== 'succeeded') {
      throw new ConflictException({
        code: 'PLOT_DRAFT_NOT_READY',
        details: { current_status: task.status }
      });
    }
    if (!task.result_revision_set_id || !task.chapter_id) {
      throw new ConflictException({ code: 'PLOT_DRAFT_NO_RESULT' });
    }

    const revisionSet = await manager.getRepository(RevisionSetEntity).findOneBy({
      id: task.result_revision_set_id,
      chapter_id: task.chapter_id
    });
    if (!revisionSet) throw new NotFoundException('修订集不存在');
    const chapter = await manager
      .getRepository(ChapterEntity)
      .findOneBy({ id: revisionSet.chapter_id, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');

    // 接受前记录段落集合，接受后取新增段落作为锚点（正文零写入的锚点范式）
    const beforePids = collectBlockPids(chapter.document);
    const pendingIndexes = pendingOperationIndexes(revisionSet.operations);
    for (const index of pendingIndexes) {
      // 专用接受路径在全部操作结束后统一回写锚点，逐条接受时跳过通用路径的回写，避免重复
      await this.revisions.resolveOperation(authorId, workId, revisionSet.id, index, 'accept', {
        writeDraftAnchor: false
      });
    }

    const updated = await manager
      .getRepository(ChapterEntity)
      .findOneByOrFail({ id: revisionSet.chapter_id, work_id: workId });
    const afterPids = collectBlockPids(updated.document);
    const base = {
      task_id: task.id,
      node_id: node.id,
      revision_set_id: revisionSet.id,
      chapter_version: updated.version,
      accepted_operations: pendingIndexes.length
    };

    // 幂等：重复接受（无待处理操作）时直接返回本节点该章既有的起草锚点，不另建第二条
    if (pendingIndexes.length === 0) {
      const existing = await manager.getRepository(PlotNodeTextAnchorEntity).findOne({
        where: {
          work_id: workId,
          node_id: node.id,
          chapter_id: revisionSet.chapter_id,
          source: 'draft'
        },
        order: { created_at: 'ASC' }
      });
      if (existing) {
        this.anchors.clearChapterPidCache(revisionSet.chapter_id);
        const result = await this.anchors.createAnchor(authorId, workId, node.id, {
          chapter_id: revisionSet.chapter_id,
          paragraph_pid: existing.paragraph_pid,
          excerpt: existing.excerpt,
          source: 'draft'
        });
        return { ...base, anchor: result.anchor, anchor_created: false, anchor_skipped_reason: null };
      }
    }

    if (input.paragraph_pid && !afterPids.includes(input.paragraph_pid)) {
      return {
        ...base,
        anchor: null,
        anchor_created: false,
        anchor_skipped_reason: 'paragraph_missing'
      };
    }
    const pid = pickDraftAnchorPid(beforePids, afterPids, input.paragraph_pid);
    if (!pid) {
      return { ...base, anchor: null, anchor_created: false, anchor_skipped_reason: 'no_paragraph' };
    }

    // 接受后正文 pid 集合已变化，清掉该章缓存再建锚点，避免命中 60s 旧集合
    this.anchors.clearChapterPidCache(revisionSet.chapter_id);
    const excerpt = draftAnchorExcerpt(blockTextByPid(updated.document, pid));
    const created = await this.anchors.createAnchor(authorId, workId, node.id, {
      chapter_id: revisionSet.chapter_id,
      paragraph_pid: pid,
      excerpt,
      source: 'draft'
    });
    return {
      ...base,
      anchor: created.anchor,
      anchor_created: created.created,
      anchor_skipped_reason: null
    };
  }

  /**
   * 通用修订接受路径的锚点回写（W17 T08 增量）：在 M-Ed-2 接受事务内调用。
   *
   * - 只在任务上下文能解析出节点、且与修订集同章时回写，来源固定 `draft`；
   * - 目标段落复用 `pickDraftAnchorPid`（显式段落 → 新增首段 → 首段兜底）；
   * - 一律走 `PlotAnchorService.createAnchorWithin` 单一入口：重复锚点幂等、超限抛
   *   `PLOT_ANCHOR_LIMIT`、pid 不存在抛 `PLOT_ANCHOR_PID_NOT_FOUND`；
   * - 无来源节点 / 无新增段落时静默跳过，返回 created=false。
   */
  async writeAcceptedAnchors(
    manager: EntityManager,
    input: AcceptedDraftAnchorInput
  ): Promise<AcceptedDraftAnchorResult> {
    const none: AcceptedDraftAnchorResult = { created: false, anchor_id: null };
    const task = await manager.getRepository(AiTaskEntity).findOneBy({
      work_id: input.workId,
      result_revision_set_id: input.revisionSetId
    });
    // 任务必须与修订集同章，避免把起草结果锚到别的章
    if (!task || task.chapter_id !== input.chapterId) return none;
    const context = parseDraftContext(task.input_summary?.plot_node_draft);
    if (!context) return none;

    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: input.workId });
    if (!tree) return none;
    const node = await manager
      .getRepository(PlotNodeEntity)
      .findOneBy({ id: context.node_id, tree_id: tree.id });
    if (!node) return none;

    const pid = pickDraftAnchorPid(
      collectBlockPids(input.beforeDocument),
      collectBlockPids(input.afterDocument)
    );
    if (!pid) return none;
    // 接受后正文 pid 集合已变化，清掉该章缓存再建锚点，避免命中 60s 旧集合
    this.anchors.clearChapterPidCache(input.chapterId);
    const created = await this.anchors.createAnchorWithin(manager, input.authorId, input.workId, node.id, {
      chapter_id: input.chapterId,
      paragraph_pid: pid,
      excerpt: draftAnchorExcerpt(blockTextByPid(input.afterDocument, pid)),
      source: 'draft'
    });
    return {
      created: created.created,
      anchor_id: created.created ? created.anchor.id : null
    };
  }

  /** 前置节点：沿 parent_id 回溯祖先，按根 → 父排序，最多 20 个 */
  private async loadPrecedingNodes(
    manager: EntityManager,
    node: PlotNodeEntity
  ): Promise<PlotNodeEntity[]> {
    const chain: PlotNodeEntity[] = [];
    const seen = new Set<string>([node.id]);
    let parentId = node.parent_id;
    while (parentId && chain.length < PLOT_NODE_DRAFT_MAX_PRECEDING && !seen.has(parentId)) {
      const parent = await manager
        .getRepository(PlotNodeEntity)
        .findOneBy({ id: parentId, tree_id: node.tree_id });
      if (!parent) break;
      chain.push(parent);
      seen.add(parent.id);
      parentId = parent.parent_id;
    }
    return chain.reverse();
  }

  /** 归属角色：节点角色归属表，最多 20 个（作为子图注入的 focus）；只取 active 角色 */
  private async loadOwnerCharacters(
    manager: EntityManager,
    workId: string,
    nodeId: string
  ): Promise<CharacterEntity[]> {
    const owners = await manager.getRepository(PlotNodeCharacterOwnerEntity).find({
      where: { work_id: workId, node_id: nodeId },
      order: { created_at: 'ASC' },
      take: PLOT_NODE_DRAFT_MAX_CHARACTERS
    });
    if (owners.length === 0) return [];
    const characters = await manager.getRepository(CharacterEntity).find({
      where: { id: In(owners.map((owner) => owner.character_id)), work_id: workId, status: 'active' }
    });
    const byId = new Map(characters.map((character) => [character.id, character]));
    return owners
      .map((owner) => byId.get(owner.character_id))
      .filter((character): character is CharacterEntity => Boolean(character));
  }

  private async assertOwnedWork(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async requireNode(
    manager: EntityManager,
    workId: string,
    nodeId: string
  ): Promise<{ tree: PlotTreeEntity; node: PlotNodeEntity }> {
    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
    if (!tree) throw new NotFoundException('剧情树不存在');
    const node = await manager.getRepository(PlotNodeEntity).findOneBy({ id: nodeId, tree_id: tree.id });
    if (!node) throw new NotFoundException('剧情节点不存在');
    return { tree, node };
  }
}

/** 任务上下文快照解析：缺失或旧任务不带上下文时视为非起草任务 */
function parseDraftContext(value: unknown): PlotNodeDraftContext | null {
  const parsed = plotNodeDraftContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 修订集存储格式下待处理的操作序号（旧格式无 status 视为 pending） */
function pendingOperationIndexes(operations: unknown[]): number[] {
  const indexes: number[] = [];
  operations.forEach((item, index) => {
    const status = item && typeof item === 'object' ? (item as { status?: unknown }).status : undefined;
    if (status === undefined || status === 'pending') indexes.push(index);
  });
  return indexes;
}
