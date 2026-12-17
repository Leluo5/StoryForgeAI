// W25a F2 §2.9 时间线视图 —— 只读服务（剧情强化设计-2.8至2.13 §三）。
// 口径：
//   - 排序轴是 chapters.position（卷 position 优先，复用 chapter-order）；
//   - 区间支持章节 id 与 position，id 能解析时优先；
//   - 不新建时间线主数据、不把 attributes.time_point 当权威日期；
//   - 同一节点同章多个锚点只出一条，取最早 paragraph_pid；无章节归属的进 undated（最多 200 条）。
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  TimelineChapter,
  TimelineItem,
  TimelineQuery,
  TimelineResponse
} from '@storyforge/contracts';
import { TIMELINE_KINDS, TIMELINE_UNDATED_LIMIT } from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from '../database/plot-foreshadow-event.entity';
import { buildChapterOrder } from './chapter-order';

const KIND_RANK: Record<(typeof TIMELINE_KINDS)[number], number> = {
  chapter: 0,
  node: 1,
  relation: 2,
  foreshadow: 3
};

const FORESHADOW_KIND_LABEL: Record<string, string> = {
  planted: '埋设',
  reinforced: '强化',
  paid_off: '回收',
  abandoned: '放弃'
};

interface RangeBounds {
  from: number | null;
  to: number | null;
}

