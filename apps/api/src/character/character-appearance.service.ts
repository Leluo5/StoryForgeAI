import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, In, IsNull, type EntityManager } from 'typeorm';
import type {
  AppearanceSource,
  CastEntry,
  CastResponse,
  RecordAppearanceInput
} from '@storyforge/contracts';
import { ChapterCharacterAppearanceEntity } from '../database/chapter-character-appearance.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { buildChapterOrder } from '../plot/chapter-order';

// RA-4 T07 出场表与 cast 投影（技术方案 §3.3、任务规划 T07、门禁 G3）。
// 写入按联合唯一键 (work_id, chapter_id, character_id) 去重；重复标记返回 409。
// source 三选一（manual / roleMark / anchor），手动来源 confidence 固定为 1。
// cast 不新增章节数组列，按章节投影未软失效的 appearances，
// 按 confidence 倒序、再按角色姓名稳定排序。
// 删除章节时由调用方先执行 invalidateChapterAppearances 软失效，不静默丢失。

/** 手动来源置信度固定为 1（技术方案 §3.3） */
const MANUAL_CONFIDENCE = 1;

export interface RecordAppearanceResult {
  created: boolean;
  id: string;
}

@Injectable()
export class CharacterAppearanceService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  private async assertOwnedWork(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager
      .getRepository(WorkEntity)
      .findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async requireChapter(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<void> {
    const chapter = await manager
      .getRepository(ChapterEntity)
      .findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在或不属于该作品');
  }

  /**
   * 记录角色出场：已生效记录重复标记 → 409（附既有来源）；软失效记录复活并刷新来源。
   * 手动来源复用 roleMarks 入口，不新增第三个手工入口。
   */
  async recordAppearance(
    authorId: string,
    workId: string,
    chapterId: string,
    input: RecordAppearanceInput
  ): Promise<RecordAppearanceResult> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.requireChapter(manager, workId, chapterId);

      const character = await manager
        .getRepository(CharacterEntity)
        .findOneBy({ id: input.character_id, work_id: workId });
      if (!character) throw new NotFoundException('角色不存在或不属于该作品');

      const source: AppearanceSource = input.source ?? 'manual';
      const confidence =
        source === 'manual' ? MANUAL_CONFIDENCE : (input.confidence ?? MANUAL_CONFIDENCE);

      const repo = manager.getRepository(ChapterCharacterAppearanceEntity);
      // 不过滤 deleted_at：联合唯一键下软失效行同样占据槽位，需复活而非新建
      const existing = await repo.findOneBy({
        work_id: workId,
        chapter_id: chapterId,
        character_id: input.character_id
      });

      if (existing && !existing.deleted_at) {
        throw new ConflictException({
          code: 'APPEARANCE_EXISTS',
          message: '该角色在本章已有出场记录',
          details: { character_id: existing.character_id, source: existing.source }
        });
      }

      if (existing) {
        existing.source = source;
        existing.confidence = String(confidence);
        existing.deleted_at = null;
        const saved = await repo.save(existing);
        return { created: false, id: saved.id };
      }

      const entity = repo.create({
        // 迁移 DDL 的 id 无 DEFAULT（与 work_character_bindings 同），必须显式生成
        id: randomUUID(),
        work_id: workId,
        chapter_id: chapterId,
        character_id: input.character_id,
        source,
        confidence: String(confidence),
        deleted_at: null
      });
      const saved = await repo.save(entity);
      return { created: true, id: saved.id };
    });
  }

  /** 章节 cast 投影：未软失效记录，按 confidence 倒序、再按姓名稳定排序 */
  async listCast(authorId: string, workId: string, chapterId: string): Promise<CastResponse> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    await this.requireChapter(manager, workId, chapterId);

    const rows = await manager.getRepository(ChapterCharacterAppearanceEntity).find({
      where: { work_id: workId, chapter_id: chapterId, deleted_at: IsNull() }
    });
    if (rows.length === 0) return { chapter_id: chapterId, entries: [] };

    const characters = await manager.getRepository(CharacterEntity).find({
      where: { work_id: workId, id: In(rows.map((row) => row.character_id)) }
    });
    const nameById = new Map(characters.map((character) => [character.id, character.name]));

    const entries: CastEntry[] = rows
      .filter((row) => nameById.has(row.character_id))
      .map((row) => ({
        character_id: row.character_id,
        name: nameById.get(row.character_id)!,
        source: row.source as AppearanceSource,
        confidence: Number(row.confidence)
      }));
    entries.sort(
      (left, right) =>
        right.confidence - left.confidence ||
        left.name.localeCompare(right.name, 'zh-Hans-CN')
    );
    return { chapter_id: chapterId, entries };
  }

  /**
   * W20 T04 角色卡「最近出场」：以出场表为权威，按全书章序（卷序 → 章序）倒序，
   * 同章多条来源取最早出现时间；章节已删除（无行）时跳过，不伪造。
   */
  async listRecentAppearances(
    authorId: string,
    workId: string,
    characterId: string,
    limit = 5
  ): Promise<{ character_id: string; items: Array<{ chapter_id: string; chapter_title: string; chapter_position: number; source: AppearanceSource; seen_at: string }> }> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const character = await manager
      .getRepository(CharacterEntity)
      .findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在');

    const rows = await manager.getRepository(ChapterCharacterAppearanceEntity).find({
      where: { work_id: workId, character_id: characterId, deleted_at: IsNull() }
    });
    const chapterIds = [...new Set(rows.map((row) => row.chapter_id))];
    if (chapterIds.length === 0) return { character_id: characterId, items: [] };

    const chapters = await manager.getRepository(ChapterEntity).find({
      where: { work_id: workId, id: In(chapterIds) }
    });
    const chapterById = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    const volumes = await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } });
    const order = buildChapterOrder(
      volumes.map((volume) => ({ id: volume.id, position: volume.position })),
      chapters.map((chapter) => ({ id: chapter.id, volume_id: chapter.volume_id, position: chapter.position }))
    );

    const earliest = new Map<string, { source: AppearanceSource; seen_at: string }>();
    for (const row of rows) {
      if (!chapterById.has(row.chapter_id)) continue;
      const current = earliest.get(row.chapter_id);
      const seenAt = row.created_at.toISOString();
      if (!current || seenAt < current.seen_at) {
        earliest.set(row.chapter_id, { source: row.source as AppearanceSource, seen_at: seenAt });
      }
    }

    const max = Math.min(Math.max(limit, 1), 5);
    const items: Array<{ chapter_id: string; chapter_title: string; chapter_position: number; source: AppearanceSource; seen_at: string }> = [];
    for (const [chapterId, meta] of earliest) {
      const chapter = chapterById.get(chapterId)!;
      items.push({
        chapter_id: chapterId,
        chapter_title: chapter.title,
        chapter_position: order.get(chapterId) ?? chapter.position,
        source: meta.source,
        seen_at: meta.seen_at
      });
    }
    items.sort((left, right) =>
      right.chapter_position - left.chapter_position || (left.chapter_id < right.chapter_id ? -1 : 1));
    return { character_id: characterId, items: items.slice(0, max) };
  }

  /**
   * 章节删除前的出场软失效：只置 deleted_at，不物理删除（不静默丢失）。
   * 支持传入事务管理器，便于与章节删除同事务执行。
   */
  async invalidateChapterAppearances(
    workId: string,
    chapterId: string,
    manager?: EntityManager
  ): Promise<number> {
    const run = async (m: EntityManager): Promise<number> => {
      const result = await m
        .getRepository(ChapterCharacterAppearanceEntity)
        .createQueryBuilder()
        .update({ deleted_at: new Date() })
        .where('work_id = :workId AND chapter_id = :chapterId AND deleted_at IS NULL', {
          workId,
          chapterId
        })
        .execute();
      return result.affected ?? 0;
    };
    return manager ? run(manager) : this.dataSource.transaction(run);
  }
}
