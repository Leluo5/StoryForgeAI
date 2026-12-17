import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  annotationKindSchema,
  annotationStateSchema,
  CHAPTER_ANNOTATIONS_MAX,
  type AnnotationKind,
  type AnnotationRef,
  type AnnotationState,
  type ChapterAnnotationsQuery,
  type ChapterAnnotationsResponse
} from '@storyforge/contracts';
import { CommentAnnotationAdapter } from './comment-annotation.adapter';
import { CharacterAnnotationAdapter } from './character-annotation.adapter';
import { KnowledgeCitationAdapter } from './knowledge-citation.adapter';
import { PlotAnchorAdapter } from './plot-anchor.adapter';
import type { AnnotationAdapter, AnnotationQueryContext } from './annotation.types';

// M-Ed-6 T03 本章批注聚合读取（设计 02 §四）
// 口径：
//   - 按 kind 调适配器，每个适配器只查当前章；`Promise.allSettled`，单类失败 → 200 + partial + warnings；
//   - 服务端只做 state/权限过滤与截断（≤1000），不解析 ProseMirror 位置、不算段落计数；
//   - 跨作品/不存在章节一律 404，不泄露存在性；
//   - 默认排除 hidden（已解决评论）/ detached（已解除引用）/ invalid（失效角色锚点），
//     显式 state 请求时按请求返回；不做服务端缓存（P0）。
export const ANNOTATION_CHAPTER_NOT_FOUND = 'ANNOTATION_CHAPTER_NOT_FOUND';

const PRIORITY_ORDER: Record<AnnotationRef['priority'], number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function parseList<T extends string>(value: string | undefined, isAllowed: (input: string) => input is T): Set<T> {
  const result = new Set<T>();
  if (!value) return result;
  for (const item of value.split(',')) {
    const trimmed = item.trim();
    if (isAllowed(trimmed)) result.add(trimmed);
  }
  return result;
}

function isKind(value: string): value is AnnotationKind {
  return annotationKindSchema.safeParse(value).success;
}

function isState(value: string): value is AnnotationState {
  return annotationStateSchema.safeParse(value).success;
}

@Injectable()
export class ChapterAnnotationService {
  private readonly adapters: AnnotationAdapter[];

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(CommentAnnotationAdapter) comment: CommentAnnotationAdapter,
    @Inject(CharacterAnnotationAdapter) character: CharacterAnnotationAdapter,
    @Inject(KnowledgeCitationAdapter) citation: KnowledgeCitationAdapter,
    @Inject(PlotAnchorAdapter) plot: PlotAnchorAdapter
  ) {
    this.adapters = [comment, character, citation, plot];
  }

  async annotations(
    authorId: string,
    workId: string,
    chapterId: string,
    query: ChapterAnnotationsQuery
  ): Promise<ChapterAnnotationsResponse> {
    const chapter = await this.loadChapter(authorId, workId, chapterId);
    const requestedKinds = parseList(query.kinds, isKind);
    const kinds = requestedKinds.size > 0 ? requestedKinds : new Set<AnnotationKind>(annotationKindSchema.options);
    const states = parseList(query.state, isState);
    const context: AnnotationQueryContext = {
      authorId,
      workId,
      chapterId,
      kinds,
      states: states.size > 0 ? states : null,
      includeResolved: query.includeResolved === true || query.includeResolved === 'true' || query.includeResolved === '1'
    };

    const active = this.adapters.filter((adapter) => adapter.kinds.some((kind) => kinds.has(kind)));
    const settled = await Promise.allSettled(active.map((adapter) => adapter.load(context)));
    const warnings: string[] = [];
    const merged: AnnotationRef[] = [];
    settled.forEach((result, index) => {
      const adapter = active[index]!;
      if (result.status === 'fulfilled') {
        merged.push(...result.value.filter((annotation) => kinds.has(annotation.kind)));
      } else {
        warnings.push(`${adapter.name} 适配器读取失败`);
      }
    });

    const filtered = merged.filter((annotation) => {
      if (context.states) return context.states.has(annotation.state);
      // 默认口径：hidden（已解决评论）跟随 includeResolved；detached/invalid 需显式请求
      if (annotation.state === 'hidden') return context.includeResolved;
      if (annotation.state === 'detached' || annotation.state === 'invalid') return false;
      return true;
    });
    filtered.sort(
      (left, right) =>
        PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority] ||
        new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime() ||
        left.id.localeCompare(right.id)
    );

    return {
      chapter_id: chapter.id,
      chapter_version: chapter.version,
      partial: warnings.length > 0,
      truncated: filtered.length > CHAPTER_ANNOTATIONS_MAX,
      ...(warnings.length > 0 ? { warnings } : {}),
      annotations: filtered.slice(0, CHAPTER_ANNOTATIONS_MAX)
    };
  }

  /** 章节属于当前作者的作品才可读；否则 404（跨作品不泄露存在性） */
  private async loadChapter(
    authorId: string,
    workId: string,
    chapterId: string
  ): Promise<{ id: string; version: number }> {
    const rows: Array<{ id: string; version: number | string }> = await this.dataSource.query(
      `SELECT c.id, c.version
       FROM chapters c
       JOIN works w ON w.id = c.work_id
       WHERE c.id = $1 AND c.work_id = $2 AND w.author_id = $3
       LIMIT 1`,
      [chapterId, workId, authorId]
    );
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) {
      throw new NotFoundException({ code: ANNOTATION_CHAPTER_NOT_FOUND, message: '章节不存在' });
    }
    return { id: row.id, version: Number(row.version) };
  }
}
