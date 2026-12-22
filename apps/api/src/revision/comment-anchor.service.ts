import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { commentAnchorSchema } from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { CommentThreadEntity } from '../database/comment-thread.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from './audit.service';
import { resolveCommentAnchor, type AnchorOrphanReason } from './comment-anchor';

// P1-12：章节正文变化后的评论锚点自动处理。
// - 只按 chapter_id 读本章顶层评论（replies 跟随父线程），不做全量扫描；
// - 原文仍在 → 保留/迁移偏移；原文缺失 → orphaned，保留内容、作者与原文引用，不物理删除；
// - 记录 anchor_orphaned_reason / anchor_orphaned_at；重复执行不产生额外写入（幂等）；
// - 章节保存等主链路只调用 scheduleChapterReconcile（2s 防抖、失败只记日志），不阻塞保存。

/** 章节保存后防抖时间（与剧情锚点校验一致：每章一个 job，不跟随按键） */
export const COMMENT_ANCHOR_DEBOUNCE_MS = 2_000;

export interface CommentAnchorReconcileResult {
  chapter_id: string;
  checked: number;
  relocated: number;
  orphaned: number;
  restored: number;
}

interface ReconcileContext {
  workId: string;
  actorId: string;
  audit?: AuditService | undefined;
}

interface ReconcileChapter {
  id: string;
  version: number;
  document: unknown;
}

/**
 * 在给定事务内处理一章的评论锚点。
 * 调用方负责事务与章节归属校验；merge 等批量结构操作可直接复用，保证删除来源章前评论不丢。
 */
export async function reconcileChapterComments(
  manager: EntityManager,
  chapter: ReconcileChapter,
  context: ReconcileContext
): Promise<CommentAnchorReconcileResult> {
  const repository = manager.getRepository(CommentThreadEntity);
  const roots = await repository.createQueryBuilder('comment')
    .where('comment.chapter_id = :chapterId', { chapterId: chapter.id })
    .andWhere('comment.parent_id IS NULL')
    .orderBy('comment.created_at', 'ASC')
    .setLock('pessimistic_write')
    .getMany();

  const result: CommentAnchorReconcileResult = {
    chapter_id: chapter.id,
    checked: roots.length,
    relocated: 0,
    orphaned: 0,
    restored: 0
  };
  if (roots.length === 0) return result;

  const now = new Date();
  const changedReplies = new Map<string, { status: string; reason: string | null; at: Date | null }>();

  for (const thread of roots) {
    const parsed = commentAnchorSchema.safeParse(thread.anchor);
    if (!parsed.success) {
      // 历史脏锚点：不做几何推断，直接标失联并记录原因，避免面板继续展示错误位置
      if (thread.anchor_status !== 'orphaned' || thread.anchor_orphaned_reason !== 'invalid_anchor') {
        thread.anchor_status = 'orphaned';
        thread.anchor_orphaned_reason = 'invalid_anchor';
        thread.anchor_orphaned_at = now;
        await repository.save(thread);
        result.orphaned += 1;
        changedReplies.set(thread.id, { status: 'orphaned', reason: 'invalid_anchor', at: now });
      }
      continue;
    }

    const previousStatus = thread.anchor_status;
    const previousAnchor = thread.anchor;
    const resolution = resolveCommentAnchor(parsed.data, chapter.document, chapter.version);

    if (resolution.anchor_status === 'attached') {
      const offsetMoved = previousAnchor.start !== resolution.anchor.start || previousAnchor.end !== resolution.anchor.end;
      const versionChanged = previousAnchor.version !== resolution.anchor.version
        || previousAnchor.original_text !== resolution.anchor.original_text;
      if (previousStatus !== 'attached' || thread.anchor_orphaned_reason || thread.anchor_orphaned_at || offsetMoved || versionChanged) {
        thread.anchor = resolution.anchor as unknown as Record<string, unknown>;
        thread.anchor_status = 'attached';
        thread.anchor_orphaned_reason = null;
        thread.anchor_orphaned_at = null;
        await repository.save(thread);
        if (previousStatus === 'orphaned') result.restored += 1;
        else if (offsetMoved) result.relocated += 1;
        changedReplies.set(thread.id, { status: 'attached', reason: null, at: null });
      }
      continue;
    }

    const reason: AnchorOrphanReason = resolution.orphaned_reason ?? 'quote_missing';
    if (previousStatus !== 'orphaned' || thread.anchor_orphaned_reason !== reason) {
      thread.anchor_status = 'orphaned';
      thread.anchor_orphaned_reason = reason;
      thread.anchor_orphaned_at = now;
      await repository.save(thread);
      result.orphaned += 1;
      changedReplies.set(thread.id, { status: 'orphaned', reason, at: now });
    }
  }

  // 回复跟随父线程状态（回复不参与正文装饰，面板按同一线程展示失联标记）
  for (const [parentId, state] of changedReplies) {
    await manager.query(
      `UPDATE comment_threads
          SET anchor_status = $2,
              anchor_orphaned_reason = $3,
              anchor_orphaned_at = $4,
              updated_at = now()
        WHERE parent_id = $1
          AND (anchor_status IS DISTINCT FROM $2 OR anchor_orphaned_reason IS DISTINCT FROM $3)`,
      [parentId, state.status, state.reason, state.at]
    );
  }

  if (result.relocated > 0 || result.orphaned > 0 || result.restored > 0) {
    await context.audit?.record(
      context.actorId,
      'comment_anchor_reconcile',
      'chapter',
      chapter.id,
      {
        chapter_id: chapter.id,
        checked: result.checked,
        relocated: result.relocated,
        orphaned: result.orphaned,
        restored: result.restored,
        chapter_version: chapter.version
      },
      context.workId,
      manager
    );
  }
  return result;
}

