import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import {
  PLOT_NODE_DRAFT_MAX_PRECEDING,
  type PlotNodeDraftContext,
  type PlotNodeDraftRequest,
  type PlotNodeDraftResponse
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkEntity } from '../database/work.entity';
import { AiTaskService } from '../ai/ai-task.service';
import { env } from '../config/env';
import { AuditService } from '../revision/audit.service';
import { PLOT_ANCHOR_MAX } from './plot-anchor.service';
import { oneLineOf } from './plot-character-roster';
import { pickDraftAnchorTarget } from './plot-node-draft';
import { PlotHealthService } from './plot-health.service';

export const PLOT_NODE_DRAFT_DISABLED = 'PLOT_NODE_DRAFT_DISABLED';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AcceptedDraftAnchorInput {
  authorId: string;
  workId: string;
  revisionSetId: string;
  chapterId: string;
  beforeDocument: unknown;
  afterDocument: unknown;
}

export interface AcceptedDraftAnchorResult {
  created: boolean;
  anchor_id: string | null;
}

/**
 * W17 T08 节点到正文（剧情强化设计 §五）。
 *
 * - 起草：校验作品/剧情树/节点/章节归属，任务上下文写 sourceNodeId / sourceNodeVersion /
 *   precedingNodeIds，并附节点、前置节点、归属角色快照；结果仍走 M-Ed-2 修订集，不直接写正文。
 * - 接受回写：只有 AI 修订集被接受且来源节点仍存在时建锚点（来源 draft），拒绝无副作用。
 * - 开关 PLOT_NODE_DRAFT 关闭：端点 404（控制器），接受修订也不回写锚点（服务内二次校验）。
 */
