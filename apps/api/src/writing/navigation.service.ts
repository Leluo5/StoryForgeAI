import type {
  ChapterNavigationResponse,
  ChapterNavChapterNode,
  ChapterNavPending,
  ChapterNavVolumeNode
} from '@storyforge/contracts';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { countDocumentCharacters } from './work.service';

/** 开关关闭时端点返回 404 的错误码（技术方案 §1.3 关闭行为） */
export const CHAPTER_NAV_AGGREGATE_DISABLED = 'CHAPTER_NAV_DISABLED';

// 计数口径与技术方案 §2.2 一致：修订为待处理态、待办为未完成态、评论为未解决态。
const PENDING_REVISION_STATUSES = ['pending', 'partially_resolved'] as const;
const PENDING_TODO_STATUSES = ['open', 'in_progress'] as const;
const PENDING_COMMENT_STATUSES = ['open', 'reopened'] as const;

/** 归属校验 + 卷清单合并为一次查询；作品不存在或不属于该作者时返回空数组 */
const WORK_VOLUMES_SQL = `
  SELECT v.id AS volume_id,
         v.title AS volume_title,
         v.position AS volume_position,
         v.word_target AS volume_word_target
  FROM works w
  LEFT JOIN volumes v ON v.work_id = w.id
  WHERE w.id = $1 AND w.author_id = $2
  ORDER BY v.position ASC
`;

const CHAPTERS_SQL = `
  SELECT id, volume_id, title, position, stage, word_target, updated_at, document
  FROM chapters
  WHERE work_id = $1
  ORDER BY position ASC, id ASC
`;

const REVISION_COUNTS_SQL = `
  SELECT r.chapter_id, count(*)::int AS total
  FROM revision_sets r
  JOIN chapters c ON c.id = r.chapter_id
  WHERE c.work_id = $1 AND r.status = ANY($2::text[])
  GROUP BY r.chapter_id
`;

const TODO_COUNTS_SQL = `
  SELECT t.chapter_id, count(*)::int AS total
  FROM todos t
  WHERE t.work_id = $1 AND t.chapter_id IS NOT NULL AND t.status = ANY($2::text[])
  GROUP BY t.chapter_id
`;

const COMMENT_COUNTS_SQL = `
  SELECT ct.chapter_id, count(*)::int AS total
  FROM comment_threads ct
  JOIN chapters c ON c.id = ct.chapter_id
  WHERE c.work_id = $1 AND ct.status = ANY($2::text[])
  GROUP BY ct.chapter_id
`;

export interface NavigationVolumeRow {
  volume_id: string | null;
  volume_title: string | null;
  volume_position: number | null;
  volume_word_target: number | null;
}

export interface NavigationChapterRow {
  id: string;
  volume_id: string;
  title: string;
  position: number;
  stage: string;
  word_target: number;
  updated_at: Date;
  document: unknown;
}

export interface NavigationCountRow {
  chapter_id: string;
  total: number;
}

const EMPTY_PENDING: ChapterNavPending = { revisions: 0, todos: 0, comments: 0 };

type PresentVolumeRow = NavigationVolumeRow & {
  volume_id: string;
  volume_title: string;
  volume_word_target: number;
};

/** 作品无卷时 LEFT JOIN 产生单行 null 卷，需过滤掉 */
function hasVolume(row: NavigationVolumeRow): row is PresentVolumeRow {
  return row.volume_id !== null && row.volume_title !== null && row.volume_word_target !== null;
}

function toCountMap(rows: NavigationCountRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.chapter_id, Number(row.total)]));
}

/**
 * 卷/章两级导航拼装（纯函数，无 IO）：计数按 chapter_id 分组后在此内存汇总，
 * 卷节点字数为卷内章之和、最后编辑取卷内最大值，保证「卷汇总 = 章之和」。
 */
export function assembleChapterNavigation(
  workId: string,
  volumeRows: NavigationVolumeRow[],
  chapterRows: NavigationChapterRow[],
  revisionCounts: NavigationCountRow[],
  todoCounts: NavigationCountRow[],
  commentCounts: NavigationCountRow[]
): ChapterNavigationResponse {
  const revisions = toCountMap(revisionCounts);
  const todos = toCountMap(todoCounts);
  const comments = toCountMap(commentCounts);

  const volumes: ChapterNavVolumeNode[] = volumeRows.filter(hasVolume).map((row) => ({
    id: row.volume_id,
    title: row.volume_title,
    type: 'volume',
    stage: null,
    wordCount: 0,
    wordTarget: row.volume_word_target,
    pending: { ...EMPTY_PENDING },
    lastEditedAt: null,
    chapters: []
  }));

  const volumeIndex = new Map(volumes.map((volume) => [volume.id, volume]));

  for (const row of chapterRows) {
    const volume = volumeIndex.get(row.volume_id);
    if (!volume) continue;
    const wordCount = countDocumentCharacters(row.document);
    const node: ChapterNavChapterNode = {
      id: row.id,
      title: row.title,
      type: 'chapter',
      stage: row.stage as ChapterNavChapterNode['stage'],
      wordCount,
      wordTarget: Number(row.word_target),
      pending: {
        revisions: revisions.get(row.id) ?? 0,
        todos: todos.get(row.id) ?? 0,
        comments: comments.get(row.id) ?? 0
      },
      lastEditedAt: row.updated_at.toISOString()
    };
    volume.chapters.push(node);
    volume.wordCount += wordCount;
    volume.pending.revisions += node.pending.revisions;
    volume.pending.todos += node.pending.todos;
    volume.pending.comments += node.pending.comments;
    const editedAt = node.lastEditedAt;
    if (volume.lastEditedAt === null || Date.parse(editedAt) > Date.parse(volume.lastEditedAt)) {
      volume.lastEditedAt = editedAt;
    }
  }

  return { work_id: workId, volumes };
}

@Injectable()
export class NavigationService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 章节导航聚合（GET /works/:workId/navigation）。
   * 固定 5 次查询，与章节数无关：归属+卷 1、章 1、修订/待办/评论计数各 1（技术方案 §2.2）。
   * 只读：不写审计、不推进版本。
   */
  getNavigation(authorId: string, workId: string): Promise<ChapterNavigationResponse> {
    return this.dataSource.transaction(async (manager) =>
      this.aggregate(manager, authorId, workId)
    );
  }

  private async aggregate(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<ChapterNavigationResponse> {
    const volumeRows = await manager.query<NavigationVolumeRow[]>(WORK_VOLUMES_SQL, [workId, authorId]);
    // 作品不存在或不属于当前作者：LEFT JOIN 无行，区别于「作品无卷」的单行 null 卷
    if (volumeRows.length === 0) throw new NotFoundException('Work not found');

    const chapterRows = await manager.query<NavigationChapterRow[]>(CHAPTERS_SQL, [workId]);
    const revisionCounts = await manager.query<NavigationCountRow[]>(REVISION_COUNTS_SQL, [
      workId,
      PENDING_REVISION_STATUSES
    ]);
    const todoCounts = await manager.query<NavigationCountRow[]>(TODO_COUNTS_SQL, [
      workId,
      PENDING_TODO_STATUSES
    ]);
    const commentCounts = await manager.query<NavigationCountRow[]>(COMMENT_COUNTS_SQL, [
      workId,
      PENDING_COMMENT_STATUSES
    ]);

    return assembleChapterNavigation(workId, volumeRows, chapterRows, revisionCounts, todoCounts, commentCounts);
  }
}
