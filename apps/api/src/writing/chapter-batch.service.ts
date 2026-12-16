import type {
  ChapterNavBatchRequest,
  ChapterNavBatchResponse,
  ProseMirrorNode
} from '@storyforge/contracts';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalizeContent, parseDocument } from '@storyforge/editor-schema';
import { DataSource, EntityManager, In } from 'typeorm';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { AuditService } from '../revision/audit.service';
import { assertOwnedWork } from './structure.service';

/** 开关关闭时端点返回 404 的错误码（技术方案 §1.3 关闭行为） */
export const CHAPTER_NAV_BATCH_DISABLED = 'CHAPTER_NAV_BATCH_DISABLED';
/** 合并章节至少需要 2 章（02 §四：批量只处理 ≥2 章或结构操作） */
export const CHAPTER_BATCH_MERGE_MIN_IDS = 2;
/** 拆卷默认卷名前缀（02 §五：默认「新卷 N」，可改） */
const SPLIT_VOLUME_TITLE_PREFIX = '新卷';

/** 批量重命名标题：按选中顺序连续编号「第 N 章」（02 §五） */
export function sequentialChapterTitles(count: number, start = 1): string[] {
  return Array.from({ length: count }, (_, index) => `第 ${start + index} 章`);
}

/**
 * 合并章节正文：按传入顺序拼接块级内容，段级 pid 原样保留（锚点据此迁移）。
 * 拼接后整体过 parseDocument 校验，避免手写 JSON 直接落库。
 */
export function mergeChapterDocuments(documents: unknown[]): ProseMirrorNode {
  const blocks: ProseMirrorNode[] = [];
  for (const document of documents) {
    const parsed = parseDocument(document).toJSON() as ProseMirrorNode;
    blocks.push(...(parsed.content ?? []));
  }
  return parseDocument({ type: 'doc', content: blocks }).toJSON() as ProseMirrorNode;
}

/** 收集文档中全部段落 pid，用于判断被合并章的锚点能否迁移 */
export function collectParagraphPids(document: unknown): string[] {
  const pids = new Set<string>();
  const walk = (node: ProseMirrorNode): void => {
    const pid = node.attrs?.pid;
    if (typeof pid === 'string') pids.add(pid);
    for (const child of node.content ?? []) walk(child);
  };
  walk(document as ProseMirrorNode);
  return [...pids];
}

/**
 * 取 UPDATE ... RETURNING 的影响行。
 * TypeORM 0.3 的 Postgres 驱动对带 RETURNING 的 UPDATE 返回 [rows, rowCount] 元组，
 * 直接取 .length 会得到 2（不是行数）；这里统一剥出首元素的行数组，普通查询仍按行数组处理。
 */
