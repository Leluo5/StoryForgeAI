import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  CHARACTER_ARC_DEFAULT_STAGE_NAMES,
  type CharacterArc,
  type CharacterArcCheckupResponse,
  type CharacterArcDetailResponse,
  type CharacterArcIssue,
  type CharacterArcStage,
  type CreateCharacterArcRequest,
  type PlotNodeCharacterProgressItem,
  type ReplaceCharacterArcStagesRequest,
  type UpdateCharacterArcRequest
} from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterArcEntity } from '../database/character-arc.entity';
import { CharacterArcStageEntity } from '../database/character-arc-stage.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from '../plot/chapter-order';
import { runArcCheckup, summarizeArcIssues } from './character-arc-checkup';

// M3c-6 T15 角色弧光服务（角色弧光绑定设计 §5.2 / §6）：
// - 每角色一条 active 弧光；默认五阶段；阶段 3–7 个
// - 阶段整表替换，position 由数组顺序决定；被 active 事件引用的阶段不可删除（409 ARC_STAGE_IN_USE）
// - 归档弧光在同一事务内解绑其事件（arc_stage_id 置空），阶段保留供审计
// - 体检只读：A-01–A-05，缺章序事件不参与顺序判断

export const CHARACTER_ARC_DISABLED = 'CHARACTER_ARC_DISABLED';

function toStage(entity: CharacterArcStageEntity): CharacterArcStage {
  return {
    id: entity.id,
    name: entity.name,
    position: entity.position,
    description: entity.description
  };
}

