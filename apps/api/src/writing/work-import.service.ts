import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { canonicalizeContent, markdownToDocument } from '@storyforge/editor-schema';
import {
  KNOWLEDGE_CITATION_EXCERPT_MAX,
  type ProseMirrorNode,
  type WorkImportPreview,
  type WorkImportRequest,
  type WorkImportResponse
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { DraftOriginService } from '../revision/draft-origin.service';
import { normalizeTitleKey } from '../knowledge/knowledge.service';
import { KnowledgeRefsService } from '../knowledge/refs.service';
import { countDocumentCharacters } from './work.service';
import { toChapterSummary } from './structure.service';
import { extractPlainText, listParagraphs, normalizePlainText } from './chapter-text';
import {
  bindCitationSentinels,
  restoreUnresolvedMarkers,
  scanCitationMarkers,
  type CitationMarker
} from './knowledge-citation-blocks';

interface ParsedCitation {
  entry_id: string;
  entry_title: string;
  entry_type: string;
  paragraph_pid: string;
  excerpt: string;
  /** 命中的条目实体（自动收录进作品库时需要完整快照来源） */
  entry: KnowledgeEntryEntity;
}

interface ParsedChapter {
  title: string;
  document: ProseMirrorNode;
  characters: number;
  citations: ParsedCitation[];
  unresolvedTitles: string[];
}

interface ParsedVolume {
  title: string;
  chapters: ParsedChapter[];
}

// W19 T08 工作台 Markdown / 大纲拖入导入（工作台强化设计 §七）。
// 单事务：整批成功或整体回滚，不产生「半章」；dry_run 只算预览不落库。
// 新卷排在现有卷之后，章内顺序按请求顺序；不写锚点、不改既有章节。
// A-5 补齐：正文里的 `[[kb:条目标题]]` 引用块在导入时解析为 knowledge_text_citations，
// 命中后标记从正文移除，未命中保留原文并在响应里回报（不静默丢信息）。
// 收录口径（维护人 2026-12-20）：命中条目按 M-Ed-6 §5.1 同步自动收录进作品库
// （复用 KnowledgeRefsService.ensureRefForEntry，origin='citation'，不复制快照逻辑）。
@Injectable()
export class WorkImportService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    // 正文引用自动收录：与 M-Ed-6 创建引用同一入口（writing 模块内提供实例，避免拉起知识库整模块的队列与 worker）
    @Inject(KnowledgeRefsService) private readonly refs: KnowledgeRefsService,
    // W25b §2.12：导入章节写 import 来源（开关关闭时 no-op；单测可省略）
    @Optional() @Inject(DraftOriginService) private readonly draftOrigins?: DraftOriginService
  ) {}

  async import(authorId: string, workId: string, input: WorkImportRequest): Promise<WorkImportResponse> {
    return this.dataSource.transaction(async (manager) => {
      const work = await manager.getRepository(WorkEntity).findOne({
        where: { id: workId, author_id: authorId },
        lock: { mode: 'pessimistic_write' as const }
      });
      if (!work) throw new NotFoundException('Work not found');

      const parsed = await this.parseVolumes(manager, authorId, workId, input);
      const citationCount = parsed.reduce(
        (total, volume) => total + volume.chapters.reduce((sum, chapter) => sum + chapter.citations.length, 0),
        0
      );
      const unresolvedCitations = [
        ...new Set(
          parsed.flatMap((volume) =>
            volume.chapters.flatMap((chapter) => chapter.unresolvedTitles)
          )
        )
      ];
      const preview = buildPreview(parsed, citationCount);
      if (input.dry_run) {
        return {
          dry_run: true,
          preview,
          created_volume_ids: [],
          created_chapter_ids: [],
          created_chapters: [],
          citation_count: 0,
          unresolved_citations: unresolvedCitations
        };
      }

      const createdVolumeIds: string[] = [];
      const createdChapterIds: string[] = [];
      const createdChapters: WorkImportResponse['created_chapters'] = [];
      const importBatchId = randomUUID();
      /** 实际落库的引用行数（按「条目 + 章节 + 段落」去重） */
      let writtenCitations = 0;
      let volumePosition = await nextVolumePosition(manager, workId);
      for (const volume of parsed) {
        const volumeEntity = await manager.getRepository(VolumeEntity).save(
          manager.getRepository(VolumeEntity).create({
            id: randomUUID(),
            work_id: workId,
            title: volume.title,
            position: volumePosition++
          })
        );
        createdVolumeIds.push(volumeEntity.id);
        for (const [index, chapter] of volume.chapters.entries()) {
          const saved = await manager.getRepository(ChapterEntity).save(
            manager.getRepository(ChapterEntity).create({
              id: randomUUID(),
              work_id: workId,
              volume_id: volumeEntity.id,
              title: chapter.title,
              position: index,
              document: chapter.document,
              version: 0,
              content_hash: createHash('sha256').update(canonicalizeContent(chapter.document)).digest('hex'),
              stage: 'draft',
              word_target: 0,
              last_edited_at: new Date(),
              stage_updated_at: new Date(),
              search_text: normalizePlainText(extractPlainText(chapter.document))
            })
          );
          createdChapterIds.push(saved.id);
          createdChapters.push(toChapterSummary(saved));
          // A-5：引用块与章节同一事务落库；冲突（同条目同段）按 M-Ed-6 口径幂等更新
          const writtenThisChapter = new Set<string>();
          for (const citation of chapter.citations) {
            const citationKey = `${citation.entry_id}:${citation.paragraph_pid}`;
            // 同段同条目重复标记只落一行（与 uq_ktc 唯一键一致）
            if (writtenThisChapter.has(citationKey)) continue;
            writtenThisChapter.add(citationKey);
            await insertCitation(manager, authorId, workId, saved.id, citation);
            // 收录口径与 M-Ed-6 §5.1 一致：reference 引用同步把条目收进作品库
            // （本作品库条目已在书架，service 内部直接返回；已收录不改 origin）
            await this.refs.ensureRefForEntry(manager, {
              actorId: authorId,
              workId,
              entry: citation.entry,
              origin: 'citation'
            });
            writtenCitations += 1;
          }
          try {
            // 保存点隔离：来源写入失败不影响导入事务
            await manager.transaction(async (originManager) =>
              this.draftOrigins?.recordChapterImport(originManager, {
                authorId,
                workId,
                chapterId: saved.id,
                fromVersion: 0,
                toVersion: 0,
                after: saved.document,
                importBatchId,
                summary: '导入'
              })
            );
          } catch {
            // 来源写入失败不影响导入事务结果；页面显示未知
          }
        }
      }

      return {
        dry_run: false,
        preview,
        created_volume_ids: createdVolumeIds,
        created_chapter_ids: createdChapterIds,
        created_chapters: createdChapters,
        citation_count: writtenCitations,
        unresolved_citations: unresolvedCitations
      };
    });
  }

  /**
   * 解析卷/章并解析知识引用块：
   * 标记先换成哨兵再转文档，转换后按哨兵找回段落 pid；未命中的标记原文还原。
   */
  private async parseVolumes(
    manager: EntityManager,
    authorId: string,
    workId: string,
    input: WorkImportRequest
  ): Promise<ParsedVolume[]> {
    const cache = new Map<string, KnowledgeEntryEntity | null>();
    const volumes: ParsedVolume[] = [];
    for (const volume of input.volumes) {
      const chapters: ParsedChapter[] = [];
      for (const chapter of volume.chapters) {
        chapters.push(await this.parseChapter(manager, authorId, workId, chapter, cache));
      }
      volumes.push({ title: volume.title, chapters });
    }
    return volumes;
  }

  private async parseChapter(
    manager: EntityManager,
    authorId: string,
    workId: string,
    chapter: WorkImportRequest['volumes'][number]['chapters'][number],
    cache: Map<string, KnowledgeEntryEntity | null>
  ): Promise<ParsedChapter> {
    const scanned = scanCitationMarkers(chapter.markdown);
    const resolved: Array<{ marker: CitationMarker; entry: KnowledgeEntryEntity }> = [];
    const unresolvedIndexes = new Set<number>();
    const unresolvedTitles: string[] = [];
    for (const marker of scanned.markers) {
      const entry = await resolveEntryByTitle(manager, authorId, workId, marker.title, cache);
      if (entry) {
        resolved.push({ marker, entry });
      } else {
        unresolvedIndexes.add(marker.index);
        unresolvedTitles.push(marker.title);
      }
    }

    const markdown = restoreUnresolvedMarkers(scanned.markdown, scanned.markers, unresolvedIndexes);
    const bound = bindCitationSentinels(markdownToDocument(markdown), scanned.markers);
    const document = bound.document as unknown as ProseMirrorNode;
    const textByPid = new Map(listParagraphs(document).map((paragraph) => [paragraph.pid, paragraph.text]));

    const citations: ParsedCitation[] = [];
    for (const { marker, entry } of resolved) {
      const pid = bound.pids.get(marker.index);
      // 标记不在段落/标题内（如落在代码块）时不建引用，正文已还原原文
      if (!pid) continue;
      citations.push({
        entry_id: entry.id,
        entry_title: entry.title,
        entry_type: entry.entry_type,
        paragraph_pid: pid,
        excerpt: (textByPid.get(pid) ?? '').slice(0, KNOWLEDGE_CITATION_EXCERPT_MAX),
        entry
      });
    }

    return {
      title: chapter.title,
      document,
      characters: countDocumentCharacters(document),
      citations,
      unresolvedTitles
    };
  }
}

