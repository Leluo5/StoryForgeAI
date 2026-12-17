// M-Ed-6 T04 正文知识引用写入（设计 02 §五）
// 依据：docs/04-功能交付档案/M-Ed-6-正文批注与知识引用/02-技术方案.md §5.1、§5.2、§5.3
// 职责：创建引用（幂等）、自动收录作品库引用（ensureRefForEntry）、重挂（同章）、写审计。
// 边界：
//   - `excerpt` 只保存摘录，**不写 chapters.document、不改 content_hash**，前端也不得插入正文；
//   - 段落粒度取选区起点所在段，range_start/range_end 是段内相对偏移；
//   - 跨作品/不存在章节一律 404，不泄露存在性；
//   - `inspiration` 不自动收录；已存在的 manual 引用不被 citation 降级；
//   - AI 不自动写引用：本服务只由用户显式操作触发。

import {
  Inject,
  Injectable,
  NotFoundException,
  ConflictException,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import {
  KNOWLEDGE_CITATION_EXCERPT_MAX,
  type KnowledgeCitationCreateRequest,
  type KnowledgeCitationCreateResponse,
  type KnowledgeCitationRebindRequest,
  type KnowledgeCitationStatus,
  type KnowledgeCitationType,
  type KnowledgeTextCitation
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { AuditService } from '../revision/audit.service';
import { listParagraphs } from '../writing/chapter-text';
import { KnowledgeRefsService } from './refs.service';

export const CITATION_CHAPTER_NOT_FOUND = 'KNOWLEDGE_CITATION_CHAPTER_NOT_FOUND';
export const CITATION_ENTRY_NOT_FOUND = 'KNOWLEDGE_CITATION_ENTRY_NOT_FOUND';
export const CITATION_PARAGRAPH_NOT_FOUND = 'KNOWLEDGE_CITATION_PARAGRAPH_NOT_FOUND';
export const CITATION_RANGE_INVALID = 'KNOWLEDGE_CITATION_RANGE_INVALID';
export const CITATION_NOT_FOUND = 'KNOWLEDGE_CITATION_NOT_FOUND';
export const CITATION_DETACHED = 'KNOWLEDGE_CITATION_DETACHED';
export const CITATION_REBIND_CROSS_CHAPTER = 'KNOWLEDGE_CITATION_REBIND_CROSS_CHAPTER';

// 创建入参：HTTP 层 ZodValidationPipe 会补默认 citation_type='reference'；
// 服务层仍按「缺省即 reference」兜底，便于直接调用与测试（契约默认值单点保持）。
type CitationCreateInput = Omit<KnowledgeCitationCreateRequest, 'citation_type'> & {
  citation_type?: KnowledgeCitationType;
};

interface CitationRow {
  id: string;
  work_id: string;
  entry_id: string | null;
  entry_title_snapshot: string;
  entry_type_snapshot: string;
  chapter_id: string;
  paragraph_pid: string;
  range_start: number | null;
  range_end: number | null;
  excerpt: string;
  citation_type: string;
  detached_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  entry_title?: string | null;
  entry_type?: string | null;
  deleted_at?: Date | string | null;
}

interface ChapterRow {
  id: string;
  document: unknown;
}

/** 状态派生（不落库）：detached_at → detached；entry_id 空 → invalid；条目软删 → source_deleted */
export function deriveCitationStatus(row: {
  detached_at: Date | string | null;
  entry_id: string | null;
  deleted_at?: Date | string | null;
}): KnowledgeCitationStatus {
  if (row.detached_at !== null) return 'detached';
  if (row.entry_id === null) return 'invalid';
  if (row.deleted_at !== null && row.deleted_at !== undefined) return 'source_deleted';
  return 'active';
}

function toCitation(row: CitationRow): KnowledgeTextCitation {
  return {
    id: row.id,
    work_id: row.work_id,
    entry_id: row.entry_id,
    // 实时标题/类型优先；条目彻底删后回退快照（entry_id 已 SET NULL）
    entry_title: (row.entry_title ?? row.entry_title_snapshot).slice(0, 200),
    entry_type: (row.entry_type ?? row.entry_type_snapshot).slice(0, 32),
    chapter_id: row.chapter_id,
    paragraph_pid: row.paragraph_pid,
    range_start: row.range_start,
    range_end: row.range_end,
    excerpt: row.excerpt,
    citation_type: row.citation_type as KnowledgeCitationType,
    status: deriveCitationStatus(row),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString()
  };
}

/** 摘录缺省：有范围取段内原文，否则取段首 ≤120 字；只存摘录，不写正文 */
function deriveExcerpt(text: string, start: number | null, end: number | null): string {
  if (start !== null && end !== null) {
    return text.slice(start, end).slice(0, KNOWLEDGE_CITATION_EXCERPT_MAX);
  }
  return text.slice(0, KNOWLEDGE_CITATION_EXCERPT_MAX);
}

@Injectable()
export class KnowledgeCitationsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeRefsService) private readonly refs: KnowledgeRefsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  // ───────────────────────────── 创建引用（幂等） ─────────────────────────────

  async create(
    authorId: string,
    workId: string,
    chapterId: string,
    input: CitationCreateInput
  ): Promise<KnowledgeCitationCreateResponse> {
    return this.dataSource.transaction(async (manager) => {
      const chapter = await this.loadChapter(manager, authorId, workId, chapterId);
      const entry = await this.loadVisibleEntry(manager, authorId, workId, input.entry_id);
      const { text, rangeStart, rangeEnd } = this.locateParagraph(
        chapter.document,
        input.paragraph_pid,
        input.range_start ?? null,
        input.range_end ?? null
      );
      const excerpt = (input.excerpt ?? deriveExcerpt(text, rangeStart, rangeEnd)).slice(
        0,
        KNOWLEDGE_CITATION_EXCERPT_MAX
      );
      const citationType = input.citation_type ?? 'reference';
      const existingRows: CitationRow[] = await manager.query(
        `SELECT * FROM knowledge_text_citations
         WHERE entry_id = $1 AND chapter_id = $2 AND paragraph_pid = $3
         LIMIT 1`,
        [input.entry_id, chapterId, input.paragraph_pid]
      );
      const existing = existingRows[0];
      let citationId: string;
      let created: boolean;
      if (existing) {
        // 已存在（含已解除）→ 更新范围/摘录/类型并恢复，返回 200
        citationId = existing.id;
        created = false;
        await manager.query(
          `UPDATE knowledge_text_citations
              SET range_start = $2, range_end = $3, excerpt = $4, citation_type = $5,
                  detached_at = NULL, updated_at = now()
            WHERE id = $1`,
          [citationId, rangeStart, rangeEnd, excerpt, citationType]
        );
      } else {
        citationId = randomUUID();
        created = true;
        try {
          await manager.query(
            `INSERT INTO knowledge_text_citations
               (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id,
                paragraph_pid, range_start, range_end, excerpt, citation_type, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              citationId,
              workId,
              entry.id,
              entry.title,
              entry.entry_type,
              chapterId,
              input.paragraph_pid,
              rangeStart,
              rangeEnd,
              excerpt,
              citationType,
              authorId
            ]
          );
        } catch (err) {
          const e = err as { code?: string };
          if (e?.code !== '23505') throw err;
          // 并发创建：唯一键冲突后改走更新路径，保持幂等
          const raced: CitationRow[] = await manager.query(
            `SELECT * FROM knowledge_text_citations
             WHERE entry_id = $1 AND chapter_id = $2 AND paragraph_pid = $3
             LIMIT 1`,
            [input.entry_id, chapterId, input.paragraph_pid]
          );
          const row = raced[0];
          if (!row) throw err;
          citationId = row.id;
          created = false;
          await manager.query(
            `UPDATE knowledge_text_citations
                SET range_start = $2, range_end = $3, excerpt = $4, citation_type = $5,
                    detached_at = NULL, updated_at = now()
              WHERE id = $1`,
            [citationId, rangeStart, rangeEnd, excerpt, citationType]
          );
        }
      }

      // 自动收录：仅 reference / excerpt 且条目为可见全局条目；inspiration 跳过
      if (citationType !== 'inspiration') {
        await this.refs.ensureRefForEntry(manager, {
          actorId: authorId,
          workId,
          entry,
          origin: 'citation'
        });
      }

      await this.audit.record(
        authorId,
        'knowledge_citation_created',
        'knowledge_citation',
        citationId,
        {
          chapter_id: chapterId,
          paragraph_pid: input.paragraph_pid,
          entry_id: entry.id,
          citation_type: citationType,
          created
        },
        workId,
        manager
      );

      const row = await this.loadCitationRow(manager, citationId);
      return { citation: toCitation(row), created };
    });
  }

  // ───────────────────────────── 重挂（仅同章） ─────────────────────────────

  async rebind(
    authorId: string,
    workId: string,
    citationId: string,
    input: KnowledgeCitationRebindRequest
  ): Promise<{ citation: KnowledgeTextCitation }> {
    return this.dataSource.transaction(async (manager) => {
      const rows: CitationRow[] = await manager.query(
        `SELECT c.* FROM knowledge_text_citations c
           JOIN works w ON w.id = c.work_id
         WHERE c.id = $1 AND c.work_id = $2 AND w.author_id = $3
         LIMIT 1`,
        [citationId, workId, authorId]
      );
      const citation = rows[0];
      if (!citation) {
        throw new NotFoundException({ code: CITATION_NOT_FOUND, message: '引用不存在' });
      }
      if (citation.detached_at !== null) {
        throw new ConflictException({
          code: CITATION_DETACHED,
          message: '引用已解除，需重新创建',
          details: { code: CITATION_DETACHED, citation_id: citationId }
        });
      }
      const chapter = await this.loadChapter(manager, authorId, workId, citation.chapter_id);
      const paragraphs = listParagraphs(chapter.document);
      const paragraph = paragraphs.find((item) => item.pid === input.paragraph_pid);
      if (!paragraph) {
        // 同作品其他章存在该段 → 跨章重挂 409；否则视为段落已不存在 422
        const elsewhere = await this.findParagraphInWork(manager, workId, citation.chapter_id, input.paragraph_pid);
        if (elsewhere) {
          throw new ConflictException({
            code: CITATION_REBIND_CROSS_CHAPTER,
            message: '只能重挂到同一章',
            details: {
              code: CITATION_REBIND_CROSS_CHAPTER,
              chapter_id: citation.chapter_id,
              target_chapter_id: elsewhere
            }
          });
        }
        throw new UnprocessableEntityException({
          code: CITATION_PARAGRAPH_NOT_FOUND,
          message: '段落不存在',
          details: { code: CITATION_PARAGRAPH_NOT_FOUND, paragraph_pid: input.paragraph_pid }
        });
      }
      const rangeStart = input.range_start ?? null;
      const rangeEnd = input.range_end ?? null;
      this.assertRange(paragraph.text, rangeStart, rangeEnd);
      const excerpt = (input.excerpt ?? deriveExcerpt(paragraph.text, rangeStart, rangeEnd)).slice(
        0,
        KNOWLEDGE_CITATION_EXCERPT_MAX
      );

      await manager.query(
        `UPDATE knowledge_text_citations
            SET paragraph_pid = $2, range_start = $3, range_end = $4, excerpt = $5, updated_at = now()
          WHERE id = $1`,
        [citationId, input.paragraph_pid, rangeStart, rangeEnd, excerpt]
      );
      await this.audit.record(
        authorId,
        'knowledge_citation_rebound',
        'knowledge_citation',
        citationId,
        {
          chapter_id: citation.chapter_id,
          from_pid: citation.paragraph_pid,
          to_pid: input.paragraph_pid
        },
        workId,
        manager
      );

      const row = await this.loadCitationRow(manager, citationId);
      return { citation: toCitation(row) };
    });
  }

  // ───────────────────────────── 解除引用（软删，幂等） ─────────────────────────────

  /**
   * 解除正文引用（设计 02 §5.3）：置 `detached_at=now()`，幂等；**不删除作品库项**。
   * 已解除再次调用直接返回当前引用，不刷新时间戳。
   */
  async detach(
    authorId: string,
    workId: string,
    citationId: string
  ): Promise<{ citation: KnowledgeTextCitation }> {
    return this.dataSource.transaction(async (manager) => {
      const rows: CitationRow[] = await manager.query(
        `SELECT c.* FROM knowledge_text_citations c
           JOIN works w ON w.id = c.work_id
         WHERE c.id = $1 AND c.work_id = $2 AND w.author_id = $3
         LIMIT 1`,
        [citationId, workId, authorId]
      );
      const citation = rows[0];
      if (!citation) {
        throw new NotFoundException({ code: CITATION_NOT_FOUND, message: '引用不存在' });
      }
      if (citation.detached_at === null) {
        await manager.query(
          `UPDATE knowledge_text_citations SET detached_at = now(), updated_at = now() WHERE id = $1`,
          [citationId]
        );
        await this.audit.record(
          authorId,
          'knowledge_citation_detached',
          'knowledge_citation',
          citationId,
          {
            chapter_id: citation.chapter_id,
            entry_id: citation.entry_id
          },
          workId,
          manager
        );
      }
      const row = await this.loadCitationRow(manager, citationId);
      return { citation: toCitation(row) };
    });
  }

  // ───────────────────────────── 内部 ─────────────────────────────

  /** 章节属于当前作者的作品才可写；否则 404（跨作品不泄露存在性） */
  private async loadChapter(
    manager: EntityManager,
    authorId: string,
    workId: string,
    chapterId: string
  ): Promise<ChapterRow> {
    const rows = (await manager.query(
      `SELECT c.id, c.document
         FROM chapters c
         JOIN works w ON w.id = c.work_id
        WHERE c.id = $1 AND c.work_id = $2 AND w.author_id = $3
        LIMIT 1`,
      [chapterId, workId, authorId]
    )) as ChapterRow[];
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({ code: CITATION_CHAPTER_NOT_FOUND, message: '章节不存在' });
    }
    return row;
  }

  /** 条目可见性：作者全局库条目（含作品私有可见性）或本作品库条目；软删/不可见一律 404 */
  private async loadVisibleEntry(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entryId: string
  ): Promise<KnowledgeEntryEntity> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    const notFound = () =>
      new NotFoundException({ code: CITATION_ENTRY_NOT_FOUND, message: '知识条目不存在或不可见' });
    if (!entry || entry.deleted_at) throw notFound();
    if (entry.library_scope === 'work') {
      if (entry.owner_id !== authorId || entry.work_id !== workId) throw notFound();
      return entry;
    }
    if (entry.owner_id !== authorId) throw notFound();
    // W18 T06：visibility='work' 的全局条目只对 home_work_id 作品可见
    const visibility = entry.visibility ?? 'global';
    if (visibility === 'work' && entry.home_work_id !== workId) throw notFound();
    return entry;
  }

  /** 段落必须存在于当前章；返回段内纯文本与归一化范围 */
  private locateParagraph(
    document: unknown,
    pid: string,
    rangeStart: number | null,
    rangeEnd: number | null
  ): { text: string; rangeStart: number | null; rangeEnd: number | null } {
    const paragraph = listParagraphs(document).find((item) => item.pid === pid);
    if (!paragraph) {
      throw new UnprocessableEntityException({
        code: CITATION_PARAGRAPH_NOT_FOUND,
        message: '段落不存在',
        details: { code: CITATION_PARAGRAPH_NOT_FOUND, paragraph_pid: pid }
      });
    }
    this.assertRange(paragraph.text, rangeStart, rangeEnd);
    return { text: paragraph.text, rangeStart, rangeEnd };
  }

  /** 段内偏移：要么都为空（整段），要么都给出且 end ≥ start 且不越界 */
  private assertRange(text: string, start: number | null, end: number | null): void {
    if (start === null && end === null) return;
    if (start === null || end === null || end < start || end > text.length) {
      throw new UnprocessableEntityException({
        code: CITATION_RANGE_INVALID,
        message: '引用范围非法',
        details: {
          code: CITATION_RANGE_INVALID,
          range_start: start,
          range_end: end,
          paragraph_length: text.length
        }
      });
    }
  }

  /** 同作品其他章是否包含该 pid（用于区分跨章重挂 409 与段落失效 422） */
  private async findParagraphInWork(
    manager: EntityManager,
    workId: string,
    currentChapterId: string,
    pid: string
  ): Promise<string | null> {
    const rows = (await manager.query(
      `SELECT c.id FROM chapters c
        WHERE c.work_id = $1 AND c.id <> $2
          AND jsonb_path_exists(c.document, '$.** ? (@.attrs.pid == $pid)', jsonb_build_object('pid', $3::text))
        LIMIT 1`,
      [workId, currentChapterId, pid]
    )) as Array<{ id: string }>;
    return rows[0]?.id ?? null;
  }

  private async loadCitationRow(manager: EntityManager, citationId: string): Promise<CitationRow> {
    const rows = (await manager.query(
      `SELECT c.*, e.title AS entry_title, e.entry_type AS entry_type, e.deleted_at
         FROM knowledge_text_citations c
         LEFT JOIN knowledge_entries e ON e.id = c.entry_id
        WHERE c.id = $1
        LIMIT 1`,
      [citationId]
    )) as CitationRow[];
    const row = rows[0];
    if (!row) {
      throw new NotFoundException({ code: CITATION_NOT_FOUND, message: '引用不存在' });
    }
    return row;
  }
}