function toArc(entity: CharacterArcEntity, stages: CharacterArcStageEntity[]): CharacterArc {
  return {
    id: entity.id,
    character_id: entity.character_id,
    name: entity.name,
    description: entity.description,
    status: entity.status as CharacterArc['status'],
    stages: [...stages].sort((a, b) => a.position - b.position).map(toStage),
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

function toGrowthEvent(entity: CharacterGrowthEventEntity): CharacterArcDetailResponse['events'][number] {
  return {
    id: entity.id,
    work_id: entity.work_id,
    character_id: entity.character_id,
    title: entity.title,
    content: entity.content,
    event_time: entity.event_time,
    plot_node_id: entity.plot_node_id,
    plot_node_title: entity.plot_node_title,
    chapter_id: entity.chapter_id,
    arc_stage_id: entity.arc_stage_id,
    status: entity.status as 'active' | 'archived',
    archived_at: entity.archived_at ? entity.archived_at.toISOString() : null,
    origin: entity.origin as 'manual' | 'ai' | 'import',
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

@Injectable()
export class CharacterArcService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async assertCharacter(manager: EntityManager, workId: string, characterId: string): Promise<CharacterEntity> {
    const character = await manager.getRepository(CharacterEntity).findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在');
    return character;
  }

  private async findArc(manager: EntityManager, workId: string, arcId: string): Promise<CharacterArcEntity> {
    const arc = await manager.getRepository(CharacterArcEntity).findOneBy({ id: arcId, work_id: workId });
    if (!arc) throw new NotFoundException('弧光不存在');
    return arc;
  }

  private async loadDetail(manager: EntityManager, arc: CharacterArcEntity): Promise<CharacterArcDetailResponse> {
    const stageRepo = manager.getRepository(CharacterArcStageEntity);
    const stages = await stageRepo.find({ where: { arc_id: arc.id }, order: { position: 'ASC' } });
    const events = stages.length
      ? await manager.getRepository(CharacterGrowthEventEntity).find({
          where: { arc_stage_id: In(stages.map((stage) => stage.id)) },
          order: { created_at: 'DESC' }
        })
      : [];
    return { arc: toArc(arc, stages), events: events.map(toGrowthEvent) };
  }

  async list(authorId: string, workId: string, characterId: string): Promise<CharacterArc[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertCharacter(manager, workId, characterId);
      const arcs = await manager
        .getRepository(CharacterArcEntity)
        .find({ where: { work_id: workId, character_id: characterId }, order: { created_at: 'ASC' } });
      if (arcs.length === 0) return [];
      const stages = await manager
        .getRepository(CharacterArcStageEntity)
        .find({ where: { arc_id: In(arcs.map((arc) => arc.id)) }, order: { position: 'ASC' } });
      return arcs.map((arc) => toArc(arc, stages.filter((stage) => stage.arc_id === arc.id)));
    });
  }

  async create(
    authorId: string,
    workId: string,
    characterId: string,
    input: CreateCharacterArcRequest
  ): Promise<CharacterArc> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const character = await this.assertCharacter(manager, workId, characterId);
      if (character.status !== 'active') {
        throw new ConflictException({ code: 'CHARACTER_ARC_READONLY', message: '角色已归档/合并，弧光只读' });
      }
      const arcRepo = manager.getRepository(CharacterArcEntity);
      const existing = await arcRepo.findOneBy({ character_id: characterId, status: 'active' });
      if (existing) {
        throw new ConflictException({ code: 'CHARACTER_ARC_ALREADY_ACTIVE', message: '该角色已有 active 弧光' });
      }

      const stageInputs = input.stages ?? CHARACTER_ARC_DEFAULT_STAGE_NAMES.map((name) => ({ name, description: '' }));
      const arc = await arcRepo.save(
        arcRepo.create({
          id: randomUUID(),
          work_id: workId,
          character_id: characterId,
          name: input.name.trim(),
          description: input.description,
          status: 'active',
          created_by: authorId
        })
      );
      const stageRepo = manager.getRepository(CharacterArcStageEntity);
      const stages: CharacterArcStageEntity[] = [];
      for (const [index, stage] of stageInputs.entries()) {
        stages.push(
          await stageRepo.save(
            stageRepo.create({
              id: randomUUID(),
              arc_id: arc.id,
              name: stage.name.trim(),
              position: index + 1,
              description: stage.description
            })
          )
        );
      }
      await this.audit.record(
        authorId,
        'character_arc_create',
        'character_arc',
        arc.id,
        { character_id: characterId, name: arc.name, stage_count: stages.length },
        workId,
        manager
      );
      return toArc(arc, stages);
    });
  }

  async update(
    authorId: string,
    workId: string,
    arcId: string,
    input: UpdateCharacterArcRequest
  ): Promise<CharacterArc> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const arc = await this.findArc(manager, workId, arcId);
      if (arc.status === 'archived') {
        throw new ConflictException({ code: 'CHARACTER_ARC_ARCHIVED', message: '弧光已归档' });
      }

      if (input.status === 'archived') {
        const stages = await manager.getRepository(CharacterArcStageEntity).find({ where: { arc_id: arc.id } });
        if (stages.length > 0) {
          // 归档解绑：事件历史保留，阶段保留供审计（设计 §6.5）
          await manager
            .getRepository(CharacterGrowthEventEntity)
            .createQueryBuilder()
            .update()
            .set({ arc_stage_id: null })
            .where('arc_stage_id IN (:...stageIds)', { stageIds: stages.map((stage) => stage.id) })
            .execute();
        }
        arc.status = 'archived';
      }
      if (input.name !== undefined) arc.name = input.name.trim();
      if (input.description !== undefined) arc.description = input.description;
      await manager.getRepository(CharacterArcEntity).save(arc);
      await this.audit.record(
        authorId,
        'character_arc_update',
        'character_arc',
        arc.id,
        { character_id: arc.character_id, archived: input.status === 'archived' },
        workId,
        manager
      );
      const stages = await manager
        .getRepository(CharacterArcStageEntity)
        .find({ where: { arc_id: arc.id }, order: { position: 'ASC' } });
      return toArc(arc, stages);
    });
  }

  async replaceStages(
    authorId: string,
    workId: string,
    arcId: string,
    input: ReplaceCharacterArcStagesRequest
  ): Promise<CharacterArcDetailResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const arc = await this.findArc(manager, workId, arcId);
      if (arc.status === 'archived') {
        throw new ConflictException({ code: 'CHARACTER_ARC_ARCHIVED', message: '弧光已归档' });
      }

      const stageRepo = manager.getRepository(CharacterArcStageEntity);
      const existing = await stageRepo.find({ where: { arc_id: arc.id } });
      const existingById = new Map(existing.map((stage) => [stage.id, stage]));
      const keptIds = new Set<string>();
      for (const stage of input.stages) {
        if (!stage.id) continue;
        if (!existingById.has(stage.id)) {
          throw new BadRequestException({ code: 'ARC_STAGE_NOT_FOUND', message: '阶段不属于该弧光' });
        }
        if (keptIds.has(stage.id)) {
          throw new BadRequestException({ code: 'ARC_STAGE_DUPLICATED', message: '阶段重复提交' });
        }
        keptIds.add(stage.id);
      }

      // 删除被 active 成长事件引用的阶段需先改绑（设计 §4.4 / §6.1）
      const removed = existing.filter((stage) => !keptIds.has(stage.id));
      if (removed.length > 0) {
        const growthRepo = manager.getRepository(CharacterGrowthEventEntity);
        for (const stage of removed) {
          const inUse = await growthRepo.count({ where: { arc_stage_id: stage.id, status: 'active' } });
          if (inUse > 0) {
            throw new ConflictException({
              code: 'ARC_STAGE_IN_USE',
              message: `阶段「${stage.name}」仍被 ${inUse} 条成长事件引用，请先改绑或归档弧光`
            });
          }
        }
      }

      // position 由数组顺序决定；(arc_id, position) 为 DEFERRABLE 唯一约束，事务提交时统一校验
      for (const [index, stageInput] of input.stages.entries()) {
        const position = index + 1;
        if (stageInput.id) {
          const stage = existingById.get(stageInput.id)!;
          stage.name = stageInput.name.trim();
          stage.position = position;
          stage.description = stageInput.description;
          await stageRepo.save(stage);
        } else {
          await stageRepo.save(
            stageRepo.create({
              id: randomUUID(),
              arc_id: arc.id,
              name: stageInput.name.trim(),
              position,
              description: stageInput.description
            })
          );
        }
      }
      if (removed.length > 0) {
        await stageRepo.delete({ id: In(removed.map((stage) => stage.id)) });
      }
      await this.audit.record(
        authorId,
        'character_arc_stages_replace',
        'character_arc',
        arc.id,
        { character_id: arc.character_id, stage_count: input.stages.length },
        workId,
        manager
      );
      return this.loadDetail(manager, arc);
    });
  }

  async detail(authorId: string, workId: string, arcId: string): Promise<CharacterArcDetailResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const arc = await this.findArc(manager, workId, arcId);
      return this.loadDetail(manager, arc);
    });
  }

  async checkup(
    authorId: string,
    workId: string,
    characterId?: string
  ): Promise<CharacterArcCheckupResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      if (characterId) await this.assertCharacter(manager, workId, characterId);

      const arcFilter: Record<string, unknown> = { work_id: workId, status: 'active' };
      if (characterId) arcFilter['character_id'] = characterId;
      const arcs = await manager.getRepository(CharacterArcEntity).find({
        where: arcFilter,
        order: { created_at: 'ASC' }
      });
      if (arcs.length === 0) return { issues: [], summary: summarizeArcIssues([]) };

      const stageRepo = manager.getRepository(CharacterArcStageEntity);
      const stages = await stageRepo.find({
        where: { arc_id: In(arcs.map((arc) => arc.id)) },
        order: { position: 'ASC' }
      });
      const events = stages.length
        ? await manager.getRepository(CharacterGrowthEventEntity).find({
            where: { status: 'active', arc_stage_id: In(stages.map((stage) => stage.id)) }
          })
        : [];

      const volumes = await manager.getRepository(VolumeEntity).find({ where: { work_id: workId } });
      const chapters = await manager.getRepository(ChapterEntity).find({ where: { work_id: workId } });
      const chapterOrder = buildChapterOrder(volumes, chapters);

      const issues: CharacterArcIssue[] = [];
      for (const arc of arcs) {
        const arcStages = stages.filter((stage) => stage.arc_id === arc.id);
        const stageIds = new Set(arcStages.map((stage) => stage.id));
        const arcEvents = events.filter(
          (event) => event.arc_stage_id !== null && stageIds.has(event.arc_stage_id)
        );
        issues.push(
          ...runArcCheckup({
            arc_id: arc.id,
            character_id: arc.character_id,
            stages: arcStages.map((stage) => ({ id: stage.id, name: stage.name, position: stage.position })),
            events: arcEvents.map((event) => ({
              id: event.id,
              title: event.title,
              arc_stage_id: event.arc_stage_id!,
              chapter_id: event.chapter_id,
              plot_node_id: event.plot_node_id
            })),
            chapterOrder
          })
        );
      }
      return { issues, summary: summarizeArcIssues(issues) };
    });
  }

  async nodeProgress(authorId: string, workId: string, nodeId: string): Promise<PlotNodeCharacterProgressItem[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const node = await manager
        .getRepository(PlotNodeEntity)
        .createQueryBuilder('n')
        .innerJoin(PlotTreeEntity, 't', 't.id = n.tree_id AND t.work_id = :workId', { workId })
        .where('n.id = :nodeId', { nodeId })
        .getOne();
      if (!node) throw new NotFoundException('剧情节点不存在');

      const events = await manager.getRepository(CharacterGrowthEventEntity).find({
        where: { work_id: workId, plot_node_id: nodeId, status: 'active' },
        order: { created_at: 'ASC' }
      });
      const bound = events.filter((event) => event.arc_stage_id !== null);
      if (bound.length === 0) return [];

      const stages = await manager
        .getRepository(CharacterArcStageEntity)
        .find({ where: { id: In(bound.map((event) => event.arc_stage_id!)) } });
      const stageById = new Map(stages.map((stage) => [stage.id, stage]));
      const arcs = await manager
        .getRepository(CharacterArcEntity)
        .find({ where: { id: In(stages.map((stage) => stage.arc_id)), status: 'active' } });
      const activeArcIds = new Set(arcs.map((arc) => arc.id));
      const characters = await manager
        .getRepository(CharacterEntity)
        .find({ where: { id: In([...new Set(bound.map((event) => event.character_id))]) } });
      const characterById = new Map(characters.map((character) => [character.id, character]));

      const items: PlotNodeCharacterProgressItem[] = [];
      for (const event of bound) {
        const stage = stageById.get(event.arc_stage_id!);
        if (!stage || !activeArcIds.has(stage.arc_id)) continue;
        const character = characterById.get(event.character_id);
        if (!character) continue;
        items.push({
          character_id: character.id,
          character_name: character.name,
          arc_id: stage.arc_id,
          stage_id: stage.id,
          stage_name: stage.name,
          stage_position: stage.position,
          event_id: event.id,
          event_title: event.title
        });
      }
      return items;
    });
  }
}
