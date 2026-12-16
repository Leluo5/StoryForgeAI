import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { documentToMarkdown } from '@storyforge/editor-schema';
import type {
  CreatePlotGenerationDiffRequest,
  MergePlotGenerationDiffRequest,
  MergePlotGenerationDiffResponse,
  PlotGenerationDiff,
  PlotGenerationDiffItem,
  PlotGenerationDraft,
  PlotGenerationSourceRange
} from '@storyforge/contracts';
import { PLOT_DIFF_MAX_RANGE_CHAPTERS } from '@storyforge/contracts';
import { AgentService } from '../agent/agent.service';
import { AI_TASK_QUEUE, type AiTaskQueuePort } from '../ai/ai-task.service';
import { AiTaskEventBus, AI_TASK_EVENT_BUS } from '../ai/ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import { PLOT_GENERATION_TOOL } from './plot-generation.service';
import {
  computeGenerationDiff,
  type PlotDiffExistingNode,
  type PlotGenerationDiffResult
} from './plot-diff';
import { PlotVersionService } from './plot-version.service';

export const PLOT_DIFF_DISABLED = 'PLOT_DIFF_DISABLED';

type MergeAction = 'add' | 'update' | 'delete';

interface MergeSelection {
  item: PlotGenerationDiffItem;
  action: MergeAction;
  node_id?: string | undefined;
}

function fingerprintMerge(input: MergePlotGenerationDiffRequest): string {
  const parts = [
    input.mode,
    ...input.items
      .map((item) => `${item.item_id}:${item.action}:${item.node_id ?? ''}`)
      .sort()
  ];
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 48);
}

function mapDraft(draft: PlotGenerationDraftEntity): PlotGenerationDraft {
  return {
    id: draft.id,
    work_id: draft.work_id,
    source: draft.source as PlotGenerationDraft['source'],
    input_text: draft.input_text,
    input_chapter_id: draft.input_chapter_id,
    status: draft.status as PlotGenerationDraft['status'],
    payload: draft.payload as unknown as PlotGenerationDraft['payload'],
    error: draft.error,
    task_id: draft.task_id,
    source_range: (draft.source_range as unknown as PlotGenerationSourceRange | null) ?? null,
    created_at: draft.created_at.toISOString(),
    updated_at: draft.updated_at.toISOString()
  };
}

/**
 * W17 T04/T05 增量建树与差异合并（剧情强化设计 §3）：
 * 选章节区间重新解析（复用 plot_generate 草稿链路），差异逐条可见、默认不勾选；
 * 合并默认只追加，修改/删除逐条选择，合并前存版、失败整体回滚、重复提交幂等。
 */