@Injectable()
export class PlotNodeDraftService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AiTaskService) private readonly aiTasks: AiTaskService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(PlotHealthService) private readonly health?: PlotHealthService
  ) {}

  async createDraft(
    authorId: string,
    workId: string,
    nodeId: string,
    input: PlotNodeDraftRequest
  ): Promise<PlotNodeDraftResponse> {
    const prepared = await this.prepareContext(authorId, workId, nodeId, input.chapter_id);
    const result = await this.aiTasks.createTask(authorId, workId, input.chapter_id, {
      tool: input.tool,
      input_summary: prepared.inputSummary,
      idempotency_key: input.idempotency_key ?? `plot-node-draft:${nodeId}:${input.chapter_id}:${randomUUID()}`
    });

    if (result.created) {
      await this.audit.record(
        authorId,
        'plot_node_draft_create',
        'ai_task',
        result.task.id,
        {
          node_id: nodeId,
          chapter_id: input.chapter_id,
          source_node_version: prepared.sourceNodeVersion,
          preceding_node_ids: prepared.precedingNodeIds
        },
        workId
      );
    }

    return {
      task_id: result.task.id,
      node_id: nodeId,
      chapter_id: input.chapter_id,
      source_node_version: prepared.sourceNodeVersion,
      task: result.task
    };
  }

  /**
   * 接受 AI 修订后回写起草锚点（在 resolveOperation 事务内调用）。
   * 无来源节点 / 无正文变化 / 锚点已达上限 / 重复锚点一律静默跳过，不阻断作者接受。
   */
  async writeAcceptedAnchors(
    manager: EntityManager,
    input: AcceptedDraftAnchorInput
  ): Promise<AcceptedDraftAnchorResult> {
    const none: AcceptedDraftAnchorResult = { created: false, anchor_id: null };
    if (!env.PLOT_NODE_DRAFT) return none;

    const task = await manager.getRepository(AiTaskEntity).findOneBy({
      work_id: input.workId,
      result_revision_set_id: input.revisionSetId,
      scope: 'chapter'
    });
    const sourceNodeId = task?.input_summary?.sourceNodeId;
    if (!task || typeof sourceNodeId !== 'string' || !UUID_PATTERN.test(sourceNodeId)) return none;
    // 任务与修订集必须落在同一章节，避免把起草结果锚到别的章
    if (task.chapter_id && task.chapter_id !== input.chapterId) return none;

    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: input.workId });
    if (!tree) return none;
    const node = await manager
      .getRepository(PlotNodeEntity)
      .findOneBy({ id: sourceNodeId, tree_id: tree.id });
    if (!node) return none;

    const target = pickDraftAnchorTarget(input.beforeDocument, input.afterDocument);
    if (!target) return none;

    const repository = manager.getRepository(PlotNodeTextAnchorEntity);
    const existing = await repository.findOneBy({
      node_id: node.id,
      chapter_id: input.chapterId,
      paragraph_pid: target.paragraph_pid
    });
    if (existing) return none;

    const count = await repository.countBy({ work_id: input.workId, node_id: node.id });
    if (count >= PLOT_ANCHOR_MAX) return none;

    const saved = await repository.save(
      repository.create({
        id: randomUUID(),
        work_id: input.workId,
        tree_id: tree.id,
        node_id: node.id,
        chapter_id: input.chapterId,
        paragraph_pid: target.paragraph_pid,
        excerpt: target.excerpt,
        status: 'active',
        invalid_reason: null,
        source: 'draft',
        created_by: input.authorId
      })
    );

    await this.audit.record(
      input.authorId,
      'plot_anchor_create',
      'plot_text_anchor',
      saved.id,
      {
        node_id: node.id,
        chapter_id: input.chapterId,
        paragraph_pid: target.paragraph_pid,
        source: 'draft',
        task_id: task.id
      },
      input.workId,
      manager
    );
    // 锚点建立后重算落笔状态（手改状态不受影响）
    await this.health?.recomputeDerivedStatus(manager, input.workId, [node.id]);

    return { created: true, anchor_id: saved.id };
  }

  /** 读取节点、最近祖先链与归属角色，组装任务上下文（章节与作品归属在此校验） */
  private async prepareContext(
    authorId: string,
    workId: string,
    nodeId: string,
    chapterId: string
  ): Promise<{
    inputSummary: Record<string, unknown>;
    sourceNodeVersion: number;
    precedingNodeIds: string[];
  }> {
    const manager = this.dataSource.manager;
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');

    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
    if (!tree) throw new NotFoundException('剧情树不存在');
    const node = await manager.getRepository(PlotNodeEntity).findOneBy({ id: nodeId, tree_id: tree.id });
    if (!node) throw new NotFoundException('剧情节点不存在');

    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');

    const preceding = await this.loadPrecedingNodes(manager, tree.id, node);
    const characters = await this.loadOwnerCharacters(manager, workId, node.id);

    const context: PlotNodeDraftContext = {
      node: {
        id: node.id,
        title: node.title,
        summary: node.summary,
        content: node.content
      },
      preceding: preceding.map((item) => ({ id: item.id, title: item.title, summary: item.summary })),
      characters: characters.map((character) => ({
        character_id: character.id,
        name: character.name,
        one_line: oneLineOf(character)
      }))
    };

    return {
      // 剧情节点无独立版本列；用起草时的树结构版本作为 sourceNodeVersion 追溯基准
      sourceNodeVersion: tree.version,
      precedingNodeIds: preceding.map((item) => item.id),
      inputSummary: {
        // 复用章节链路的角色记忆 / 子图注入种子
        character_ids: characters.map((character) => character.id),
        sourceNodeId: node.id,
        sourceNodeVersion: tree.version,
        precedingNodeIds: preceding.map((item) => item.id),
        plot_node_draft: context
      }
    };
  }

  /** 最近祖先链（根 → 父），上限 PLOT_NODE_DRAFT_MAX_PRECEDING；脏数据成环时截断 */
  private async loadPrecedingNodes(
    manager: EntityManager,
    treeId: string,
    node: PlotNodeEntity
  ): Promise<PlotNodeEntity[]> {
    const repository = manager.getRepository(PlotNodeEntity);
    const chain: PlotNodeEntity[] = [];
    const seen = new Set<string>([node.id]);
    let cursor = node.parent_id;
    while (cursor && chain.length < PLOT_NODE_DRAFT_MAX_PRECEDING && !seen.has(cursor)) {
      const parent = await repository.findOneBy({ id: cursor, tree_id: treeId });
      if (!parent) break;
      chain.push(parent);
      seen.add(parent.id);
      cursor = parent.parent_id;
    }
    return chain.reverse();
  }

  /** 归属角色只取 active；归档/合并角色不自动带入，排序保证上下文稳定 */
  private async loadOwnerCharacters(
    manager: EntityManager,
    workId: string,
    nodeId: string
  ): Promise<CharacterEntity[]> {
    const owners = await manager
      .getRepository(PlotNodeCharacterOwnerEntity)
      .find({ where: { work_id: workId, node_id: nodeId }, order: { created_at: 'ASC' } });
    if (owners.length === 0) return [];
    const characters = await manager.getRepository(CharacterEntity).find({
      where: { id: In(owners.map((owner) => owner.character_id)), work_id: workId, status: 'active' }
    });
    const byId = new Map(characters.map((character) => [character.id, character]));
    return owners
      .map((owner) => byId.get(owner.character_id))
      .filter((character): character is CharacterEntity => Boolean(character));
  }
}
