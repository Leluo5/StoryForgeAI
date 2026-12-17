import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { canonicalizeContent, markdownToDocument } from '@storyforge/editor-schema';
import type {
  WorkImportPreview,
  WorkImportRequest,
  WorkImportResponse
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { DraftOriginService } from '../revision/draft-origin.service';
import { countDocumentCharacters } from './work.service';
import { toChapterSummary } from './structure.service';
import { extractPlainText, normalizePlainText } from './chapter-text';

interface ParsedChapter {
  title: string;
  document: ReturnType<typeof markdownToDocument>;
  characters: number;
}

interface ParsedVolume {
  title: string;
  chapters: ParsedChapter[];
}

// W19 T08 工作台 Markdown / 大纲拖入导入（工作台强化设计 §七）。
// 单事务：整批成功或整体回滚，不产生「半章」；dry_run 只算预览不落库。
// 新卷排在现有卷之后，章内顺序按请求顺序；不写锚点、不改既有章节。
@Injectable()
export class WorkImportService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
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

      const parsed = parseVolumes(input);
      const preview = buildPreview(parsed);
      if (input.dry_run) {
        return {
          dry_run: true,
          preview,
          created_volume_ids: [],
          created_chapter_ids: [],
          created_chapters: []
        };
      }

      const createdVolumeIds: string[] = [];
      const createdChapterIds: string[] = [];
      const createdChapters: WorkImportResponse['created_chapters'] = [];
      const importBatchId = randomUUID();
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
          try {
            // 保存点隔离：来源写入失败不影响导入事务
            await manager.transaction(async (originManager) =>
              this.draftOrigins?.recordChapterImport(originManager, {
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
        created_chapters: createdChapters
      };
    });
  }
}

function parseVolumes(input: WorkImportRequest): ParsedVolume[] {
  return input.volumes.map((volume) => ({
    title: volume.title,
    chapters: volume.chapters.map((chapter) => {
      const document = markdownToDocument(chapter.markdown);
      return { title: chapter.title, document, characters: countDocumentCharacters(document) };
    })
  }));
}

function buildPreview(parsed: ParsedVolume[]): WorkImportPreview {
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
  return { volume_count: parsed.length, chapter_count: chapterCount, characters, volumes };
}

async function nextVolumePosition(manager: EntityManager, workId: string): Promise<number> {
  const volumes = await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } });
  return volumes.reduce((maximum, item) => Math.max(maximum, item.position + 1), 0);
}