/**
 * 按标题解析可见知识条目（作者全局库 + 本作品库）：
 * 0 条（不存在/不可见）或 ≥2 条（同名歧义）都返回 null，由调用方保留原文标记。
 */
async function resolveEntryByTitle(
  manager: EntityManager,
  authorId: string,
  workId: string,
  title: string,
  cache: Map<string, KnowledgeEntryEntity | null>
): Promise<KnowledgeEntryEntity | null> {
  const key = normalizeTitleKey(title);
  if (!key) return null;
  if (cache.has(key)) return cache.get(key) ?? null;
  const rows: Array<{ id: string }> = await manager.query(
    `SELECT id
       FROM knowledge_entries
      WHERE deleted_at IS NULL
        AND title_key = $1
        AND owner_id = $2
        AND (
          (library_scope = 'global' AND (visibility <> 'work' OR home_work_id = $3))
          OR (library_scope = 'work' AND work_id = $3)
        )
      ORDER BY (library_scope = 'work') DESC, updated_at DESC`,
    [key, authorId, workId]
  );
  // 命中后取实体：自动收录需要完整快照来源（标题 / 类型 / 标签 / 结构化摘要）
  const entry = rows.length === 1
    ? await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: rows[0]!.id })
    : null;
  cache.set(key, entry);
  return entry;
}

