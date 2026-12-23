import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type { PlotTextAnchor } from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { PlotHealthService } from './plot-health.service';

/** 单节点关联段落上限（设计稿 §3.2 / TC-NTA-10） */
export const PLOT_ANCHOR_MAX = 50;
/** 同章 pid 集合缓存时长（设计稿 §4.2） */
const PID_CACHE_TTL_MS = 60_000;

export interface CreatePlotAnchorInput {
  chapter_id: string;
  paragraph_pid: string;
  excerpt: string;
  // W17 T08：仅内部调用（节点起草接受）传入 draft；公开接口不暴露，默认 manual
  source?: PlotTextAnchor['source'];
}

export interface PlotAnchorCreateResult {
  anchor: PlotTextAnchor;
  created: boolean;
}

export interface ChapterPlotNodeRef {
  paragraph_pid: string;
  excerpt: string;
  status: PlotTextAnchor['status'];
  nodes: Array<{ node_id: string; title: string }>;
}

export interface ChapterPlotNodeRefs {
  chapter_id: string;
  refs: ChapterPlotNodeRef[];
}

function mapAnchor(entity: PlotNodeTextAnchorEntity): PlotTextAnchor {
  return {
    id: entity.id,
    node_id: entity.node_id,
    chapter_id: entity.chapter_id,
    paragraph_pid: entity.paragraph_pid,
    excerpt: entity.excerpt,
    status: entity.status,
    invalid_reason: entity.invalid_reason as PlotTextAnchor['invalid_reason'],
    source: entity.source,
    created_at: entity.created_at.toISOString()
  };
}

// 递归收集文档内的块级 pid；空段落仍保留 pid，不做文字过滤（与锚点判定口径一致）
function collectPids(node: unknown, out = new Set<string>()): Set<string> {
  if (node === null || typeof node !== 'object') return out;
  const record = node as { type?: string; attrs?: { pid?: unknown }; content?: unknown[] };
  if (
    typeof record.attrs?.pid === 'string' &&
    record.type &&
    !['text', 'em', 'strong', 'code', 'link'].includes(record.type)
  ) {
    out.add(record.attrs.pid);
  }
  if (Array.isArray(record.content)) {
    for (const child of record.content) collectPids(child, out);
  }
  return out;
}

/**
 * M3c-4 剧情节点↔正文段落锚点服务。
 *
 * - 只存 paragraph_pid 与 excerpt 快照，正文零写入；
 * - 建立时校验 pid 存在与单节点上限，重复关联幂等；
 * - 列表 / 手动校验触发惰性判定：同章 pid 集合缓存 60s，缺失标 invalid(paragraph_missing)；
 * - 反查按章节聚合段落及其引用节点。
 */