export async function queryReturningRows<T>(manager: EntityManager, sql: string, parameters: unknown[]): Promise<T[]> {
  const result: unknown = await manager.query(sql, parameters);
  const rows = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : result;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

@Injectable()
export class ChapterBatchService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /**
   * 批量结构操作（PATCH /works/:workId/chapters/batch）。
   * 单请求事务、全成或全败：锁作品 → 校验全部 id 同作品 → 事务内执行 → 审计；
   * 任一步失败整体回滚，并以 4xx 带 details.failed 返回原因（可重试）。
   */
  async execute(authorId: string, workId: string, input: ChapterNavBatchRequest): Promise<ChapterNavBatchResponse> {
    try {
      return await this.dataSource.transaction((manager) => this.run(manager, authorId, workId, input));
    } catch (error) {
      // 失败审计在事务外单独写：回滚不会连带删掉失败原因（01 §五：记动作、对象 id 与失败原因）
      await this.audit
        .record(authorId, `chapter_batch_${input.action}_failed`, 'work', workId, {
          action: input.action,
          ids: input.ids,
          reason: error instanceof Error ? error.message : String(error)
        }, workId)
        .catch(() => undefined);
      throw error;
    }
  }

  private async run(
    manager: EntityManager,
    authorId: string,
    workId: string,
    input: ChapterNavBatchRequest
  ): Promise<ChapterNavBatchResponse> {
    await assertOwnedWork(manager, workId, authorId, true);
    const chapters = await this.loadOwnedChapters(manager, workId, input.ids);
    const volumes = await manager.getRepository(VolumeEntity).find({
      where: { work_id: workId },
      order: { position: 'ASC' }
    });

    let response: ChapterNavBatchResponse;
    switch (input.action) {
      case 'move_to_volume':
        response = await this.moveToVolume(manager, workId, chapters, volumes, input.payload.volume_id);
        break;
      case 'rename_sequential':
        response = await this.renameSequential(manager, workId, chapters, input.payload?.start ?? 1);
        break;
      case 'split_volume':
        response = await this.splitVolume(manager, workId, chapters, volumes, input.payload?.title);
        break;
      case 'merge_chapters':
        response = await this.mergeChapters(manager, workId, chapters, volumes);
        break;
    }

    await this.audit.record(authorId, `chapter_batch_${input.action}`, 'work', workId, {
      action: input.action,
      ids: input.ids,
      updated: response.updated,
      result: response.result
    }, workId, manager);
    return response;
  }

  /** 校验全部 id 属于当前作品；任一跨作品/不存在整体 404（不部分执行） */
  private async loadOwnedChapters(manager: EntityManager, workId: string, ids: string[]): Promise<ChapterEntity[]> {
    const chapters = await manager.getRepository(ChapterEntity).find({ where: { id: In(ids), work_id: workId } });
    const found = new Set(chapters.map((chapter) => chapter.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new NotFoundException({
        code: 'CHAPTER_BATCH_FOREIGN_IDS',
        message: '批量操作包含不属于当前作品或不存在的章节',
        failed: missing.map((id) => ({ id, reason: '章节不属于当前作品或不存在' }))
      });
    }
    // 选中顺序：重命名按选中顺序编号，移动/拆卷/合并的顺序另按文档顺序处理
    const byId = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    return ids.map((id) => byId.get(id) as ChapterEntity);
  }

  /** 文档顺序：卷序 → 章序（合并正文拼接与拆卷落位按此顺序） */
  private sortByDocumentOrder(chapters: ChapterEntity[], volumes: VolumeEntity[]): ChapterEntity[] {
    const volumePosition = new Map(volumes.map((volume) => [volume.id, volume.position]));
    return [...chapters].sort((left, right) => {
      const volumeDelta = (volumePosition.get(left.volume_id) ?? 0) - (volumePosition.get(right.volume_id) ?? 0);
      return volumeDelta !== 0 ? volumeDelta : left.position - right.position;
    });
  }

  private async moveToVolume(
    manager: EntityManager,
    workId: string,
    selected: ChapterEntity[],
    volumes: VolumeEntity[],
    targetVolumeId: string
  ): Promise<ChapterNavBatchResponse> {
    const volume = await manager.getRepository(VolumeEntity).findOneBy({ id: targetVolumeId, work_id: workId });
    if (!volume) {
      throw new NotFoundException({
        code: 'CHAPTER_BATCH_TARGET_VOLUME_NOT_FOUND',
        message: '目标卷不属于当前作品',
        failed: [{ id: null, reason: `目标卷 ${targetVolumeId} 不属于当前作品` }]
      });
    }
    const chapters = this.sortByDocumentOrder(selected, volumes);
    const repository = manager.getRepository(ChapterEntity);
    const movingIds = new Set(chapters.map((chapter) => chapter.id));
    const targetChapters = await repository.find({ where: { work_id: workId, volume_id: targetVolumeId } });
    const occupied = targetChapters.filter((chapter) => !movingIds.has(chapter.id));
    const base = occupied.reduce((maximum, chapter) => Math.max(maximum, chapter.position + 1), 0);
    // 先偏移到临时区再落位：即使库上存在 (volume_id, position) 唯一约束也不会中途冲突
    const tempBase = targetChapters.reduce((maximum, chapter) => Math.max(maximum, chapter.position + 1), 0)
      + chapters.length
      + 1;
    for (const [index, chapter] of chapters.entries()) {
      await repository.update({ id: chapter.id, work_id: workId }, { position: tempBase + index });
    }
    for (const [index, chapter] of chapters.entries()) {
      await repository.update(
        { id: chapter.id, work_id: workId },
        { volume_id: targetVolumeId, position: base + index }
      );
    }
    return { updated: chapters.map((chapter) => chapter.id), failed: [], result: { volume_id: targetVolumeId } };
  }

  private async renameSequential(
    manager: EntityManager,
    workId: string,
    chapters: ChapterEntity[],
    start: number
  ): Promise<ChapterNavBatchResponse> {
    const titles = sequentialChapterTitles(chapters.length, start);
    const repository = manager.getRepository(ChapterEntity);
    for (const [index, chapter] of chapters.entries()) {
      await repository.update({ id: chapter.id, work_id: workId }, { title: titles[index]! });
    }
    return { updated: chapters.map((chapter) => chapter.id), failed: [], result: null };
  }

  private async splitVolume(
    manager: EntityManager,
    workId: string,
    selected: ChapterEntity[],
    volumes: VolumeEntity[],
    title?: string
  ): Promise<ChapterNavBatchResponse> {
    const chapters = this.sortByDocumentOrder(selected, volumes);
    const volumeRepository = manager.getRepository(VolumeEntity);
    const position = volumes.reduce((maximum, volume) => Math.max(maximum, volume.position + 1), 0);
    const volume = await volumeRepository.save(volumeRepository.create({
      id: randomUUID(),
      work_id: workId,
      title: title ?? `${SPLIT_VOLUME_TITLE_PREFIX} ${volumes.length + 1}`,
      position
    }));
    const chapterRepository = manager.getRepository(ChapterEntity);
    for (const [index, chapter] of chapters.entries()) {
      await chapterRepository.update(
        { id: chapter.id, work_id: workId },
        { volume_id: volume.id, position: index }
      );
    }
    return { updated: chapters.map((chapter) => chapter.id), failed: [], result: { volume_id: volume.id } };
  }

  /**
   * 合并章节：按 position 顺序拼接正文，保留首章（版本 +1），其余章删除。
   * 锚点先按 paragraph_pid 迁移到保留章，无法映射的标 invalid + pid_missing（不静默丢失）；
   * 待办与评论一并改挂保留章（评论标 anchor_status=orphaned，由作者重新关联）。
   */
  private async mergeChapters(
    manager: EntityManager,
    workId: string,
    selected: ChapterEntity[],
    volumes: VolumeEntity[]
  ): Promise<ChapterNavBatchResponse> {
    if (selected.length < CHAPTER_BATCH_MERGE_MIN_IDS) {
      throw new UnprocessableEntityException({
        code: 'CHAPTER_BATCH_MERGE_TOO_FEW',
        message: '合并章节至少需要 2 章',
        failed: [{ id: null, reason: '合并章节至少需要 2 章' }]
      });
    }
    const chapters = this.sortByDocumentOrder(selected, volumes);
    const survivor = chapters[0];
    if (!survivor) throw new BadRequestException('No chapter selected');

    const mergedDocument = mergeChapterDocuments(chapters.map((chapter) => chapter.document));
    const contentHash = createHash('sha256').update(canonicalizeContent(mergedDocument)).digest('hex');
    const absorbedIds = chapters.slice(1).map((chapter) => chapter.id);
    const pids = collectParagraphPids(mergedDocument);

    // 先迁移锚点与归属，再删章：否则 ON DELETE CASCADE 会连锚点/评论一并删除
    const invalidated = await this.relocateAnchors(manager, survivor.id, absorbedIds, pids);
    await this.relocateWorkItems(manager, survivor.id, absorbedIds);

    const repository = manager.getRepository(ChapterEntity);
    // 正文与版本走显式 SQL：jsonb 列在 TypeORM DeepPartial 下类型过窄，且需与 updated_at 同一语句刷新
    await manager.query(
      `UPDATE chapters
       SET document = $2::jsonb, version = $3, content_hash = $4, updated_at = now()
       WHERE id = $1 AND work_id = $5`,
      [survivor.id, JSON.stringify(mergedDocument), survivor.version + 1, contentHash, workId]
    );
    await repository.delete({ id: In(absorbedIds), work_id: workId });

    return {
      updated: [survivor.id],
      failed: [],
      result: { chapter_id: survivor.id, invalidated_anchors: invalidated }
    };
  }

  /**
   * 剧情节点锚点与角色归档锚点：可映射的迁到保留章，不可映射的标失效并保留记录。
   * 返回标失效的锚点数量（供前端提示）。
   */
  private async relocateAnchors(
    manager: EntityManager,
    survivorId: string,
    absorbedIds: string[],
    pids: string[]
  ): Promise<number> {
    await manager.query(
      `UPDATE plot_node_text_anchors SET chapter_id = $1, updated_at = now()
       WHERE chapter_id = ANY($2::uuid[]) AND paragraph_pid = ANY($3::varchar[])`,
      [survivorId, absorbedIds, pids]
    );
    const invalidPlot = await queryReturningRows<{ id: string }>(
      manager,
      `UPDATE plot_node_text_anchors
       SET chapter_id = $1, status = 'invalid', invalid_reason = 'pid_missing', updated_at = now()
       WHERE chapter_id = ANY($2::uuid[]) AND NOT (paragraph_pid = ANY($3::varchar[]))
       RETURNING id`,
      [survivorId, absorbedIds, pids]
    );
    await manager.query(
      `UPDATE character_text_anchors SET chapter_id = $1, updated_at = now()
       WHERE chapter_id = ANY($2::uuid[]) AND paragraph_pid = ANY($3::varchar[])`,
      [survivorId, absorbedIds, pids]
    );
    const invalidCharacter = await queryReturningRows<{ id: string }>(
      manager,
      `UPDATE character_text_anchors
       SET chapter_id = $1, status = 'invalid', invalid_reason = 'pid_missing', updated_at = now()
       WHERE chapter_id = ANY($2::uuid[]) AND NOT (paragraph_pid = ANY($3::varchar[]))
       RETURNING id`,
      [survivorId, absorbedIds, pids]
    );
    return invalidPlot.length + invalidCharacter.length;
  }

  /** 待办改挂保留章；评论改挂并标 orphaned（偏移随正文合并失效，由作者重新关联） */
  private async relocateWorkItems(manager: EntityManager, survivorId: string, absorbedIds: string[]): Promise<void> {
    await manager.query(
      'UPDATE todos SET chapter_id = $1, updated_at = now() WHERE chapter_id = ANY($2::uuid[])',
      [survivorId, absorbedIds]
    );
    await manager.query(
      `UPDATE comment_threads SET chapter_id = $1, anchor_status = 'orphaned', updated_at = now()
       WHERE chapter_id = ANY($2::uuid[])`,
      [survivorId, absorbedIds]
    );
  }
}