@Injectable()
export class TimelineService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  /** 解析区间：章节 id 能解析时优先，否则回退 position；都缺省则不限 */
  private resolveRange(
    order: Map<string, number>,
    query: TimelineQuery
  ): RangeBounds {
    const fromById = query.fromChapter ? order.get(query.fromChapter) : undefined;
    const toById = query.toChapter ? order.get(query.toChapter) : undefined;
    const from = fromById ?? query.fromPosition ?? null;
    const to = toById ?? query.toPosition ?? null;
    return { from, to };
  }

  private inRange(position: number | null, bounds: RangeBounds): boolean {
    if (position === null) return false;
    if (bounds.from !== null && position < bounds.from) return false;
    if (bounds.to !== null && position > bounds.to) return false;
    return true;
  }

  private parseKinds(raw: string | undefined): Set<string> {
    if (!raw) return new Set(TIMELINE_KINDS);
    const parsed = raw
      .split(',')
      .map((value) => value.trim())
      .filter((value): value is (typeof TIMELINE_KINDS)[number] =>
        (TIMELINE_KINDS as readonly string[]).includes(value)
      );
    return parsed.length > 0 ? new Set(parsed) : new Set(TIMELINE_KINDS);
  }

  async get(workId: string, authorId: string, query: TimelineQuery): Promise<TimelineResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const [volumes, chapters] = await Promise.all([
        manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
        manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
      ]);
      const order = buildChapterOrder(volumes, chapters);
      const bounds = this.resolveRange(order, query);
      const kinds = this.parseKinds(query.kinds);
      const chapterById = new Map(chapters.map((chapter) => [chapter.id, chapter]));
      const orderedChapters = chapters
        .filter((chapter) => order.has(chapter.id))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

      const chapterItems: TimelineChapter[] = [];
      const items: TimelineItem[] = [];
      const undated: TimelineItem[] = [];

      if (kinds.has('chapter')) {
        for (const chapter of orderedChapters) {
          const position = order.get(chapter.id)!;
          if (!this.inRange(position, bounds)) continue;
          chapterItems.push({ id: chapter.id, position, title: chapter.title });
          items.push({
            kind: 'chapter',
            id: chapter.id,
            chapter_id: chapter.id,
            position,
            sort_key: -1,
            title: chapter.title,
            summary: '',
            actors: [],
            time_point: null,
            jump: { tab: 'write', chapter_id: chapter.id, node_id: null, paragraph_pid: null }
          });
        }
      }

      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      if (tree) {
        const [nodes, anchors, owners] = await Promise.all([
          manager.getRepository(PlotNodeEntity).find({ where: { tree_id: tree.id } }),
          manager.getRepository(PlotNodeTextAnchorEntity).find({ where: { work_id: workId } }),
          manager.getRepository(PlotNodeCharacterOwnerEntity).find({ where: { work_id: workId } })
        ]);
        const characterIds = [...new Set(owners.map((owner) => owner.character_id))];
        const characters = characterIds.length
          ? await manager.getRepository(CharacterEntity).find({ where: { id: In(characterIds) } })
          : [];
        const characterName = new Map(characters.map((character) => [character.id, character.name]));
        const ownersByNode = new Map<string, string[]>();
        for (const owner of owners) {
          const list = ownersByNode.get(owner.node_id) ?? [];
          list.push(owner.character_id);
          ownersByNode.set(owner.node_id, list);
        }
        // 节点 → 章节：同节点同章多个锚点时取最早 pid（pid 字典序稳定）
        const anchorByNode = new Map<string, { chapter_id: string; paragraph_pid: string }>();
        for (const anchor of [...anchors].sort((a, b) => a.paragraph_pid.localeCompare(b.paragraph_pid))) {
          if (anchorByNode.has(anchor.node_id)) continue;
          anchorByNode.set(anchor.node_id, { chapter_id: anchor.chapter_id, paragraph_pid: anchor.paragraph_pid });
        }

        if (kinds.has('node')) {
          for (const node of nodes) {
            const ownerIds = ownersByNode.get(node.id) ?? [];
            if (query.characterId && !ownerIds.includes(query.characterId)) continue;
            const anchor = anchorByNode.get(node.id);
            const chapter = anchor ? chapterById.get(anchor.chapter_id) : undefined;
            const position = chapter ? order.get(chapter.id) ?? null : null;
            const timePoint = typeof node.attributes?.time_point === 'string' ? node.attributes.time_point : null;
            const item: TimelineItem = {
              kind: 'node',
              id: node.id,
              chapter_id: chapter ? chapter.id : null,
              position,
              sort_key: node.sibling_order,
              title: node.title,
              summary: node.summary ?? '',
              actors: ownerIds.map((id) => characterName.get(id) ?? id),
              time_point: timePoint,
              jump: {
                tab: 'plot',
                chapter_id: chapter ? chapter.id : null,
                node_id: node.id,
                paragraph_pid: anchor ? anchor.paragraph_pid : null
              }
            };
            if (position !== null && this.inRange(position, bounds)) items.push(item);
            else undated.push(item);
          }
        }
      }

      if (kinds.has('relation')) {
        const relations = await manager.getRepository(CharacterRelationEntity).find({ where: { work_id: workId } });
        const relationCharacterIds = [...new Set(relations.flatMap((relation) => [relation.source_id, relation.target_id]))];
        const characters = relationCharacterIds.length
          ? await manager.getRepository(CharacterEntity).find({ where: { id: In(relationCharacterIds) } })
          : [];
        const nameById = new Map(characters.map((character) => [character.id, character.name]));
        for (const relation of relations) {
          if (query.characterId && relation.source_id !== query.characterId && relation.target_id !== query.characterId) {
            continue;
          }
          const fromChapter = relation.valid_from_chapter_id
            ? chapterById.get(relation.valid_from_chapter_id)
            : undefined;
          const position = fromChapter ? order.get(fromChapter.id) ?? null : relation.valid_from_position ?? null;
          const sourceName = nameById.get(relation.source_id) ?? relation.source_id;
          const targetName = nameById.get(relation.target_id) ?? relation.target_id;
          const item: TimelineItem = {
            kind: 'relation',
            id: relation.id,
            chapter_id: fromChapter ? fromChapter.id : null,
            position,
            sort_key: relation.valid_from_position ?? 0,
            title: relation.label,
            summary: `${sourceName} → ${targetName}`,
            actors: [sourceName, targetName],
            time_point: null,
            jump: { tab: 'plot', chapter_id: fromChapter ? fromChapter.id : null, node_id: null, paragraph_pid: null }
          };
          if (position !== null && this.inRange(position, bounds)) items.push(item);
          else undated.push(item);
        }
      }

      if (kinds.has('foreshadow')) {
        const [foreshadows, events] = await Promise.all([
          manager.getRepository(PlotForeshadowEntity).find({ where: { work_id: workId } }),
          manager.getRepository(PlotForeshadowEventEntity).find({
            where: { work_id: workId },
            order: { created_at: 'ASC' }
          })
        ]);
        const foreshadowById = new Map(foreshadows.map((foreshadow) => [foreshadow.id, foreshadow]));
        for (const event of events) {
          const foreshadow = foreshadowById.get(event.foreshadow_id);
          if (!foreshadow) continue;
          const chapter = event.chapter_id ? chapterById.get(event.chapter_id) : undefined;
          const position = chapter ? order.get(chapter.id) ?? null : null;
          const item: TimelineItem = {
            kind: 'foreshadow',
            id: event.id,
            chapter_id: chapter ? chapter.id : null,
            position,
            sort_key: event.created_at.getTime(),
            title: foreshadow.title,
            summary: `${FORESHADOW_KIND_LABEL[event.kind] ?? event.kind}${event.note ? ` · ${event.note}` : ''}`,
            actors: [],
            time_point: null,
            jump: { tab: 'plot', chapter_id: chapter ? chapter.id : null, node_id: foreshadow.node_id, paragraph_pid: null }
          };
          if (position !== null && this.inRange(position, bounds)) items.push(item);
          else undated.push(item);
        }
      }

      items.sort((a, b) => {
        const posA = a.position ?? Number.MAX_SAFE_INTEGER;
        const posB = b.position ?? Number.MAX_SAFE_INTEGER;
        return (
          posA - posB ||
          a.sort_key - b.sort_key ||
          KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
          a.id.localeCompare(b.id)
        );
      });

      return {
        chapters: chapterItems,
        items,
        undated: undated.slice(0, TIMELINE_UNDATED_LIMIT),
        undated_total: undated.length,
        range: { from: bounds.from, to: bounds.to }
      };
    });
  }
}