@Injectable()
export class PlotAnchorService {
  private readonly pidCache = new Map<string, { expiresAt: number; pids: Set<string> }>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    // W17 T06：锚点变化后重算节点 derived_status（单测可省略）
    @Optional() @Inject(PlotHealthService) private readonly health?: PlotHealthService
  ) {}

  /** 建立关联：pid 必须存在；重复关联返回既有行（幂等） */
  async createAnchor(
    authorId: string,
    workId: string,
    nodeId: string,
    input: CreatePlotAnchorInput
  ): Promise<PlotAnchorCreateResult> {
    return this.createAnchorWithin(this.dataSource.manager, authorId, workId, nodeId, input);
  }

  /**
   * 事务内建立关联（W17 T08：通用修订接受事务复用同一入口）。
   * 校验、幂等与上限口径与 createAnchor 完全一致；传入事务 manager 以读到同事务内的正文变更。
   */
  async createAnchorWithin(
    manager: EntityManager,
    authorId: string,
    workId: string,
    nodeId: string,
    input: CreatePlotAnchorInput
  ): Promise<PlotAnchorCreateResult> {
    await this.assertOwnedWork(manager, authorId, workId);
    const { tree, node } = await this.requireNode(manager, workId, nodeId);
    const chapter = await this.requireChapter(manager, workId, input.chapter_id);

    const repository = manager.getRepository(PlotNodeTextAnchorEntity);
    const existing = await repository.findOneBy({
      node_id: node.id,
      chapter_id: chapter.id,
      paragraph_pid: input.paragraph_pid
    });
    if (existing) return { anchor: mapAnchor(existing), created: false };

    const count = await repository.countBy({ work_id: workId, node_id: node.id });
    if (count >= PLOT_ANCHOR_MAX) {
      throw new UnprocessableEntityException({ code: 'PLOT_ANCHOR_LIMIT', limit: PLOT_ANCHOR_MAX });
    }

    const pids = await this.chapterPids(chapter);
    if (!pids.has(input.paragraph_pid)) {
      throw new UnprocessableEntityException({ code: 'PLOT_ANCHOR_PID_NOT_FOUND' });
    }

    const saved = await repository.save(
      repository.create({
        id: randomUUID(),
        work_id: workId,
        tree_id: tree.id,
        node_id: node.id,
        chapter_id: chapter.id,
        paragraph_pid: input.paragraph_pid,
        excerpt: input.excerpt,
        status: 'active',
        invalid_reason: null,
        source: input.source ?? 'manual',
        created_by: authorId
      })
    );
    await this.audit.record(
      authorId,
      'plot_anchor_create',
      'plot_text_anchor',
      saved.id,
      { node_id: node.id, chapter_id: chapter.id, paragraph_pid: input.paragraph_pid, source: saved.source },
      workId,
      manager
    );
    // W17 T06：锚点建立后重算落笔状态（手改状态不受影响）
    await this.health?.recomputeDerivedStatus(manager, workId, [node.id]);
    return { anchor: mapAnchor(saved), created: true };
  }

  /** 列出节点关联并触发惰性校验（打开节点详情路径） */
  async listAnchors(authorId: string, workId: string, nodeId: string): Promise<PlotTextAnchor[]> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const { node } = await this.requireNode(manager, workId, nodeId);
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, node_id: node.id },
      order: { chapter_id: 'ASC', created_at: 'ASC' }
    });
    await this.refreshValidity(manager, authorId, workId, anchors);
    return anchors.map(mapAnchor);
  }

  /** 手动重新校验：清缓存后重新判定，返回最新状态 */
  async validateAnchors(authorId: string, workId: string, nodeId: string): Promise<PlotTextAnchor[]> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const { node } = await this.requireNode(manager, workId, nodeId);
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, node_id: node.id },
      order: { chapter_id: 'ASC', created_at: 'ASC' }
    });
    for (const chapterId of new Set(anchors.map((anchor) => anchor.chapter_id))) {
      this.pidCache.delete(chapterId);
    }
    await this.refreshValidity(manager, authorId, workId, anchors);
    return anchors.map(mapAnchor);
  }

  /** 解除关联：只删锚点行，不动正文与节点 */
  async deleteAnchor(
    authorId: string,
    workId: string,
    nodeId: string,
    anchorId: string
  ): Promise<{ deleted: boolean }> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const { node } = await this.requireNode(manager, workId, nodeId);
    const repository = manager.getRepository(PlotNodeTextAnchorEntity);
    const anchor = await repository.findOneBy({ id: anchorId, work_id: workId, node_id: node.id });
    if (!anchor) throw new NotFoundException('关联段落不存在');
    await repository.delete({ id: anchor.id });
    await this.audit.record(
      authorId,
      'plot_anchor_delete',
      'plot_text_anchor',
      anchor.id,
      { node_id: node.id, chapter_id: anchor.chapter_id, paragraph_pid: anchor.paragraph_pid },
      workId
    );
    // W17 T06：锚点删除后节点状态回到「未落笔」（若已无 active 锚点）
    await this.health?.recomputeDerivedStatus(manager, workId, [node.id]);
    return { deleted: true };
  }

  /** 反查：该章各段落被哪些剧情节点引用 */
  async listChapterRefs(
    authorId: string,
    workId: string,
    chapterId: string
  ): Promise<ChapterPlotNodeRefs> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const chapter = await this.requireChapter(manager, workId, chapterId);
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, chapter_id: chapter.id },
      order: { created_at: 'ASC' }
    });

    const nodeIds = Array.from(new Set(anchors.map((anchor) => anchor.node_id)));
    const nodes = nodeIds.length
      ? await manager.getRepository(PlotNodeEntity).find({ where: { id: In(nodeIds) } })
      : [];
    const nodeTitle = new Map(nodes.map((node) => [node.id, node.title]));

    const byPid = new Map<string, ChapterPlotNodeRef>();
    for (const anchor of anchors) {
      const entry = byPid.get(anchor.paragraph_pid) ?? {
        paragraph_pid: anchor.paragraph_pid,
        excerpt: anchor.excerpt,
        status: anchor.status,
        nodes: []
      };
      entry.nodes.push({ node_id: anchor.node_id, title: nodeTitle.get(anchor.node_id) ?? '' });
      byPid.set(anchor.paragraph_pid, entry);
    }
    return { chapter_id: chapter.id, refs: Array.from(byPid.values()) };
  }

  /**
   * 惰性失效判定：只处理 active 锚点，按章解析 pid 集合（缓存 60s），
   * 缺失标 invalid(paragraph_missing)；解析失败保持原状态并跳过。
   */
  private async refreshValidity(
    manager: EntityManager,
    authorId: string,
    workId: string,
    anchors: PlotNodeTextAnchorEntity[]
  ): Promise<void> {
    const active = anchors.filter((anchor) => anchor.status === 'active');
    if (active.length === 0) return;

    const byChapter = new Map<string, PlotNodeTextAnchorEntity[]>();
    for (const anchor of active) {
      const list = byChapter.get(anchor.chapter_id) ?? [];
      list.push(anchor);
      byChapter.set(anchor.chapter_id, list);
    }

    const corrections: string[] = [];
    for (const [chapterId, list] of byChapter) {
      const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
      if (!chapter) continue;
      let pids: Set<string>;
      try {
        pids = await this.chapterPids(chapter);
      } catch {
        continue;
      }
      for (const anchor of list) {
        if (!pids.has(anchor.paragraph_pid)) corrections.push(anchor.id);
      }
    }
    if (corrections.length === 0) return;

    try {
      await this.dataSource.transaction(async (m) => {
        const repository = m.getRepository(PlotNodeTextAnchorEntity);
        for (const anchorId of corrections) {
          await repository.update(
            { id: anchorId, work_id: workId },
            { status: 'invalid', invalid_reason: 'paragraph_missing' }
          );
        }
        await this.audit.record(
          authorId,
          'plot_anchor_invalidate',
          'plot_text_anchor',
          null,
          { anchor_ids: corrections, reason: 'paragraph_missing' },
          workId,
          m
        );
      });
      const invalidIds = new Set(corrections);
      const affectedNodes: string[] = [];
      for (const anchor of anchors) {
        if (invalidIds.has(anchor.id)) {
          anchor.status = 'invalid';
          anchor.invalid_reason = 'paragraph_missing';
          affectedNodes.push(anchor.node_id);
        }
      }
      // W17 T06：段落缺失导致锚点失效，节点状态改判「在写」（best-effort）
      await this.health?.recomputeDerivedStatus(this.dataSource.manager, workId, affectedNodes);
    } catch {
      // best-effort：判定落库失败不阻塞读取
    }
  }

  /** 正文变更后清空该章 pid 缓存（W17 T08：接受起草结果后调用，保证新锚点看到最新段落） */
  clearChapterPidCache(chapterId: string): void {
    this.pidCache.delete(chapterId);
  }

  private async chapterPids(chapter: ChapterEntity): Promise<Set<string>> {
    const cached = this.pidCache.get(chapter.id);
    if (cached && cached.expiresAt > Date.now()) return cached.pids;
    const pids = collectPids(chapter.document);
    this.pidCache.set(chapter.id, { expiresAt: Date.now() + PID_CACHE_TTL_MS, pids });
    return pids;
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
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

  private async requireChapter(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');
    return chapter;
  }
}
