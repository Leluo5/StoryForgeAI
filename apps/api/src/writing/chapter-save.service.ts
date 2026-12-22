import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { applyOperations, canonicalizeContent, ensurePids, validateDocumentPids } from '@storyforge/editor-schema';
import type { SaveChangeRequest, SaveChangeResponse } from '@storyforge/contracts';
import { ConflictException, Inject, Injectable, NotFoundException, Optional, UnprocessableEntityException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { ChapterChangeEntity } from '../database/chapter-change.entity';
import { AuditService } from '../revision/audit.service';
import { DraftOriginService } from '../revision/draft-origin.service';
import { PlotAnchorLifecycleService } from '../plot/plot-anchor-lifecycle.service';
import { CommentAnchorLifecycleService } from '../revision/comment-anchor.service';
import { extractPlainText, normalizePlainText } from './chapter-text';

@Injectable()
export class ChapterSaveService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    // W25b §2.12：手工保存写段落来源（开关关闭时 no-op；单测可省略）
    @Optional() @Inject(DraftOriginService) private readonly draftOrigins?: DraftOriginService,
    // W25b §2.11：保存成功后防抖 2 秒校验本章锚点（失败不影响保存）
    @Optional() @Inject(PlotAnchorLifecycleService) private readonly anchors?: PlotAnchorLifecycleService,
    // P1-12：正文变化后防抖 2 秒自动处理本章评论锚点（失败不影响保存）
    @Optional() @Inject(CommentAnchorLifecycleService) private readonly commentAnchors?: CommentAnchorLifecycleService,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService
  ) {}

  save(authorId: string, workId: string, chapterId: string, input: SaveChangeRequest): Promise<SaveChangeResponse> {
    return this.dataSource.transaction(async (manager) => {
      const chapter = await manager.getRepository(ChapterEntity).createQueryBuilder('chapter')
        .innerJoin(WorkEntity, 'work', 'work.id = chapter.work_id')
        .where('chapter.id = :chapterId', { chapterId })
        .andWhere('chapter.work_id = :workId', { workId })
        .andWhere('work.author_id = :authorId', { authorId })
        .setLock('pessimistic_write')
        .getOne();
      if (!chapter) throw new NotFoundException('Chapter not found');

      const changes = manager.getRepository(ChapterChangeEntity);
      const existing = await changes.findOneBy({ change_id: input.change_id });
      if (existing) {
        const same = existing.chapter_id === chapterId
          && existing.author_id === authorId
          && existing.client_id === input.client_id
          && existing.sequence === input.sequence
          && existing.base_version === input.base_version
          && isDeepStrictEqual(existing.operations, input.operations);
        if (!same) throw new ConflictException({ message: 'Idempotency key reused with different content' });
        return {
          change_id: existing.change_id,
          server_version: existing.server_version,
          content_hash: existing.content_hash
        };
      }
      if (chapter.version !== input.base_version) {
        throw new ConflictException({
          message: 'Chapter version conflict',
          details: {
            subcode: 'VERSION_CONFLICT',
            server_version: chapter.version,
            server_document: chapter.document,
            server_content_hash: chapter.content_hash
          }
        });
      }

      let document;
      try {
        document = ensurePids(applyOperations(chapter.document, input.operations));
      } catch (error) {
        throw new UnprocessableEntityException({
          message: 'Invalid document change',
          details: { reason: error instanceof Error ? error.message : 'Invalid step' }
        });
      }
      const pids = validateDocumentPids(document);
      if (pids.duplicates.length > 0) {
        throw new UnprocessableEntityException({
          message: 'Duplicate paragraph pid',
          details: { duplicated_pids: pids.duplicates.map((item) => item.pid) }
        });
      }
      // 内容哈希忽略 pid：仅补齐 pid 的保存不得递增版本或触发快照
      const canonicalContent = canonicalizeContent(document.toJSON());
      const contentHash = createHash('sha256').update(canonicalContent).digest('hex');
      // 以内容规范化字符串比对，兼容历史哈希口径（历史行含 attrs.pid=null）
      if (canonicalContent === canonicalizeContent(chapter.document)) {
        // 版本 0 无可用 server_version（DB CHECK server_version > 0），仅在已有版本时记录变更
        if (chapter.version > 0) {
          const unchanged = changes.create();
          unchanged.id = randomUUID();
          unchanged.chapter_id = chapterId;
          unchanged.author_id = authorId;
          unchanged.change_id = input.change_id;
          unchanged.client_id = input.client_id;
          unchanged.sequence = input.sequence;
          unchanged.base_version = input.base_version;
          unchanged.server_version = chapter.version;
          unchanged.operations = input.operations;
          unchanged.content_hash = chapter.content_hash;
          await changes.save(unchanged);
        }
        return { change_id: input.change_id, server_version: chapter.version, content_hash: chapter.content_hash };
      }
      const serverVersion = chapter.version + 1;
      const updated = await manager.update(ChapterEntity, { id: chapter.id, version: chapter.version }, {
        document: document.toJSON(),
        version: serverVersion,
        content_hash: contentHash,
        // W21：保存正文时同步搜索纯文本与最后编辑时间（导航按此排序/展示）
        search_text: normalizePlainText(extractPlainText(document.toJSON())),
        last_edited_at: new Date()
      });
      if (updated.affected !== 1) throw new ConflictException({ message: 'Chapter version conflict' });
      const change = changes.create();
      change.id = randomUUID();
      change.chapter_id = chapterId;
      change.author_id = authorId;
      change.change_id = input.change_id;
      change.client_id = input.client_id;
      change.sequence = input.sequence;
      change.base_version = input.base_version;
      change.server_version = serverVersion;
      change.operations = input.operations;
      change.content_hash = contentHash;
      await changes.save(change);
      // W25b §2.12：手工保存只给新增/文本变化的段落写 manual 来源；保存点隔离，失败不回滚正文
      try {
        await manager.transaction(async (originManager) =>
          this.draftOrigins?.recordDocumentChange(originManager, {
            authorId,
            workId,
            chapterId,
            sourceType: 'manual',
            sourceId: null,
            fromVersion: chapter.version,
            toVersion: serverVersion,
            summary: '手工保存',
            before: chapter.document,
            after: document.toJSON()
          })
        );
      } catch {
        await this.audit?.record(authorId, 'origin_write_failed', 'chapter', chapterId, {}, workId);
      }
      // W25b §2.11：保存成功后防抖校验锚点；不阻塞保存
      this.anchors?.scheduleChapterValidation(workId, chapterId, authorId);
      // P1-12：评论锚点跟随正文变化（含全书替换的逐章保存）；异步后处理，不阻塞保存
      this.commentAnchors?.scheduleChapterReconcile(workId, chapterId, authorId);
      return { change_id: input.change_id, server_version: serverVersion, content_hash: contentHash };
    });
  }
}