@Injectable()
export class PlotDiffService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AgentService) private readonly agents: AgentService,
    @Inject(AI_TASK_QUEUE) private readonly queue: AiTaskQueuePort,
    @Inject(AI_TASK_EVENT_BUS) private readonly eventBus: AiTaskEventBus,
    @Optional() @Inject(PlotVersionService) private readonly versions?: PlotVersionService
  ) {}

  /** 创建区间差异草稿：按章序解析 from–to，走 plot_generate 任务，不新增任务类型 */
  async create(
    authorId: string,
    workId: string,
    input: CreatePlotGenerationDiffRequest
  ): Promise<{ draft: PlotGenerationDraft }> {
    const result = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      if (!tree) {
        throw new ConflictException({ message: 'Plot tree missing', details: { code: 'PLOT_TREE_MISSING' } });
      }

      const { sourceRange, chapters } = await this.resolveChapterRange(
        manager,
        workId,
        input.from_chapter_id,
        input.to_chapter_id
      );
      const order = await this.chapterOrder(manager, workId);
      const text = chapters
        .map((chapter) => {
          const position = order.get(chapter.id);
          const heading = position === undefined ? chapter.title : `第 ${position + 1} 章 ${chapter.title}`;
          return `## ${heading}\n\n${documentToMarkdown(chapter.document)}`;
        })
        .join('\n\n');

      const { agentId } = await this.agents.resolveToolForTask(PLOT_GENERATION_TOOL);
      const draftRepository = manager.getRepository(PlotGenerationDraftEntity);
      const draft = await draftRepository.save(
        draftRepository.create({
          id: randomUUID(),
          work_id: workId,
          source: 'novel_text',
          input_text: text,
          input_chapter_id: input.from_chapter_id,
          status: 'pending',
          payload: null,
          error: null,
          task_id: null,
          source_range: sourceRange as unknown as Record<string, unknown>,
          diff_json: null,
          merge_key: null,
          merge_result: null
        })
      );

      const taskRepository = manager.getRepository(AiTaskEntity);
      const task = await taskRepository.save(
        taskRepository.create({
          id: randomUUID(),
          idempotency_key: `plot-diff-${draft.id}`,
          work_id: workId,
          chapter_id: null,
          scope: 'plot',
          tool: PLOT_GENERATION_TOOL,
          agent_id: agentId,
          input_summary: {
            draft_id: draft.id,
            source: 'novel_text',
            input_chapter_id: input.from_chapter_id,
            mode: 'diff',
            chapter_ids: sourceRange.chapter_ids
          },
          base_version: 0,
          status: 'queued',
          event_seq: 0,
          result_revision_set_id: null,
          error: null,
          attempts: 0,
          created_by: authorId
        })
      );
      draft.task_id = task.id;
      await draftRepository.save(draft);
      await this.appendQueuedEvent(manager, task, draft.id);

      await this.audit.record(
        authorId,
        'plot_diff_create',
        'plot_generation',
        draft.id,
        {
          source_range: sourceRange,
          task_id: task.id
        },
        workId
      );
      return { draft, taskId: task.id };
    });

    await this.queue.enqueue(result.taskId).catch(() => undefined);
    return { draft: mapDraft(result.draft) };
  }

  /** 差异预览：首次读取时解析并落库，之后按缓存返回（差异逐条可见） */
  async getDiff(authorId: string, workId: string, draftId: string): Promise<PlotGenerationDiff> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draft = await this.lockDraft(manager, workId, draftId);
      this.assertSucceeded(draft);
      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      if (!tree) {
        throw new ConflictException({ message: 'Plot tree missing', details: { code: 'PLOT_TREE_MISSING' } });
      }
      const diff = await this.ensureDiff(manager, draft, tree);
      const sourceRange = draft.source_range as unknown as PlotGenerationSourceRange;
      return {
        draft_id: draft.id,
        work_id: draft.work_id,
        status: draft.status as PlotGenerationDiff['status'],
        source_range: sourceRange,
        added: diff.added,
        modified: diff.modified,
        removed: diff.removed,
        counts: {
          added: diff.added.length,
          modified: diff.modified.length,
          removed: diff.removed.length
        }
      };
    });
  }

  /**
   * 事务合并：默认只追加，修改/删除逐条选择；合并前存版（可回滚），失败整体回滚。
   * 重复提交同一差异（模式 + 选中项指纹一致）返回上次结果，不重复写树。
   */
  async merge(
    authorId: string,
    workId: string,
    draftId: string,
    input: MergePlotGenerationDiffRequest
  ): Promise<MergePlotGenerationDiffResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draft = await this.lockDraft(manager, workId, draftId);
      const mergeKey = fingerprintMerge(input);

      if (draft.status === 'committed') {
        if (draft.merge_key === mergeKey && draft.merge_result) {
          return draft.merge_result as unknown as MergePlotGenerationDiffResponse;
        }
        throw new ConflictException({
          message: 'Diff already merged',
          details: { code: 'PLOT_DIFF_ALREADY_MERGED' }
        });
      }
      this.assertSucceeded(draft);

      const tree = await manager.getRepository(PlotTreeEntity)
        .createQueryBuilder('tree')
        .setLock('pessimistic_write')
        .where('tree.work_id = :workId', { workId })
        .getOne();
      if (!tree) {
        throw new ConflictException({ message: 'Plot tree missing', details: { code: 'PLOT_TREE_MISSING' } });
      }

      const diff = await this.ensureDiff(manager, draft, tree);
      const selection = this.resolveSelection(diff, input);
      const selectedIds = new Set(selection.map((entry) => entry.item.id));
      const skippedItemIds = [...diff.added, ...diff.modified, ...diff.removed]
        .filter((item) => !selectedIds.has(item.id))
        .map((item) => item.id);

      const nodeRepository = manager.getRepository(PlotNodeEntity);
      const treeNodes = await nodeRepository.find({ where: { tree_id: tree.id } });
      const nodeById = new Map(treeNodes.map((node) => [node.id, node]));

      const created: PlotNodeEntity[] = [];
      const updatedNodeIds: string[] = [];
      const removedNodeIds: string[] = [];
      let removedAnchors = 0;

      // 先算追加挂载用的兄弟序起点，再按草稿顺序建节点（父子链只依赖更早的新增项）
      let nextRootOrder = treeNodes
        .filter((node) => node.parent_id === null)
        .reduce((max, node) => Math.max(max, node.sibling_order), -1) + 1;
      const childOrder = new Map<string, number>();
      const nextChildOrder = (parentId: string): number => {
        if (!childOrder.has(parentId)) {
          const start =
            treeNodes
              .filter((node) => node.parent_id === parentId)
              .reduce((max, node) => Math.max(max, node.sibling_order), -1) + 1;
          childOrder.set(parentId, start);
        }
        const order = childOrder.get(parentId)!;
        childOrder.set(parentId, order + 1);
        return order;
      };

      const createdByItemId = new Map<string, string>();
      const selectionByItemId = new Map(selection.map((entry) => [entry.item.id, entry]));
      const itemById = new Map([...diff.added, ...diff.modified, ...diff.removed].map((item) => [item.id, item]));

      const addSelection = selection
        .filter((entry) => entry.action === 'add')
        .sort((a, b) => diff.added.indexOf(a.item) - diff.added.indexOf(b.item));

      // 合并前存版：在任何写入之前采样当前结构，失败随事务整体回滚，成功后可就地撤销
      const preVersion =
        selection.length > 0 && this.versions
          ? await this.versions.recordVersion(manager, tree, authorId, {
              change_type: 'auto',
              note: '差异合并前自动保存'
            })
          : null;

      for (const entry of addSelection) {
        const item = entry.item;
        const parentId = this.resolveParentId(item, {
          nodeById,
          createdByItemId,
          selectionByItemId,
          itemById
        });
        let siblingOrder: number;
        if (parentId) siblingOrder = nextChildOrder(parentId);
        else siblingOrder = nextRootOrder++;

        const node = await nodeRepository.save(
          nodeRepository.create({
            id: randomUUID(),
            tree_id: tree.id,
            parent_id: parentId,
            sibling_order: siblingOrder,
            title: item.title,
            summary: item.summary,
            content: item.content,
            attributes: {},
            position_x: 0,
            position_y: 0,
            group_id: null,
            origin: 'novel_text'
          })
        );
        created.push(node);
        createdByItemId.set(item.id, node.id);
        nodeById.set(node.id, node);
      }

      const touchedTargets = new Set<string>();
      for (const entry of selection.filter((item) => item.action === 'update')) {
        const target = entry.node_id ?? entry.item.matched_node_id;
        if (!target) {
          throw new UnprocessableEntityException({
            message: 'Update target is required',
            details: { code: 'PLOT_DIFF_TARGET_REQUIRED', item_id: entry.item.id }
          });
        }
        if (touchedTargets.has(target)) {
          throw new UnprocessableEntityException({
            message: 'Duplicate merge target',
            details: { code: 'PLOT_DIFF_DUPLICATE_TARGET', node_id: target }
          });
        }
        touchedTargets.add(target);
        const node = nodeById.get(target);
        if (!node) throw new NotFoundException('Plot node not found');
        node.title = entry.item.title;
        node.summary = entry.item.summary;
        node.content = entry.item.content;
        await nodeRepository.save(node);
        updatedNodeIds.push(node.id);
      }

      const removedTargets = new Set<string>();
      for (const entry of selection.filter((item) => item.action === 'delete')) {
        const target = entry.node_id ?? entry.item.matched_node_id;
        if (!target) {
          throw new UnprocessableEntityException({
            message: 'Delete target is required',
            details: { code: 'PLOT_DIFF_TARGET_REQUIRED', item_id: entry.item.id }
          });
        }
        if (removedTargets.has(target)) {
          throw new UnprocessableEntityException({
            message: 'Duplicate merge target',
            details: { code: 'PLOT_DIFF_DUPLICATE_TARGET', node_id: target }
          });
        }
        removedTargets.add(target);
        const node = nodeById.get(target);
        if (!node) throw new NotFoundException('Plot node not found');
        if (treeNodes.some((child) => child.parent_id === node.id)) {
          throw new ConflictException({
            message: 'Only leaf nodes can be removed',
            details: { code: 'PLOT_DIFF_NODE_NOT_LEAF', node_id: node.id }
          });
        }
        removedAnchors += await manager.getRepository(PlotNodeTextAnchorEntity).count({
          where: { tree_id: tree.id, node_id: node.id }
        });
        await nodeRepository.delete({ id: node.id, tree_id: tree.id });
        removedNodeIds.push(node.id);
      }

      const changed = created.length > 0 || updatedNodeIds.length > 0 || removedNodeIds.length > 0;
      const baseResult: MergePlotGenerationDiffResponse = {
        draft_id: draft.id,
        mode: input.mode,
        changed,
        version: tree.version,
        pre_merge_version: null,
        post_merge_version: null,
        added_node_ids: created.map((node) => node.id),
        updated_node_ids: updatedNodeIds,
        removed_node_ids: removedNodeIds,
        removed_anchors: removedAnchors,
        skipped_item_ids: skippedItemIds
      };

      // 无实际变更：不推进版本、不置 committed，保留草稿可继续选择其他差异
      if (!changed) {
        await this.audit.record(
          authorId,
          'plot_diff_merge',
          'plot_generation',
          draft.id,
          { mode: input.mode, changed: false },
          workId,
          manager
        );
        return baseResult;
      }

      tree.version += 1;
      tree.updated_at = new Date();
      await manager.getRepository(PlotTreeEntity).save(tree);

      const postVersion = this.versions
        ? await this.versions.recordVersion(manager, tree, authorId, {
            change_type: 'auto',
            note: `增量合并（新增 ${created.length} / 修改 ${updatedNodeIds.length} / 删除 ${removedNodeIds.length}）`,
            parent_version_no: preVersion?.version_no ?? null
          })
        : null;

      const result: MergePlotGenerationDiffResponse = {
        ...baseResult,
        version: tree.version,
        pre_merge_version: preVersion?.version_no ?? null,
        post_merge_version: postVersion?.version_no ?? null
      };

      draft.status = 'committed';
      draft.merge_key = mergeKey;
      draft.merge_result = result as unknown as Record<string, unknown>;
      await manager.getRepository(PlotGenerationDraftEntity).save(draft);

      await this.audit.record(
        authorId,
        'plot_diff_merge',
        'plot_generation',
        draft.id,
        {
          mode: input.mode,
          added: created.length,
          updated: updatedNodeIds.length,
          removed: removedNodeIds.length,
          removed_anchors: removedAnchors,
          version: tree.version,
          pre_merge_version: result.pre_merge_version
        },
        workId,
        manager
      );
      return result;
    });
  }

  // ── 内部工具 ──

  /** append_only：仅追加（items 为空表示全部新增）；apply_selected：按勾选项逐条应用 */
  private resolveSelection(
    diff: PlotGenerationDiffResult,
    input: MergePlotGenerationDiffRequest
  ): MergeSelection[] {
    const itemById = new Map(
      [...diff.added, ...diff.modified, ...diff.removed].map((item) => [item.id, item])
    );
    const addedIds = new Set(diff.added.map((item) => item.id));

    if (input.mode === 'append_only') {
      const targets = input.items.length > 0 ? input.items.map((item) => item.item_id) : diff.added.map((item) => item.id);
      return targets.map((itemId) => {
        const item = itemById.get(itemId);
        if (!item || !addedIds.has(itemId)) {
          throw new UnprocessableEntityException({
            message: 'Only added items can be appended',
            details: { code: 'PLOT_DIFF_ITEM_NOT_APPENDABLE', item_id: itemId }
          });
        }
        return { item, action: 'add' as const };
      });
    }

    return input.items.map((item) => {
      const target = itemById.get(item.item_id);
      if (!target) {
        throw new UnprocessableEntityException({
          message: 'Diff item not found',
          details: { code: 'PLOT_DIFF_ITEM_NOT_FOUND', item_id: item.item_id }
        });
      }
      return { item: target, action: item.action, node_id: item.node_id };
    });
  }

  /** 新增节点挂载点：批内新增 → 已选修改项的目标 → 差异项命中的既有节点 → 树根 */
  private resolveParentId(
    item: PlotGenerationDiffItem,
    context: {
      nodeById: Map<string, PlotNodeEntity>;
      createdByItemId: Map<string, string>;
      selectionByItemId: Map<string, MergeSelection>;
      itemById: Map<string, PlotGenerationDiffItem>;
    }
  ): string | null {
    if (item.parent_item_id) {
      const created = context.createdByItemId.get(item.parent_item_id);
      if (created) return created;
      const selected = context.selectionByItemId.get(item.parent_item_id);
      if (selected?.action === 'update') {
        const target = selected.node_id ?? selected.item.matched_node_id ?? null;
        if (target && context.nodeById.has(target)) return target;
      }
      const parentItem = context.itemById.get(item.parent_item_id);
      const fallback = parentItem?.matched_node_id ?? null;
      if (fallback && context.nodeById.has(fallback)) return fallback;
      throw new UnprocessableEntityException({
        message: 'Parent diff item is not applied',
        details: { code: 'PLOT_DIFF_PARENT_NOT_FOUND', item_id: item.parent_item_id }
      });
    }
    if (item.parent_node_id) {
      if (context.nodeById.has(item.parent_node_id)) return item.parent_node_id;
      throw new UnprocessableEntityException({
        message: 'Parent node not found',
        details: { code: 'PLOT_DIFF_PARENT_NOT_FOUND', node_id: item.parent_node_id }
      });
    }
    return null;
  }

  /** 差异按需计算一次并落库；已有缓存直接复用（草稿行锁已由调用方持有） */
  private async ensureDiff(
    manager: EntityManager,
    draft: PlotGenerationDraftEntity,
    tree: PlotTreeEntity
  ): Promise<PlotGenerationDiffResult> {
    if (draft.diff_json) return draft.diff_json as unknown as PlotGenerationDiffResult;
    const nodes = await manager.getRepository(PlotNodeEntity).find({
      where: { tree_id: tree.id },
      order: { sibling_order: 'ASC', created_at: 'ASC' }
    });
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { tree_id: tree.id, status: 'active' }
    });
    const nodeChapters = new Map<string, Set<string>>();
    for (const anchor of anchors) {
      const chapters = nodeChapters.get(anchor.node_id) ?? new Set<string>();
      chapters.add(anchor.chapter_id);
      nodeChapters.set(anchor.node_id, chapters);
    }

    const sourceRange = draft.source_range as unknown as PlotGenerationSourceRange | null;
    const rangeChapterIds = new Set(sourceRange?.chapter_ids ?? []);
    const existing: PlotDiffExistingNode[] = nodes.map((node) => ({
      id: node.id,
      title: node.title,
      summary: node.summary,
      content: node.content,
      sibling_order: node.sibling_order
    }));
    const payload = draft.payload as unknown as {
      nodes?: Array<{ title: string; summary?: string | null; content: string; parent_index?: number | null }>;
    } | null;

    const diff = computeGenerationDiff({
      nodes: payload?.nodes ?? [],
      existing,
      nodeChapters,
      rangeChapterIds
    });
    draft.diff_json = diff as unknown as Record<string, unknown>;
    await manager.getRepository(PlotGenerationDraftEntity).save(draft);
    return diff;
  }

  /** 章序区间解析：from/to 必须按卷序+章序升序，跨度 ≤ 20 章 */
  private async resolveChapterRange(
    manager: EntityManager,
    workId: string,
    fromChapterId: string,
    toChapterId: string
  ): Promise<{ sourceRange: PlotGenerationSourceRange; chapters: ChapterEntity[] }> {
    const order = await this.chapterOrder(manager, workId);
    const from = order.get(fromChapterId);
    const to = order.get(toChapterId);
    if (from === undefined || to === undefined) {
      throw new UnprocessableEntityException({
        message: 'Chapter has no known order',
        details: { code: 'PLOT_DIFF_RANGE_INVALID' }
      });
    }
    if (from > to) {
      throw new UnprocessableEntityException({
        message: 'Chapter range is reversed',
        details: { code: 'PLOT_DIFF_RANGE_INVALID' }
      });
    }
    if (to - from + 1 > PLOT_DIFF_MAX_RANGE_CHAPTERS) {
      throw new UnprocessableEntityException({
        message: 'Chapter range is too large',
        details: { code: 'PLOT_DIFF_RANGE_TOO_LARGE', limit: PLOT_DIFF_MAX_RANGE_CHAPTERS }
      });
    }

    const chapters = await manager.getRepository(ChapterEntity).find({ where: { work_id: workId } });
    const selected = chapters
      .filter((chapter) => {
        const position = order.get(chapter.id);
        return position !== undefined && position >= from && position <= to;
      })
      .sort((a, b) => order.get(a.id)! - order.get(b.id)!);

    return {
      sourceRange: {
        from_chapter_id: fromChapterId,
        to_chapter_id: toChapterId,
        chapter_ids: selected.map((chapter) => chapter.id)
      },
      chapters: selected
    };
  }

  private async chapterOrder(manager: EntityManager, workId: string): Promise<Map<string, number>> {
    const [volumes, chapters] = await Promise.all([
      manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
      manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
    ]);
    return buildChapterOrder(volumes, chapters);
  }

  private assertSucceeded(draft: PlotGenerationDraftEntity): void {
    if (draft.status !== 'succeeded') {
      throw new ConflictException({
        message: 'Plot generation draft is not ready',
        details: { code: 'PLOT_GENERATION_NOT_READY' }
      });
    }
  }

  private async lockDraft(
    manager: EntityManager,
    workId: string,
    draftId: string
  ): Promise<PlotGenerationDraftEntity> {
    const draft = await manager.getRepository(PlotGenerationDraftEntity)
      .createQueryBuilder('draft')
      .setLock('pessimistic_write')
      .where('draft.id = :draftId', { draftId })
      .andWhere('draft.work_id = :workId', { workId })
      // 与旧 /generations 路径隔离：模板草稿由 template-drafts 处理（B-11）
      .andWhere("draft.source IN ('outline','novel_text')")
      .getOne();
    if (!draft) throw new NotFoundException('Plot generation draft not found');
    // 区间草稿才有 source_range；旧单章草稿不支持差异合并（404，避免把整章当区间）
    if (!draft.source_range) throw new NotFoundException('Plot generation draft not found');
    return draft;
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('Work not found');
  }

  private async appendQueuedEvent(
    manager: EntityManager,
    task: AiTaskEntity,
    draftId: string
  ): Promise<void> {
    const repository = manager.getRepository(AiTaskEventEntity);
    const event = repository.create({
      id: randomUUID(),
      task_id: task.id,
      event_seq: task.event_seq + 1,
      type: 'queued',
      payload: { tool: task.tool, draft_id: draftId }
    });
    await repository.save(event);
    task.event_seq = event.event_seq;
    await manager.save(task);
    this.eventBus.publish(task.id, {
      id: event.id,
      task_id: task.id,
      event_seq: event.event_seq,
      type: 'queued',
      payload: event.payload,
      created_at: event.created_at.toISOString()
    });
  }
}