/** 落一条正文引用（与会话内创建同表同列；冲突时按 M-Ed-6 幂等口径更新） */
async function insertCitation(
  manager: EntityManager,
  authorId: string,
  workId: string,
  chapterId: string,
  citation: ParsedCitation
): Promise<void> {
  await manager.query(
    `INSERT INTO knowledge_text_citations
       (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id,
        paragraph_pid, range_start, range_end, excerpt, citation_type, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, 'reference', $9)
     ON CONFLICT (entry_id, chapter_id, paragraph_pid)
     DO UPDATE SET excerpt = EXCLUDED.excerpt, citation_type = EXCLUDED.citation_type,
                   detached_at = NULL, updated_at = now()`,
    [
      randomUUID(),
      workId,
      citation.entry_id,
      citation.entry_title,
      citation.entry_type,
      chapterId,
      citation.paragraph_pid,
      citation.excerpt,
      authorId
    ]
  );
}

function buildPreview(parsed: ParsedVolume[], citationCount: number): WorkImportPreview {
  let chapterCount = 0;
  let characters = 0;
  const volumes = parsed.map((volume) => ({
    title: volume.title,
    chapters: volume.chapters.map((chapter) => {
      chapterCount += 1;
      characters += chapter.characters;
      return { title: chapter.title, characters: chapter.characters };
    })
  }));
  return {
    volume_count: parsed.length,
    chapter_count: chapterCount,
    characters,
    volumes,
    citation_count: citationCount
  };
}

async function nextVolumePosition(manager: EntityManager, workId: string): Promise<number> {
  const volumes = await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } });
  return volumes.reduce((maximum, item) => Math.max(maximum, item.position + 1), 0);
}
