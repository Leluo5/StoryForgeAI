// W18 T02 合并 / 撤销 / 失效引用清理（知识库强化设计-P1P2 §2.1~§2.3）
// 职责：
//   - accept：按建议合并 two entries —— 来源条目的标签 / 作品引用 / 跨条目关联迁移到目标，
//     来源软删；合并前写 knowledge_merge_snapshots（来源全量 + 迁移清单，30 天可撤销）。
//   - ignore：仅把建议置 ignored，不动任何条目。
//   - undo：按目标条目取最近一条未撤销快照，恢复来源条目并把迁移过的标签 / 引用 / 关联搬回；
//     超过 30 天窗口返回 409。
//   - cleanupRefs：清理失效作品引用（来源软删 / 已彻底删除），只删引用关系不删条目；
//     dry_run 默认 true（只预览，不写库）。
// 边界（L2 服务层）：不做路由与前端；不自动合并，所有合并均由作者确认建议后触发。
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import {
  KNOWLEDGE_MERGE_UNDO_DAYS,
  KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX,
  type KnowledgeEntryType,
  type KnowledgeMergeAcceptResponse,
  type KnowledgeMergeIgnoreResponse,
  type KnowledgeMergeUndoResponse,
  type KnowledgeRefCleanupCandidate,
  type KnowledgeRefCleanupRequest,
  type KnowledgeRefCleanupResponse
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import { KnowledgeMergeSnapshotEntity } from '../database/knowledge-merge-snapshot.entity';
import { KnowledgeMergeSuggestionEntity } from '../database/knowledge-merge-suggestion.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';
import { computeSearchText } from './entries.service';
import { clearNovelCharacterLinks } from './novel-character-links';

// 合并前的来源条目快照（撤销时按此恢复原字段）
interface MergeSnapshotSource {
  owner_id: string;
  library_scope: string;
  work_id: string | null;
  entry_type: string;
  type_source: string;
  type_confidence: string | null;
  title: string;
  title_key: string;
  original_text: string;
  content_hash: string;
  structured: Record<string, unknown> | null;
  structure_status: string;
  structure_error: Record<string, unknown> | null;
  outline: Record<string, unknown> | null;
  outline_status: string | null;
  favorite: boolean;
  pinned: boolean;
  pinned_at: string | null;
  origin: string;
  source_entry_id: string | null;
  version: number;
}

// 迁移清单：撤销时只回退本次合并搬走的行，不回退作者合并后新增的标签/引用/关联
export interface MergeSnapshotData {
  source: MergeSnapshotSource;
  source_tag_ids: string[];
  preexisting_target_tag_ids: string[];
  source_ref_ids: string[];
  source_link_ids: string[];
}

// 标签名缓存（合并/撤销后重算 search_text 用）
async function loadTagNames(manager: EntityManager, entryId: string): Promise<string[]> {
  const rows = await manager.query<Array<{ name: string }>>(
    `SELECT t.name FROM knowledge_entry_tags et
       JOIN knowledge_tags t ON t.id = et.tag_id
      WHERE et.entry_id = $1
      ORDER BY t.name ASC`,
    [entryId]
  );
  return rows.map((row) => row.name);
}

@Injectable()
export class KnowledgeMergeActionsService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  // ───────────────────────────── 接受建议（合并） ─────────────────────────────

  async accept(authorId: string, suggestionId: string): Promise<KnowledgeMergeAcceptResponse> {
    return this.dataSource.transaction(async (manager) => {
      const suggestionRepo = manager.getRepository(KnowledgeMergeSuggestionEntity);
      const suggestion = await suggestionRepo.findOneBy({ id: suggestionId });
      if (!suggestion || suggestion.author_id !== authorId) {
        throw new NotFoundException('Merge suggestion not found');
      }
      if (suggestion.status !== 'pending') {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_SUGGESTION_NOT_PENDING',
          message: '合并建议已处理，不能重复接受',
          details: { status: suggestion.status }
        });
      }
      if (suggestion.expires_at.getTime() <= Date.now()) {
        suggestion.status = 'expired';
        await suggestionRepo.save(suggestion);
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_SUGGESTION_EXPIRED',
          message: '合并建议已过期',
          details: { expires_at: suggestion.expires_at.toISOString() }
        });
      }

      const source = await this.loadOwnedEntry(manager, authorId, suggestion.source_entry_id);
      const target = await this.loadOwnedEntry(manager, authorId, suggestion.target_entry_id);
      if (source.id === target.id) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_SAME_ENTRY',
          message: '不能把条目合并到自身'
        });
      }
      // 双域边界：同库才能合并（全局↔全局、同一作品↔同一作品）
      if (source.library_scope !== target.library_scope || source.work_id !== target.work_id) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_SCOPE_MISMATCH',
          message: '仅支持同库（全局或同一作品）条目合并'
        });
      }

      const snapshotData = await this.captureSnapshot(manager, source, target);
      const undoExpiresAt = new Date(Date.now() + KNOWLEDGE_MERGE_UNDO_DAYS * 24 * 60 * 60 * 1000);
      await manager.getRepository(KnowledgeMergeSnapshotEntity).save({
        id: randomUUID(),
        suggestion_id: suggestion.id,
        author_id: authorId,
        source_entry_id: source.id,
        target_entry_id: target.id,
        snapshot: snapshotData as unknown as Record<string, unknown>,
        merged_at: new Date(),
        undo_expires_at: undoExpiresAt,
        undone_at: null
      });

      const movedTags = await this.moveTags(manager, source.id, target.id, snapshotData);
      const movedRefs = await this.moveRefs(manager, source.id, target.id, snapshotData);
      const movedLinks = await this.moveLinks(manager, source.id, target.id, snapshotData);

      // 来源软删（保留可撤销窗口内的完整行）；角色档案需清空小说快照链接
      source.deleted_at = new Date();
      source.deleted_by = authorId;
      source.version += 1;
      await manager.save(source);
      if (source.entry_type === 'character') {
        await clearNovelCharacterLinks(manager, authorId, source.id);
      }

      suggestion.status = 'accepted';
      await suggestionRepo.save(suggestion);

      await this.refreshSearchText(manager, target);

      return {
        suggestion_id: suggestion.id,
        source: { id: source.id, title: source.title, entry_type: source.entry_type as KnowledgeEntryType },
        target: { id: target.id, title: target.title, entry_type: target.entry_type as KnowledgeEntryType },
        moved_tags: movedTags,
        moved_refs: movedRefs,
        moved_links: movedLinks,
        undo_expires_at: undoExpiresAt.toISOString()
      };
    });
  }

  // ───────────────────────────── 忽略建议 ─────────────────────────────

  async ignore(authorId: string, suggestionId: string): Promise<KnowledgeMergeIgnoreResponse> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeMergeSuggestionEntity);
      const suggestion = await repo.findOneBy({ id: suggestionId });
      if (!suggestion || suggestion.author_id !== authorId) {
        throw new NotFoundException('Merge suggestion not found');
      }
      if (suggestion.status !== 'pending') {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_SUGGESTION_NOT_PENDING',
          message: '合并建议已处理，不能重复忽略',
          details: { status: suggestion.status }
        });
      }
      suggestion.status = 'ignored';
      await repo.save(suggestion);
      return { suggestion_id: suggestion.id, status: 'ignored' as const };
    });
  }

  // ───────────────────────────── 撤销合并（30 天内） ─────────────────────────────

  async undo(authorId: string, targetEntryId: string): Promise<KnowledgeMergeUndoResponse> {
    return this.dataSource.transaction(async (manager) => {
      const snapshotRepo = manager.getRepository(KnowledgeMergeSnapshotEntity);
      const snapshot = await snapshotRepo.findOne({
        where: {
          author_id: authorId,
          target_entry_id: targetEntryId,
          undone_at: IsNull()
        },
        order: { merged_at: 'DESC' }
      });
      if (!snapshot) throw new NotFoundException('Merge snapshot not found');
      if (snapshot.undo_expires_at.getTime() <= Date.now()) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_UNDO_EXPIRED',
          message: '已超过合并撤销窗口（30 天）',
          details: { undo_expires_at: snapshot.undo_expires_at.toISOString() }
        });
      }

      const entryRepo = manager.getRepository(KnowledgeEntryEntity);
      const source = await entryRepo.findOneBy({ id: snapshot.source_entry_id });
      if (!source) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_UNDO_SOURCE_GONE',
          message: '来源条目已被彻底删除，无法撤销',
          details: { source_entry_id: snapshot.source_entry_id }
        });
      }
      const target = await entryRepo.findOneBy({ id: targetEntryId });
      if (!target || target.deleted_at) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_UNDO_TARGET_UNAVAILABLE',
          message: '目标条目不可用，无法撤销'
        });
      }
      if (!source.deleted_at) {
        throw new ConflictException({
          code: 'KNOWLEDGE_MERGE_UNDO_STATE',
          message: '来源条目未被合并，无需撤销'
        });
      }

      const data = snapshot.snapshot as unknown as MergeSnapshotData;
      this.restoreSourceFields(source, data.source);
      source.deleted_at = null;
      source.deleted_by = null;
      await entryRepo.save(source);

      const restoredTags = await this.restoreTags(manager, source.id, target.id, data);
      const restoredRefs = await this.restoreRefs(manager, source.id, target.id, data);
      const restoredLinks = await this.restoreLinks(manager, source.id, target.id, data);

      snapshot.undone_at = new Date();
      await snapshotRepo.save(snapshot);

      await this.refreshSearchText(manager, target);

      return {
        entry_id: source.id,
        target_entry_id: target.id,
        suggestion_id: snapshot.suggestion_id,
        restored_tags: restoredTags,
        restored_refs: restoredRefs,
        restored_links: restoredLinks
      };
    });
  }

  // ───────────────────────────── 失效引用清理 ─────────────────────────────

  async cleanupRefs(
    authorId: string,
    input: KnowledgeRefCleanupRequest = {}
  ): Promise<KnowledgeRefCleanupResponse> {
    const dryRun = input.dry_run ?? true;
    const limit = Math.min(input.limit ?? KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX, KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX);
    const workId = input.work_id ?? null;

    return this.dataSource.transaction(async (manager) => {
      // 失效口径：来源条目已彻底删除（entry_id 为空）或已软删（deleted_at 非空）
      const invalidCondition = '(r.entry_id IS NULL OR e.deleted_at IS NOT NULL)';
      const workCondition = workId ? 'AND r.work_id = $2' : '';
      const params: unknown[] = workId ? [authorId, workId] : [authorId];

      const scannedRows = await manager.query<Array<{ count: string }>>(
        `SELECT COUNT(*)::text AS count
           FROM knowledge_work_refs r
           LEFT JOIN knowledge_entries e ON e.id = r.entry_id
          WHERE r.owner_id = $1 AND ${invalidCondition} ${workCondition}`,
        params
      );
      const invalid = Number(scannedRows[0]?.count ?? 0);

      const rows = await manager.query<
        Array<{
          ref_id: string;
          work_id: string;
          work_title: string | null;
          entry_id: string | null;
          snapshot_title: string;
          entry_title: string | null;
        }>
      >(
        `SELECT r.id AS ref_id, r.work_id AS work_id, w.title AS work_title,
                r.entry_id AS entry_id, r.snapshot_title AS snapshot_title, e.title AS entry_title
           FROM knowledge_work_refs r
           LEFT JOIN knowledge_entries e ON e.id = r.entry_id
           LEFT JOIN works w ON w.id = r.work_id
          WHERE r.owner_id = $1 AND ${invalidCondition} ${workCondition}
          ORDER BY r.updated_at ASC, r.id ASC
          LIMIT ${limit}`,
        params
      );

      const candidates: KnowledgeRefCleanupCandidate[] = rows.map((row) => ({
        ref_id: row.ref_id,
        work_id: row.work_id,
        work_title: row.work_title ?? '',
        entry_id: row.entry_id,
        title: row.entry_title ?? row.snapshot_title,
        status: row.entry_id === null ? ('invalid' as const) : ('source_deleted' as const)
      }));

      let deleted = 0;
      if (!dryRun && invalid > 0) {
        await manager.query(
          `DELETE FROM knowledge_work_refs r
            USING knowledge_entries e
            WHERE r.owner_id = $1 AND r.entry_id = e.id AND e.deleted_at IS NOT NULL ${workCondition}`,
          params
        );
        await manager.query(
          `DELETE FROM knowledge_work_refs r
            WHERE r.owner_id = $1 AND r.entry_id IS NULL ${workCondition}`,
          params
        );
        // 删除后复查失效行数：deleted = 清理前行数 − 剩余行数（不依赖驱动 RETURNING 返回形状）
        const remainingRows = await manager.query<Array<{ count: string }>>(
          `SELECT COUNT(*)::text AS count
             FROM knowledge_work_refs r
             LEFT JOIN knowledge_entries e ON e.id = r.entry_id
            WHERE r.owner_id = $1 AND ${invalidCondition} ${workCondition}`,
          params
        );
        deleted = invalid - Number(remainingRows[0]?.count ?? 0);
      }

      return {
        dry_run: dryRun,
        scanned: invalid,
        invalid,
        candidates,
        deleted,
        work_id: workId
      };
    });
  }

  // ───────────────────────────── 内部工具 ─────────────────────────────

  // 归属校验：全局条目校验 owner_id；作品条目校验 owner_id + 作品归属
  private async loadOwnedEntry(
    manager: EntityManager,
    authorId: string,
    entryId: string
  ): Promise<KnowledgeEntryEntity> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    if (!entry || entry.deleted_at) throw new NotFoundException('Knowledge entry not found');
    if (entry.owner_id !== authorId) throw new NotFoundException('Knowledge entry not found');
    if (entry.library_scope === 'work') {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: entry.work_id ?? '' });
      if (!work || work.author_id !== authorId) throw new NotFoundException('Knowledge entry not found');
    }
    return entry;
  }

  private async captureSnapshot(
    manager: EntityManager,
    source: KnowledgeEntryEntity,
    target: KnowledgeEntryEntity
  ): Promise<MergeSnapshotData> {
    const sourceTagRows = await manager
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: source.id } });
    const targetTagRows = await manager
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: target.id } });
    const refs = await manager.getRepository(KnowledgeWorkRefEntity).find({ where: { entry_id: source.id } });
    const links = await manager.getRepository(KnowledgeEntryLinkEntity).find({
      where: [{ source_entry_id: source.id }, { target_entry_id: source.id }]
    });

    return {
      source: {
        owner_id: source.owner_id,
        library_scope: source.library_scope,
        work_id: source.work_id,
        entry_type: source.entry_type,
        type_source: source.type_source,
        type_confidence: source.type_confidence,
        title: source.title,
        title_key: source.title_key,
        original_text: source.original_text,
        content_hash: source.content_hash,
        structured: source.structured,
        structure_status: source.structure_status,
        structure_error: source.structure_error,
        outline: source.outline,
        outline_status: source.outline_status,
        favorite: source.favorite,
        pinned: source.pinned,
        pinned_at: source.pinned_at ? source.pinned_at.toISOString() : null,
        origin: source.origin,
        source_entry_id: source.source_entry_id,
        version: source.version
      },
      source_tag_ids: sourceTagRows.map((row) => row.tag_id),
      preexisting_target_tag_ids: targetTagRows.map((row) => row.tag_id),
      source_ref_ids: refs.map((row) => row.id),
      source_link_ids: links.map((row) => row.id)
    };
  }

  // 标签迁移：来源标签复制到目标（已有同名标签不重复），再清空来源关联
  private async moveTags(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    const preexisting = new Set(data.preexisting_target_tag_ids);
    const toMove = data.source_tag_ids.filter((tagId) => !preexisting.has(tagId));
    if (toMove.length > 0) {
      await manager.query(
        `INSERT INTO knowledge_entry_tags (entry_id, tag_id, created_at)
         SELECT $1, tag_id, created_at FROM knowledge_entry_tags
          WHERE entry_id = $2 AND tag_id = ANY($3)
         ON CONFLICT DO NOTHING`,
        [targetId, sourceId, toMove]
      );
    }
    await manager.query('DELETE FROM knowledge_entry_tags WHERE entry_id = $1', [sourceId]);
    return toMove.length;
  }

  // 作品引用迁移：同作品已有目标引用时去掉重复行，其余改指向目标
  private async moveRefs(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    if (data.source_ref_ids.length === 0) return 0;
    const refRepo = manager.getRepository(KnowledgeWorkRefEntity);
    const refs = await refRepo.find({ where: { id: In(data.source_ref_ids) } });
    const targetRefs = await refRepo.find({ where: { entry_id: targetId } });
    const existingWorks = new Set(targetRefs.map((ref) => ref.work_id));

    let moved = 0;
    for (const ref of refs) {
      if (ref.entry_id !== sourceId) continue;
      if (existingWorks.has(ref.work_id)) {
        await refRepo.delete({ id: ref.id });
        continue;
      }
      ref.entry_id = targetId;
      await refRepo.save(ref);
      existingWorks.add(ref.work_id);
      moved += 1;
    }
    return moved;
  }

  // 跨条目关联迁移：把来源替换为目标；自环与重复边直接删除
  private async moveLinks(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    if (data.source_link_ids.length === 0) return 0;
    const linkRepo = manager.getRepository(KnowledgeEntryLinkEntity);
    const links = await linkRepo.find({ where: { id: In(data.source_link_ids) } });
    let moved = 0;
    for (const link of links) {
      const nextSource = link.source_entry_id === sourceId ? targetId : link.source_entry_id;
      const nextTarget = link.target_entry_id === sourceId ? targetId : link.target_entry_id;
      if (nextSource === nextTarget) {
        await linkRepo.delete({ id: link.id });
        continue;
      }
      const duplicate = await linkRepo.findOneBy({
        owner_id: link.owner_id,
        source_entry_id: nextSource,
        target_entry_id: nextTarget
      });
      if (duplicate) {
        await linkRepo.delete({ id: link.id });
        continue;
      }
      link.source_entry_id = nextSource;
      link.target_entry_id = nextTarget;
      await linkRepo.save(link);
      moved += 1;
    }
    return moved;
  }

  private restoreSourceFields(source: KnowledgeEntryEntity, snapshot: MergeSnapshotSource): void {
    source.owner_id = snapshot.owner_id;
    source.library_scope = snapshot.library_scope;
    source.work_id = snapshot.work_id;
    source.entry_type = snapshot.entry_type;
    source.type_source = snapshot.type_source;
    source.type_confidence = snapshot.type_confidence;
    source.title = snapshot.title;
    source.title_key = snapshot.title_key;
    source.original_text = snapshot.original_text;
    source.content_hash = snapshot.content_hash;
    source.structured = snapshot.structured;
    source.structure_status = snapshot.structure_status;
    source.structure_error = snapshot.structure_error;
    source.outline = snapshot.outline;
    source.outline_status = snapshot.outline_status;
    source.favorite = snapshot.favorite;
    source.pinned = snapshot.pinned;
    source.pinned_at = snapshot.pinned_at ? new Date(snapshot.pinned_at) : null;
    source.origin = snapshot.origin;
    source.source_entry_id = snapshot.source_entry_id;
    source.version = snapshot.version + 1;
  }

  // 标签回退：按快照恢复来源标签；合并时「目标已存在」的标签不重复迁移，撤销时也不从目标删除。
  private async restoreTags(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    if (data.source_tag_ids.length === 0) return 0;
    const inserted = await manager.query<Array<{ tag_id: string }>>(
      `INSERT INTO knowledge_entry_tags (entry_id, tag_id, created_at)
       SELECT $1, t.id, now() FROM knowledge_tags t
        WHERE t.id = ANY($2)
       ON CONFLICT DO NOTHING
       RETURNING tag_id`,
      [sourceId, data.source_tag_ids]
    );
    const preexisting = new Set(data.preexisting_target_tag_ids);
    const moved = data.source_tag_ids.filter((tagId) => !preexisting.has(tagId));
    if (moved.length > 0) {
      await manager.query('DELETE FROM knowledge_entry_tags WHERE entry_id = $1 AND tag_id = ANY($2)', [
        targetId,
        moved
      ]);
    }
    return inserted.length;
  }

  // 引用回退：仅回退仍在目标上的迁移引用（作者合并后移除的引用不复活）
  private async restoreRefs(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    if (data.source_ref_ids.length === 0) return 0;
    const refRepo = manager.getRepository(KnowledgeWorkRefEntity);
    const refs = await refRepo.find({ where: { id: In(data.source_ref_ids) } });
    let restored = 0;
    for (const ref of refs) {
      if (ref.entry_id !== targetId) continue;
      ref.entry_id = sourceId;
      try {
        await refRepo.save(ref);
        restored += 1;
      } catch (err) {
        // 撤销前来源条目又被同作品引用（唯一索引冲突）→ 保留目标引用，删掉这条重复行
        const code = (err as { code?: string }).code;
        if (code === '23505') await refRepo.delete({ id: ref.id });
        else throw err;
      }
    }
    return restored;
  }

  // 关联回退：把目标替换回来源；自环与重复边直接删除
  private async restoreLinks(
    manager: EntityManager,
    sourceId: string,
    targetId: string,
    data: MergeSnapshotData
  ): Promise<number> {
    if (data.source_link_ids.length === 0) return 0;
    const linkRepo = manager.getRepository(KnowledgeEntryLinkEntity);
    const links = await linkRepo.find({ where: { id: In(data.source_link_ids) } });
    let restored = 0;
    for (const link of links) {
      const nextSource = link.source_entry_id === targetId ? sourceId : link.source_entry_id;
      const nextTarget = link.target_entry_id === targetId ? sourceId : link.target_entry_id;
      if (nextSource === nextTarget) {
        await linkRepo.delete({ id: link.id });
        continue;
      }
      const duplicate = await linkRepo.findOneBy({
        owner_id: link.owner_id,
        source_entry_id: nextSource,
        target_entry_id: nextTarget
      });
      if (duplicate) {
        await linkRepo.delete({ id: link.id });
        continue;
      }
      link.source_entry_id = nextSource;
      link.target_entry_id = nextTarget;
      await linkRepo.save(link);
      restored += 1;
    }
    return restored;
  }

  private async refreshSearchText(manager: EntityManager, entry: KnowledgeEntryEntity): Promise<void> {
    const tagNames = await loadTagNames(manager, entry.id);
    entry.search_text = computeSearchText(entry.title, tagNames, entry.structured, entry.original_text);
    await manager.save(entry);
  }
}
