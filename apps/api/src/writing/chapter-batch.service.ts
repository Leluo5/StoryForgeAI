import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { canonicalizeContent } from '@storyforge/editor-schema';
import type {
  ChapterBatchRequest,
  ChapterBatchResponse,
  Volume
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { toChapterSummary } from './structure.service';
import { mergeChapterDocuments, orderChapters, planRename, type OrderedChapter } from './chapter-batch';
import { extractPlainText, normalizePlainText } from './chapter-text';
import { reconcileChapterComments } from '../revision/comment-anchor.service';

interface LoadedChapter extends OrderedChapter {
  entity: ChapterEntity;
}

async function assertOwnedWork(manager: EntityManager, workId: string, authorId: string, lock = false): Promise<void> {
  const work = await manager.getRepository(WorkEntity).findOne({
    where: { id: workId, author_id: authorId },
    ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {})
  });
  if (!work) throw new NotFoundException('Work not found');
}

function assertUniqueIds(ids: string[]): void {
  if (new Set(ids).size !== ids.length) {
    throw new BadRequestException({ code: 'CHAPTER_BATCH_DUPLICATE_IDS', message: 'ids 不能重复' });
  }
}

// W21 T05 批量与结构操作（章节导航强化设计 §五）。
// 所有动作单请求、单事务、全成或全败；合并时迁移章节级引用，冲突的锚点标失效。
@Injectable()
export class ChapterBatchService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  execute(authorId: string, workId: string, input: ChapterBatchRequest): Promise<ChapterBatchResponse> {
    return this.dataSource.transaction(async (manager) => {
      assertUniqueIds(input.ids);
      await assertOwnedWork(manager, workId, authorId, true);
      const chapters = await this.loadChapters(manager, workId, input.ids);
      if (input.action === 'move_to_volume') return this.move(manager, workId, chapters, input);
      if (input.action === 'rename_sequential') return this.rename(manager, chapters, input);
      if (input.action === 'split_volume') return this.splitVolume(manager, workId, chapters, input);
      return this.merge(manager, authorId, workId, chapters, input);
    });
  }

  private async loadChapters(manager: EntityManager, workId: string, ids: string[]): Promise<LoadedChapter[]> {
    const entities = await manager.getRepository(ChapterEntity).find({ where: { work_id: workId } });
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    const volumes = await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } });
    const volumePosition = new Map(volumes.map((volume) => [volume.id, volume.position]));
    const loaded: LoadedChapter[] = [];
    for (const id of ids) {
      const entity = byId.get(id);
      if (!entity) throw new NotFoundException('Chapter not found');
      loaded.push({
        id: entity.id,
        title: entity.title,
        volume_id: entity.volume_id,
        position: entity.position,
        volume_position: volumePosition.get(entity.volume_id) ?? 0,
        entity
      });
    }
    return loaded;
  }

  private async move(
    manager: EntityManager,
    workId: string,
    chapters: LoadedChapter[],
    input: Extract<ChapterBatchRequest, { action: 'move_to_volume' }>
  ): Promise<ChapterBatchResponse> {
    const targetVolume = await manager.getRepository(VolumeEntity).findOneBy({
      id: input.payload.volume_id,
      work_id: workId
    });
    if (!targetVolume) throw new NotFoundException('Volume not found');
    if (input.payload.before_chapter_id && input.ids.includes(input.payload.before_chapter_id)) {
      throw new BadRequestException({ code: 'CHAPTER_BATCH_BAD_ANCHOR', message: '插入位置不能是被移动的章节' });
    }

    const movingIds = new Set(input.ids);
    const targetChapters = await manager.getRepository(ChapterEntity).find({
      where: { work_id: workId, volume_id: targetVolume.id },
      order: { position: 'ASC' }
    });
    const remaining = targetChapters.filter((chapter) => !movingIds.has(chapter.id));
    const beforeIndex = input.payload.before_chapter_id
      ? remaining.findIndex((chapter) => chapter.id === input.payload.before_chapter_id)
      : remaining.length;
    if (input.payload.before_chapter_id && beforeIndex < 0) {
      throw new NotFoundException('before_chapter_id not found in target volume');
    }

    if (!input.dry_run) {
      const orderedMoving = chapters.map((chapter) => chapter.entity);
      const next = [
        ...remaining.slice(0, beforeIndex),
        ...orderedMoving,
        ...remaining.slice(beforeIndex)
      ];
      for (const [position, chapter] of next.entries()) {
        if (chapter.volume_id !== targetVolume.id || chapter.position !== position) {
          await manager.update(ChapterEntity, { id: chapter.id }, { volume_id: targetVolume.id, position });
        }
      }
      await this.compactVolumes(manager, workId, new Set(chapters.map((chapter) => chapter.volume_id)));
    }

    return {
      action: 'move_to_volume',
      dry_run: input.dry_run,
      updated: input.dry_run ? [] : chapters.map((chapter) => toChapterSummary(chapter.entity)),
      failed: [], deleted_ids: [],
      preview: []
    };
  }

  private async rename(
    manager: EntityManager,
    chapters: LoadedChapter[],
    input: Extract<ChapterBatchRequest, { action: 'rename_sequential' }>
  ): Promise<ChapterBatchResponse> {
    const plan = planRename(chapters, input.payload.start);
    if (input.dry_run) {
      return { action: 'rename_sequential', dry_run: true, updated: [], failed: [], deleted_ids: [], preview: plan.preview };
    }
    for (const chapter of chapters) {
      const title = plan.titles.get(chapter.id);
      if (title && title !== chapter.entity.title) {
        chapter.entity.title = title;
        await manager.update(ChapterEntity, { id: chapter.id }, { title });
      }
    }
    return {
      action: 'rename_sequential',
      dry_run: false,
      updated: orderChapters(chapters).map((chapter) => toChapterSummary(chapter.entity)),
      failed: [], deleted_ids: [],
      preview: plan.preview
    };
  }

  private async splitVolume(
    manager: EntityManager,
    workId: string,
    chapters: LoadedChapter[],
    input: Extract<ChapterBatchRequest, { action: 'split_volume' }>
  ): Promise<ChapterBatchResponse> {
    const sourceVolumeId = chapters[0]?.volume_id;
    if (!sourceVolumeId || chapters.some((chapter) => chapter.volume_id !== sourceVolumeId)) {
      throw new BadRequestException({ code: 'CHAPTER_BATCH_MIXED_VOLUME', message: '拆卷章节必须同属一卷' });
    }
    const source = await manager.getRepository(VolumeEntity).findOneBy({ id: sourceVolumeId, work_id: workId });
    if (!source) throw new NotFoundException('Volume not found');

    if (input.dry_run) {
      return { action: 'split_volume', dry_run: true, updated: [], failed: [], deleted_ids: [], preview: [] };
    }

    const newVolume = manager.getRepository(VolumeEntity).create({
      id: randomUUID(),
      work_id: workId,
      title: input.payload.title,
      position: source.position + 1
    });
    await manager.query(
      `UPDATE volumes SET position = position + 1 WHERE work_id = $1 AND position >= $2 AND id <> $3`,
      [workId, newVolume.position, source.id]
    );
    await manager.save(newVolume);

    const ordered = orderChapters(chapters);
    for (const [position, chapter] of ordered.entries()) {
      await manager.update(ChapterEntity, { id: chapter.id }, { volume_id: newVolume.id, position });
      chapter.entity.volume_id = newVolume.id;
      chapter.entity.position = position;
    }
    await this.compactVolumes(manager, workId, new Set([source.id]));

    const volume: Volume = {
      id: newVolume.id,
      work_id: newVolume.work_id,
      title: newVolume.title,
      position: newVolume.position
    };
    return {
      action: 'split_volume',
      dry_run: false,
      updated: ordered.map((chapter) => toChapterSummary(chapter.entity)),
      failed: [], deleted_ids: [],
      preview: [],
      volume
    };
  }

  private async merge(
    manager: EntityManager,
    authorId: string,
    workId: string,
    chapters: LoadedChapter[],
    input: Extract<ChapterBatchRequest, { action: 'merge_chapters' }>
  ): Promise<ChapterBatchResponse> {
    const ordered = orderChapters(chapters);
    const targetId = input.payload.target_chapter_id;
    if (targetId && !chapters.some((chapter) => chapter.id === targetId)) {
      throw new BadRequestException({ code: 'CHAPTER_BATCH_BAD_TARGET', message: '合并目标必须是所选章节之一' });
    }
    const target = targetId ? ordered.find((chapter) => chapter.id === targetId)! : ordered[0]!;
    const sources = ordered.filter((chapter) => chapter.id !== target.id);
    const sequence = [target, ...sources];
    if (input.dry_run) {
      return { action: 'merge_chapters', dry_run: true, updated: [], failed: [], deleted_ids: [], preview: [] };
    }

    const merged = mergeChapterDocuments(sequence.map((chapter) => chapter.entity.document));
    const contentHash = createHash('sha256').update(canonicalizeContent(merged.document)).digest('hex');
    const targetDocument = merged.document;
    target.entity.document = targetDocument;
    target.entity.version += 1;
    target.entity.content_hash = contentHash;
    target.entity.search_text = normalizePlainText(extractPlainText(targetDocument));
    target.entity.last_edited_at = new Date();
    target.entity.word_target = sequence.reduce((total, chapter) => total + chapter.entity.word_target, 0);
    await manager.save(target.entity);

    const sourceIds = sources.map((chapter) => chapter.id);
    await this.invalidateDuplicateAnchors(manager, sourceIds, merged.duplicatePids);
    await this.migrateReferences(manager, target.id, sourceIds);
    // P1-12：来源章删除后评论迁到目标章，立即按合并后的正文重定位；
    // 原文仍在 → 保留/迁移偏移，找不到 → orphaned（内容、作者、原文引用均保留，不物理删除）
    await reconcileChapterComments(manager, target.entity, { workId, actorId: authorId });
    await manager.delete(ChapterEntity, sourceIds);

    return {
      action: 'merge_chapters',
      dry_run: false,
      updated: [toChapterSummary(target.entity)],
      failed: [], deleted_ids: sourceIds,
      preview: []
    };
  }

  /** 重复 pid 的锚点不静默指向目标章同 pid 段落，统一标失效 */
  private async invalidateDuplicateAnchors(
    manager: EntityManager,
    sourceIds: string[],
    duplicatePids: string[]
  ): Promise<void> {
    if (sourceIds.length === 0 || duplicatePids.length === 0) return;
    await manager.query(
      `UPDATE plot_node_text_anchors
          SET status = 'invalid', invalid_reason = 'merge_pid_collision'
        WHERE chapter_id = ANY($1::uuid[]) AND paragraph_pid = ANY($2::varchar[])`,
      [sourceIds, duplicatePids]
    );
    await manager.query(
      `UPDATE character_text_anchors
          SET status = 'invalid', invalid_reason = 'text_changed'
        WHERE chapter_id = ANY($1::uuid[]) AND paragraph_pid = ANY($2::varchar[])`,
      [sourceIds, duplicatePids]
    );
  }

  /** 合并来源章节的引用迁移（删除来源后由外键级联兜底，但先迁移避免丢数据） */
  private async migrateReferences(manager: EntityManager, targetId: string, sourceIds: string[]): Promise<void> {
    const params = [targetId, sourceIds];
    // 章节级强关联
    for (const table of [
      'revision_sets',
      'todos',
      'chapter_changes',
      'ai_tasks',
      'plot_node_text_anchors',
      'plot_fact_events',
      'character_memory_events',
      'character_growth_events',
      'duet_groups',
      'recommendation_events'
    ]) {
      await manager.query(`UPDATE ${table} SET chapter_id = $1 WHERE chapter_id = ANY($2::uuid[])`, params);
    }
    await this.migrateVersionSnapshots(manager, targetId, sourceIds);
    // 角色正文锚点有 (work_id, character_id, chapter_id, paragraph_pid) 唯一约束：
    // 先删与目标章冲突的来源锚点，再迁移
    await manager.query(
      `DELETE FROM character_text_anchors anchor
        USING character_text_anchors existing
        WHERE anchor.chapter_id = ANY($1::uuid[])
          AND existing.chapter_id = $2
          AND anchor.character_id = existing.character_id
          AND anchor.paragraph_pid = existing.paragraph_pid`,
      [sourceIds, targetId]
    );
    await manager.query(
      `UPDATE character_text_anchors SET chapter_id = $1 WHERE chapter_id = ANY($2::uuid[])`,
      params
    );
    // 评论锚点由 merge 末尾 reconcileChapterComments 按合并后正文重定位/标失联；
    // 这里只迁移章节归属，不再无条件标 orphaned（原文仍在时应保留评论锚点）
    await manager.query(
      `UPDATE comment_threads
          SET chapter_id = $1
        WHERE chapter_id = ANY($2::uuid[])`,
      params
    );
    await manager.query(
      `UPDATE character_ai_drafts SET input_chapter_id = $1 WHERE input_chapter_id = ANY($2::uuid[])`,
      params
    );
    await manager.query(
      `UPDATE reader_feedback_links SET start_chapter_id = $1 WHERE start_chapter_id = ANY($2::uuid[])`,
      params
    );
    await manager.query(
      `UPDATE reader_feedback_links SET end_chapter_id = $1 WHERE end_chapter_id = ANY($2::uuid[])`,
      params
    );
    // 合并后可能产生完全相同的反馈区间，按唯一索引口径去重（保留最早一条）
    await manager.query(
      `DELETE FROM reader_feedback_links duplicate
        USING reader_feedback_links kept
        WHERE duplicate.start_chapter_id = $1
          AND kept.start_chapter_id = $1
          AND duplicate.entry_id = kept.entry_id
          AND COALESCE(duplicate.end_chapter_id, '00000000-0000-0000-0000-000000000000'::uuid)
            = COALESCE(kept.end_chapter_id, '00000000-0000-0000-0000-000000000000'::uuid)
          AND duplicate.signal_kind = kept.signal_kind
          AND duplicate.ctid > kept.ctid`,
      [targetId]
    );
    await manager.query(
      `UPDATE character_relations SET valid_from_chapter_id = $1 WHERE valid_from_chapter_id = ANY($2::uuid[])`,
      params
    );
    await manager.query(
      `UPDATE character_relations SET valid_to_chapter_id = $1 WHERE valid_to_chapter_id = ANY($2::uuid[])`,
      params
    );
    await manager.query(
      `UPDATE chapter_hooks SET payoff_chapter_id = $1 WHERE payoff_chapter_id = ANY($2::uuid[])`,
      params
    );
    // 出场表有 (work_id, chapter_id, character_id) 唯一约束：先删冲突行再迁移
    await manager.query(
      `DELETE FROM chapter_character_appearances appearance
        USING chapter_character_appearances existing
        WHERE appearance.chapter_id = ANY($1::uuid[])
          AND existing.chapter_id = $2
          AND appearance.character_id = existing.character_id`,
      [sourceIds, targetId]
    );
    await manager.query(
      `UPDATE chapter_character_appearances SET chapter_id = $1 WHERE chapter_id = ANY($2::uuid[])`,
      params
    );
    await this.migrateHooks(manager, targetId, sourceIds);
  }

  /** 版本快照有 (chapter_id, version_no) 唯一约束：冲突时顺延到目标章最大版本之后 */
  private async migrateVersionSnapshots(
    manager: EntityManager,
    targetId: string,
    sourceIds: string[]
  ): Promise<void> {
    if (sourceIds.length === 0) return;
    const targetRows = (await manager.query(
      'SELECT version_no FROM version_snapshots WHERE chapter_id = $1',
      [targetId]
    )) as Array<{ version_no: number }>;
    const used = new Set(targetRows.map((row) => Number(row.version_no)));
    let max = used.size > 0 ? Math.max(...used) : 0;
    const sourceRows = (await manager.query(
      `SELECT id, version_no FROM version_snapshots
        WHERE chapter_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [sourceIds]
    )) as Array<{ id: string; version_no: number }>;
    for (const row of sourceRows) {
      let versionNo = Number(row.version_no);
      if (used.has(versionNo)) versionNo = ++max;
      used.add(versionNo);
      await manager.query(
        'UPDATE version_snapshots SET chapter_id = $1, version_no = $2 WHERE id = $3',
        [targetId, versionNo, row.id]
      );
    }
  }

  /** chapter_hooks 有 (chapter_id, slot) 唯一约束：来源钩子改挂目标章时重排到空闲槽位 */
  private async migrateHooks(manager: EntityManager, targetId: string, sourceIds: string[]): Promise<void> {
    if (sourceIds.length === 0) return;
    const used = (await manager.query(
      'SELECT slot FROM chapter_hooks WHERE chapter_id = $1',
      [targetId]
    )) as Array<{ slot: number }>;
    const usedSlots = new Set(used.map((row) => row.slot));
    const hooks = (await manager.query(
      `SELECT id FROM chapter_hooks WHERE chapter_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [sourceIds]
    )) as Array<{ id: string }>;
    for (const hook of hooks) {
      const slot = [1, 2, 3].find((candidate) => !usedSlots.has(candidate));
      if (slot === undefined) {
        // 目标章 3 个槽位已满：删除溢出钩子，避免违反上限约束（正文与其它引用不受影响）
        await manager.query('DELETE FROM chapter_hooks WHERE id = $1', [hook.id]);
        continue;
      }
      usedSlots.add(slot);
      await manager.query('UPDATE chapter_hooks SET chapter_id = $1, slot = $2 WHERE id = $3', [
        targetId,
        slot,
        hook.id
      ]);
    }
  }

  /** 卷内位置压缩为 0..n-1（移出/拆卷后避免空洞） */
  private async compactVolumes(manager: EntityManager, workId: string, volumeIds: Set<string>): Promise<void> {
    for (const volumeId of volumeIds) {
      const chapters = await manager.getRepository(ChapterEntity).find({
        where: { work_id: workId, volume_id: volumeId },
        order: { position: 'ASC' }
      });
      for (const [position, chapter] of chapters.entries()) {
        if (chapter.position !== position) {
          await manager.update(ChapterEntity, { id: chapter.id }, { position });
        }
      }
    }
  }
}