@Injectable()
export class CommentAnchorLifecycleService {
  private readonly logger = new Logger(CommentAnchorLifecycleService.name);
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService
  ) {}

  /** 校验章节归属后处理该章评论锚点（单事务、只读本章评论） */
  async reconcileChapter(authorId: string, workId: string, chapterId: string): Promise<CommentAnchorReconcileResult> {
    return this.dataSource.transaction(async (manager) => {
      const chapter = await manager.getRepository(ChapterEntity).createQueryBuilder('chapter')
        .innerJoin(WorkEntity, 'work', 'work.id = chapter.work_id')
        .where('chapter.id = :chapterId', { chapterId })
        .andWhere('chapter.work_id = :workId', { workId })
        .andWhere('work.author_id = :authorId', { authorId })
        .getOne();
      if (!chapter) throw new NotFoundException('Chapter not found');
      return reconcileChapterComments(manager, chapter, { workId, actorId: authorId, audit: this.audit });
    });
  }

  /** 供已在事务内的结构操作（如章节合并删除来源章）复用，避免二次开事务 */
  reconcileInTransaction(
    manager: EntityManager,
    chapter: ReconcileChapter,
    workId: string,
    actorId: string
  ): Promise<CommentAnchorReconcileResult> {
    return reconcileChapterComments(manager, chapter, { workId, actorId, audit: this.audit });
  }

  /** 章节保存/AI 接受后防抖 2 秒（每章一个 job），失败只记日志，不影响主链路 */
  scheduleChapterReconcile(workId: string, chapterId: string, authorId: string): void {
    const key = `${workId}:${chapterId}`;
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.reconcileChapter(authorId, workId, chapterId).catch((error: unknown) => {
        this.logger.warn(`comment anchor reconcile failed for chapter ${chapterId}: ${String(error)}`);
      });
    }, COMMENT_ANCHOR_DEBOUNCE_MS);
    // 不阻塞进程退出（测试与脚本场景）
    timer.unref?.();
    this.timers.set(key, timer);
  }
}
