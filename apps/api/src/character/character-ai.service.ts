import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  AiDraftInputScope,
  AiDraftKind,
  AiItemKind,
  DuplicateResolution
} from '../database/character-enums';
import { CharacterAiCandidateItemEntity } from '../database/character-ai-candidate-item.entity';
import { CharacterAiDraftEntity } from '../database/character-ai-draft.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { env } from '../config/env';
import { CharacterProfileResolver } from './character-profile.resolver';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { computePairKey, normalizeName } from './character-candidate.normalize';
import { RELATION_COLOR_PALETTE } from './character-relation.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { CharacterViewService } from './character-view.service';

export interface StartDraftInput {
  kind: AiDraftKind;
  input_scope: AiDraftInputScope;
  input_chapter_id?: string | null;
  idempotency_key: string;
  raw_payload?: Record<string, unknown> | null;
}

export interface CandidateItemPayload {
  kind: AiItemKind;
  payload: Record<string, unknown>;
  dependencies?: number[];
  suspected_duplicates?: Array<Record<string, unknown>>;
}

export interface ConfirmItemOptions {
  resolution?: DuplicateResolution;
  targetCharacterId?: string;
  expectedVersion?: number;
}

export interface ListDraftsQuery {
  limit?: number;
  cursor?: string;
}

/**
 * 批次 1 T1.2：单条确认对图谱产生的实际变更。
 * 事务提交后按此发布事件：无变更（幂等重放 / 命中去重）不发事件。
 */
interface ConfirmGraphChange {
  /** 写回 candidate item 的 resolved_entity_id（幂等命中既有行时同样有值） */
  resolvedId: string | null;
  /** 新建或被补齐字段的角色 → node_upsert */
  characterId: string | null;
  /** 本次真正新建的关系 → edge_upsert */
  relationId: string | null;
  /** edge_upsert 的 character_id 口径：关系源角色 */
  relationSourceId: string | null;
  /**
   * 批次 5 T5.1（D-4=A）：关系候选的 type_code 缺失 / 未知 / 停用而回退到首个可用类型时，
   * 记录回退原因与原始类型，随确认审计落库；未回退或命中去重不建边时不出现该键。
   * 批次 3 T3.6（P2-3）：停用类型不作为回退目标；没有任何可用类型时跳过建边，
   * 以 reason=no_available_type 与 fallback_type_code=null 记录跳过。
   */
  typeFallback?: {
    reason: 'missing' | 'unknown' | 'disabled' | 'no_available_type';
    raw_type: string | null;
    fallback_type_code: string | null;
  };
}

function emptyGraphChange(): ConfirmGraphChange {
  return { resolvedId: null, characterId: null, relationId: null, relationSourceId: null };
}

const AUTHOR_SET_FIELDS = ['name', 'identity', 'age', 'gender'] as const;

export function mapDraft(entity: CharacterAiDraftEntity): Record<string, unknown> {
  return {
    id: entity.id,
    work_id: entity.work_id,
    kind: entity.kind,
    input_scope: entity.input_scope,
    input_chapter_id: entity.input_chapter_id,
    status: entity.status,
    summary: entity.summary,
    error: entity.error,
    task_id: entity.task_id,
    idempotency_key: entity.idempotency_key,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

export function mapItem(entity: CharacterAiCandidateItemEntity): Record<string, unknown> {
  return {
    id: entity.id,
    draft_id: entity.draft_id,
    item_index: entity.item_index,
    kind: entity.kind,
    payload: entity.payload,
    dependencies: entity.dependencies,
    suspected_duplicates: entity.suspected_duplicates,
    status: entity.status,
    resolution: entity.resolution,
    resolved_entity_id: entity.resolved_entity_id,
    resolved_at: entity.resolved_at ? entity.resolved_at.toISOString() : null
  };
}

@Injectable()
export class CharacterAiService {
  private readonly profileResolver: CharacterProfileResolver;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    /** 批次 4：CHARACTER_PROFILE_LINKING 运行态判定（透传给合并读取层）；缺省注入时回落 env */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null,
    /** 批次 1 T1.2：确认后发布图事件；缺省注入（单测直接 new）时不发布 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null,
    /** 批次 1 T1.1：确认新建角色同时进入默认视图（同事务）；缺省注入时不写视图 */
    @Optional()
    @Inject(CharacterViewService)
    private readonly views: CharacterViewService | null = null
  ) {
    this.profileResolver = new CharacterProfileResolver(this.dataSource, this.runtimeFlags);
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async nextRelationColor(manager: EntityManager, workId: string): Promise<string> {
    const rels = await manager
      .getRepository(CharacterRelationEntity)
      .createQueryBuilder('r')
      .where('r.work_id = :workId', { workId })
      .orderBy('r.created_at', 'DESC')
      .take(1)
      .getOne();
    if (!rels) return RELATION_COLOR_PALETTE[0]!;
    const idx = RELATION_COLOR_PALETTE.indexOf(rels.color as (typeof RELATION_COLOR_PALETTE)[number]);
    return RELATION_COLOR_PALETTE[(idx + 1) % RELATION_COLOR_PALETTE.length]!;
  }

  // ──────────────────── 1. 草稿发起 ────────────────────

  async startDraft(
    authorId: string,
    workId: string,
    input: StartDraftInput
  ): Promise<CharacterAiDraftEntity> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      if (!input.idempotency_key.trim()) {
        throw new BadRequestException('idempotency_key 不能为空');
      }

      const draftRepo = manager.getRepository(CharacterAiDraftEntity);
      // 幂等优先：同 idempotency_key 重放返回既有草稿（任何状态）
      const existingKeyed = await draftRepo.findOne({
        where: { work_id: workId, idempotency_key: input.idempotency_key }
      });
      if (existingKeyed) return existingKeyed;

      const existingPending = await draftRepo.findOne({
        where: { work_id: workId, kind: input.kind, status: 'pending' }
      });
      if (existingPending) {
        throw new ConflictException({
          code: 'AI_DRAFT_PENDING_EXISTS',
          draft_id: existingPending.id,
          message: `作品已有 ${input.kind} 类型的草稿，先处理掉再发起新的`
        });
      }

      const saved = await draftRepo.save(
        draftRepo.create({
          id: randomUUID(),
          work_id: workId,
          kind: input.kind,
          input_scope: input.input_scope,
          input_chapter_id: input.input_chapter_id ?? null,
          status: 'pending',
          raw_payload: input.raw_payload ?? null,
          summary: null,
          error: null,
          task_id: null,
          idempotency_key: input.idempotency_key.trim()
        })
      );
      await this.audit.record(
        authorId, 'character_ai_draft_start', 'character_ai_draft', saved.id,
        { kind: saved.kind, input_scope: saved.input_scope }, workId, manager
      );
      return saved;
    });
  }

  // ──────────────────── 2. 任务完成落库 ────────────────────

  async commitTaskResult(
    authorId: string,
    workId: string,
    draftId: string,
    items: CandidateItemPayload[]
  ): Promise<CharacterAiDraftEntity> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draftRepo = manager.getRepository(CharacterAiDraftEntity);
      const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
      const draft = await draftRepo.findOneBy({ id: draftId, work_id: workId });
      if (!draft) throw new NotFoundException('草稿不存在');
      if (draft.status !== 'pending') {
        throw new ConflictException({
          code: 'AI_DRAFT_INVALID_STATUS',
          message: `草稿状态 ${draft.status} 不可落库`
        });
      }

      if (items.length === 0) {
        draft.status = 'succeeded';
        draft.summary = { empty: true, item_count: 0 };
        const saved = await draftRepo.save(draft);
        await this.audit.record(
          authorId, 'character_ai_draft_commit', 'character_ai_draft', saved.id,
          { empty: true, item_count: 0 }, workId, manager
        );
        return saved;
      }

      const entities = items.map((it, idx) =>
        itemRepo.create({
          id: randomUUID(),
          draft_id: draft.id,
          item_index: idx,
          kind: it.kind,
          payload: it.payload,
          dependencies: it.dependencies ?? [],
          suspected_duplicates: it.suspected_duplicates ?? [],
          status: 'pending',
          resolution: null,
          resolved_entity_id: null,
          resolved_at: null
        })
      );
      await itemRepo.save(entities);

      draft.status = 'succeeded';
      draft.summary = { empty: false, item_count: entities.length };
      const saved = await draftRepo.save(draft);
      await this.audit.record(
        authorId, 'character_ai_draft_commit', 'character_ai_draft', saved.id,
        { item_count: entities.length }, workId, manager
      );
      return saved;
    });
  }

  // ──────────────────── 3. 读取 ────────────────────

  async getDraft(authorId: string, workId: string, draftId: string): Promise<CharacterAiDraftEntity> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const d = await manager.getRepository(CharacterAiDraftEntity).findOneBy({ id: draftId, work_id: workId });
      if (!d) throw new NotFoundException('草稿不存在');
    });
    return this.dataSource.getRepository(CharacterAiDraftEntity).findOneByOrFail({ id: draftId });
  }

  async listItems(authorId: string, workId: string, draftId: string): Promise<CharacterAiCandidateItemEntity[]> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const d = await manager.getRepository(CharacterAiDraftEntity).findOneBy({ id: draftId, work_id: workId });
      if (!d) throw new NotFoundException('草稿不存在');
    });
    return this.dataSource
      .getRepository(CharacterAiCandidateItemEntity)
      .find({ where: { draft_id: draftId }, order: { item_index: 'ASC' } });
  }

  // ──────────────────── 4. 依赖校验 ────────────────────

  private async assertDependenciesSatisfied(
    manager: EntityManager,
    item: CharacterAiCandidateItemEntity
  ): Promise<void> {
    if (item.kind !== 'relation' && item.kind !== 'growth') return;
    if (!item.dependencies.length) return;
    const charItems = await manager
      .getRepository(CharacterAiCandidateItemEntity)
      .find({
        where: {
          draft_id: item.draft_id,
          item_index: In(item.dependencies),
          kind: 'character'
        }
      });
    const unconfirmed = charItems.filter((ci) => ci.status !== 'pending' && ci.status !== 'confirmed' ? false : ci.status !== 'confirmed');
    if (unconfirmed.length) {
      throw new ConflictException({
        code: 'AI_ITEM_DEPENDENCY_NOT_READY',
        item_index: item.item_index,
        unresolved_deps: unconfirmed.map((c) => c.item_index),
        message: '依赖角色条目未确认'
      });
    }
  }

  // ──────────────────── 5. resolveDepCharId ────────────────────

  private async resolveDepCharId(
    manager: EntityManager,
    item: CharacterAiCandidateItemEntity,
    payload: Record<string, unknown>,
    primaryKey: 'source_id' | 'target_id' | 'character_id',
    fallbackDeps: number[]
  ): Promise<string | null> {
    const direct = payload[primaryKey] as string | undefined;
    if (typeof direct === 'string' && direct) return direct;
    if (!fallbackDeps.length) return null;
    const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
    const depItems = await itemRepo.find({
      where: {
        draft_id: item.draft_id,
        kind: 'character',
        item_index: In(fallbackDeps)
      }
    });
    const confirmed = depItems.find((d) => d.status === 'confirmed' && d.resolved_entity_id);
    return confirmed?.resolved_entity_id ?? null;
  }

  // ──────────────────── 6. 条目确认 ────────────────────

  async confirmItem(
    authorId: string,
    workId: string,
    draftId: string,
    itemIndex: number,
    options?: DuplicateResolution | ConfirmItemOptions
  ): Promise<CharacterAiCandidateItemEntity> {
    const opts: ConfirmItemOptions = typeof options === 'string' ? { resolution: options } : (options ?? {});
    const resolution = opts.resolution;
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
      const item = await itemRepo.findOneBy({ draft_id: draftId, item_index: itemIndex });
      if (!item) throw new NotFoundException('候选条目不存在');
      // 幂等：已确认的条目不重复写库，也不重复发图事件
      if (item.status === 'confirmed') return { saved: item, change: emptyGraphChange() };
      if (item.status !== 'pending') {
        throw new ConflictException({ code: 'AI_ITEM_ALREADY_RESOLVED', message: `条目已 ${item.status}` });
      }
      if (item.suspected_duplicates.length > 0 && !resolution) {
        throw new ConflictException({
          code: 'AI_DUPLICATE_RESOLUTION_REQUIRED',
          item_index: itemIndex,
          message: '疑似重复条目必须指定 resolution: create | merge | keep_independent'
        });
      }
      await this.assertDependenciesSatisfied(manager, item);

      // merge 模式：expected_version 校验目标角色版本
      let mergeTargetId: string | undefined;
      if (resolution === 'merge') {
        mergeTargetId =
          opts.targetCharacterId ??
          (typeof item.suspected_duplicates[0]?.['character_id'] === 'string'
            ? (item.suspected_duplicates[0]['character_id'] as string)
            : undefined);
        if (opts.expectedVersion !== undefined) {
          if (!mergeTargetId) {
            throw new ConflictException({ code: 'CHARACTER_VERSION_CONFLICT', current_version: null });
          }
          const target = await manager
            .getRepository(CharacterEntity)
            .createQueryBuilder('c')
            .setLock('pessimistic_write')
            .where('c.id = :id AND c.work_id = :workId', { id: mergeTargetId, workId })
            .getOne();
          if (!target) throw new NotFoundException('合并目标角色不存在');
          if (target.version !== opts.expectedVersion) {
            throw new ConflictException({
              code: 'CHARACTER_VERSION_CONFLICT',
              current_version: target.version
            });
          }
        }
      }

      const change = await this.applyConfirm(authorId, manager, workId, item, resolution, mergeTargetId);
      item.status = 'confirmed';
      item.resolution = resolution ?? null;
      item.resolved_entity_id = change.resolvedId;
      item.resolved_at = new Date();
      const saved = await itemRepo.save(item);
      await this.audit.record(
        authorId, 'character_ai_item_confirm', 'character_ai_candidate_item', saved.id,
        {
          kind: saved.kind,
          resolution,
          resolved_entity_id: item.resolved_entity_id,
          item_index: saved.item_index,
          // 批次 5 T5.1：关系类型回退（原始类型缺失 / 未知）随确认审计留痕
          ...(change.typeFallback ? { type_fallback: change.typeFallback } : {})
        },
        workId, manager
      );
      await this.autoCommitDraftIfReady(manager, draftId);
      return { saved, change };
    });
    // 批次 1 T1.2：事务提交后按实际变更发布图事件（无变更不发）
    await this.publishConfirmEvents(workId, outcome.change);
    return outcome.saved;
  }

  async rejectItem(
    authorId: string,
    workId: string,
    draftId: string,
    itemIndex: number
  ): Promise<CharacterAiCandidateItemEntity> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
      const item = await itemRepo.findOneBy({ draft_id: draftId, item_index: itemIndex });
      if (!item) throw new NotFoundException('候选条目不存在');
      if (item.status === 'rejected') return item;
      if (item.status !== 'pending') {
        throw new ConflictException({ code: 'AI_ITEM_ALREADY_RESOLVED', message: `条目已 ${item.status}` });
      }
      item.status = 'rejected';
      item.resolved_at = new Date();
      const saved = await itemRepo.save(item);
      await this.audit.record(
        authorId, 'character_ai_item_reject', 'character_ai_candidate_item', saved.id,
        { item_index: saved.item_index, kind: saved.kind }, workId, manager
      );
      await this.autoCommitDraftIfReady(manager, draftId);
      return saved;
    });
  }

  // ──────────────────── 7. 应用确认 ────────────────────

  private async applyConfirm(
    authorId: string,
    manager: EntityManager,
    workId: string,
    item: CharacterAiCandidateItemEntity,
    resolution?: DuplicateResolution,
    mergeTargetId?: string
  ): Promise<ConfirmGraphChange> {
    switch (item.kind) {
      case 'character':
        return this.confirmCharacterItem(authorId, manager, workId, item, resolution, mergeTargetId);
      case 'relation':
        return this.confirmRelationItem(manager, workId, item);
      case 'growth':
        return this.confirmGrowthItem(manager, workId, item);
      default:
        return emptyGraphChange();
    }
  }

  /**
   * 批次 1 T1.2：发布确认链路产生的图事件。
   * - 新建或被补齐字段的角色 → node_upsert
   * - 本次新建的关系 → edge_upsert（character_id = 关系源角色，与关系服务同口径）
   */
  private async publishConfirmEvents(workId: string, change: ConfirmGraphChange): Promise<void> {
    if (change.characterId) {
      await this.graphEvents?.publish({
        workId,
        type: 'node_upsert',
        characterId: change.characterId,
        source: 'character',
        reason: 'character_ai_confirmed'
      });
    }
    if (change.relationId && change.relationSourceId) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_upsert',
        characterId: change.relationSourceId,
        relationId: change.relationId,
        source: 'relation',
        reason: 'relation_ai_confirmed'
      });
    }
  }

  private async confirmCharacterItem(
    authorId: string,
    manager: EntityManager,
    workId: string,
    item: CharacterAiCandidateItemEntity,
    resolution?: DuplicateResolution,
    mergeTargetId?: string
  ): Promise<ConfirmGraphChange> {
    const payload = item.payload as Record<string, unknown>;
    const charRepo = manager.getRepository(CharacterEntity);

    // merge：只填空字段；目标优先显式 targetCharacterId，否则首个疑似重复
    if (resolution === 'merge' && (mergeTargetId || item.suspected_duplicates.length)) {
      const targetId =
        mergeTargetId ??
        (item.suspected_duplicates[0]!['character_id'] as string);
      const target = await charRepo.findOneByOrFail({ id: targetId, work_id: workId });
      // §6.4/T05：先用 resolver 取有效值（覆盖 > 全局 > 现有列），
      // 不能直接用 target[f] 现有列判断空值（全局已提供有效值时会误填列、违反 R0-3）。
      const resolutions = await this.profileResolver.resolve(
        authorId, workId, [target], undefined, manager
      );
      const mergedView = resolutions.get(target.id)?.merged as Record<string, unknown> | undefined;
      const linked = resolutions.get(target.id)?.profile_source.mode === 'linked';
      const entityFields = target as unknown as Record<string, unknown>;
      const effective = (f: string): unknown =>
        mergedView !== undefined && Object.prototype.hasOwnProperty.call(mergedView, f)
          ? mergedView[f]
          : entityFields[f];
      const isEmpty = (v: unknown): boolean => v === null || v === '' || v === undefined;

      if (linked) {
        // linked：写覆盖层，不写现有列（R0-3 禁双写）；name 不参与 merge（§4.4）。
        // 开关关闭时 resolver 返回空 Map → linked=false → 走下方现状写列分支。
        const current: Record<string, unknown> =
          typeof target.profile_overrides === 'object' &&
          target.profile_overrides !== null &&
          !Array.isArray(target.profile_overrides)
            ? { ...(target.profile_overrides as Record<string, unknown>) }
            : {};
        let changed = false;
        for (const f of AUTHOR_SET_FIELDS) {
          if (f === 'name') continue;
          const val = payload[f];
          if (val !== undefined && val !== null && isEmpty(effective(f))) {
            current[f] = val;
            changed = true;
          }
        }
        if (
          typeof payload.personality === 'string' &&
          payload.personality &&
          isEmpty(effective('personality'))
        ) {
          current['personality'] = payload.personality;
          changed = true;
        }
        if (
          typeof payload.experience === 'string' &&
          payload.experience &&
          isEmpty(effective('experience'))
        ) {
          current['experience'] = payload.experience;
          changed = true;
        }
        if (changed) {
          // jsonb：读对象 → 改 → 整体赋值（原地变异不触发 TypeORM 变更检测）
          target.profile_overrides = current;
          target.version = target.version + 1;
        }
        const saved = await charRepo.save(target);
        return { ...emptyGraphChange(), resolvedId: saved.id, characterId: changed ? saved.id : null };
      }

      // detached / 开关关闭：写现有列；空值判断用 effective（此时 effective 即列值，行为与现状一致）
      let changed = false;
      for (const f of AUTHOR_SET_FIELDS) {
        const val = payload[f];
        const cur = effective(f);
        if (val !== undefined && val !== null && isEmpty(cur)) {
          entityFields[f] = val;
          changed = true;
        }
      }
      if (
        typeof payload.personality === 'string' &&
        payload.personality &&
        isEmpty(effective('personality'))
      ) {
        target.personality = payload.personality;
        changed = true;
      }
      if (
        typeof payload.experience === 'string' &&
        payload.experience &&
        isEmpty(effective('experience'))
      ) {
        target.experience = payload.experience;
        changed = true;
      }
      if (changed) target.version = target.version + 1;
      const saved = await charRepo.save(target);
      return { ...emptyGraphChange(), resolvedId: saved.id, characterId: changed ? saved.id : null };
    }

    // create / keep_independent：新建
    const name = (payload.name as string ?? '').trim();
    if (!name) throw new BadRequestException('character 候选缺失 name');
    const saved = await charRepo.save(
      charRepo.create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: normalizeName(name),
        identity: (payload.identity as string | null) ?? null,
        age: (payload.age as number | null) ?? null,
        gender: (payload.gender as string | null) ?? null,
        personality: (payload.personality as string) ?? '',
        experience: (payload.experience as string) ?? '',
        country_region: (payload.country_region as string | null) ?? null,
        faith: (payload.faith as string | null) ?? null,
        faction: (payload.faction as string | null) ?? null,
        race: (payload.race as string | null) ?? null,
        occupation: (payload.occupation as string | null) ?? null,
        age_band: (payload.age_band as string | null) ?? null,
        attributes: Array.isArray(payload.attributes) ? (payload.attributes as never[]) : [],
        avatar_asset_id: null,
        status: 'active',
        merged_into_id: null,
        archived_at: null,
        archived_by: null,
        origin: 'ai',
        version: 1
      })
    );
    // 批次 1 T1.1：确认新建的角色在同一事务内进入默认视图
    await this.views?.addDefaultViewMembers(manager, workId, [saved.id]);
    return { ...emptyGraphChange(), resolvedId: saved.id, characterId: saved.id };
  }

  private async confirmRelationItem(
    manager: EntityManager,
    workId: string,
    item: CharacterAiCandidateItemEntity
  ): Promise<ConfirmGraphChange> {
    const payload = item.payload as Record<string, unknown>;
    const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
    const relRepo = manager.getRepository(CharacterRelationEntity);

    const sourceId = await this.resolveDepCharId(manager, item, payload, 'source_id', item.dependencies);
    const targetId = await this.resolveDepCharId(manager, item, payload, 'target_id', item.dependencies);
    if (!sourceId || !targetId) return emptyGraphChange();
    if (sourceId === targetId) return emptyGraphChange();

    const rawType =
      typeof payload.type_code === 'string' && payload.type_code.trim()
        ? payload.type_code.trim()
        : null;
    // 批次 3 T3.4 / T3.6（D-3=A、D-4=A）：停用类型不参与新建边，也不作为回退目标；
    // 回退只在启用类型内按 sort_order 取首个，与 CharacterMapTaskHandler 同口径。
    const enabledTypes = await typeRepo.find({
      where: { work_id: workId, is_disabled: false },
      order: { sort_order: 'ASC' }
    });
    let chosen = rawType ? enabledTypes.find((t) => t.code === rawType) : undefined;
    let disabledHit = false;
    if (rawType && !chosen) {
      disabledHit = (await typeRepo.findOneBy({ work_id: workId, code: rawType, is_disabled: true })) !== null;
    }
    let typeFallback: ConfirmGraphChange['typeFallback'];
    if (!chosen) {
      const fallback = enabledTypes[0];
      if (!fallback) {
        // 没有任何可用类型：跳过该边（不建边），把跳过原因写入确认审计
        return {
          ...emptyGraphChange(),
          typeFallback: { reason: 'no_available_type', raw_type: rawType, fallback_type_code: null }
        };
      }
      chosen = fallback;
      typeFallback = {
        reason: rawType ? (disabledHit ? 'disabled' : 'unknown') : 'missing',
        raw_type: rawType,
        fallback_type_code: fallback.code
      };
    }
    const typeId = chosen.id;
    const directed = chosen.directed;

    const label = (payload.label as string | undefined) ?? '关联';
    const pair_key = computePairKey(sourceId, targetId);
    const existing = await relRepo.findOneBy({ work_id: workId, pair_key, type_id: typeId });
    // 命中去重：关系已存在，不重复发 edge_upsert
    if (existing) return { ...emptyGraphChange(), resolvedId: existing.id };

    const color = await this.nextRelationColor(manager, workId);
    const saved = await relRepo.save(
      relRepo.create({
        id: randomUUID(),
        work_id: workId,
        source_id: sourceId,
        target_id: targetId,
        type_id: typeId,
        directed,
        pair_key,
        label,
        reverse_label: null,
        color,
        line_style: 'solid',
        tag: label,
        origin: 'ai'
      })
    );
    return {
      resolvedId: saved.id,
      characterId: null,
      relationId: saved.id,
      relationSourceId: sourceId,
      ...(typeFallback ? { typeFallback } : {})
    };
  }

  private async confirmGrowthItem(
    manager: EntityManager,
    workId: string,
    item: CharacterAiCandidateItemEntity
  ): Promise<ConfirmGraphChange> {
    const payload = item.payload as Record<string, unknown>;
    const charId = await this.resolveDepCharId(manager, item, payload, 'character_id', item.dependencies);
    if (!charId) return emptyGraphChange();
    const title = (payload.title as string ?? '').trim();
    if (!title) throw new BadRequestException('growth 候选缺失 title');
    const repo = manager.getRepository(CharacterGrowthEventEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        character_id: charId,
        title,
        content: (payload.content as string) ?? '',
        event_time: (payload.event_time as string | null) ?? null,
        plot_node_id: null,
        plot_node_title: null,
        chapter_id: null,
        status: 'active',
        archived_at: null,
        origin: 'ai'
      })
    );
    // 成长事件不是版图节点，不发布图事件
    return { ...emptyGraphChange(), resolvedId: saved.id };
  }

  // ──────────────────── 8. 自动 committed ────────────────────

  private async autoCommitDraftIfReady(manager: EntityManager, draftId: string): Promise<void> {
    const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
    const items = await itemRepo.find({ where: { draft_id: draftId } });
    if (!items.length) return;
    if (items.some((i) => i.status === 'pending')) return;
    const draftRepo = manager.getRepository(CharacterAiDraftEntity);
    const draft = await draftRepo.findOneBy({ id: draftId });
    if (!draft || draft.status !== 'succeeded') return;
    draft.status = 'committed';
    await draftRepo.save(draft);
  }

  // ──────────────────── 9. 丢弃 ────────────────────

  async discardDraft(
    authorId: string,
    workId: string,
    draftId: string
  ): Promise<CharacterAiDraftEntity> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draftRepo = manager.getRepository(CharacterAiDraftEntity);
      const itemRepo = manager.getRepository(CharacterAiCandidateItemEntity);
      const draft = await draftRepo.findOneBy({ id: draftId, work_id: workId });
      if (!draft) throw new NotFoundException('草稿不存在');
      if (draft.status === 'discarded') return draft; // 幂等
      if (draft.status === 'committed') {
        throw new ConflictException({ code: 'AI_DRAFT_ALREADY_COMMITTED', message: '草稿已提交不可丢弃' });
      }
      draft.status = 'discarded';
      const saved = await draftRepo.save(draft);
      await itemRepo
        .createQueryBuilder()
        .update({ status: 'skipped' })
        .where('draft_id = :id AND status = :status', { id: saved.id, status: 'pending' })
        .execute();
      await this.audit.record(
        authorId, 'character_ai_draft_discard', 'character_ai_draft', saved.id,
        { kind: saved.kind }, workId, manager
      );
      return saved;
    });
  }

  // ──────────────────── 10. 草稿列表（游标分页） ────────────────────

  async listDrafts(
    authorId: string,
    workId: string,
    query: ListDraftsQuery = {}
  ): Promise<{ items: Record<string, unknown>[]; next_cursor: string | null }> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
    });
    const limit = query.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit 必须为 1~100 的整数');
    }
    const offset = query.cursor ? Number(query.cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new BadRequestException('cursor 非法');
    }
    const repo = this.dataSource.getRepository(CharacterAiDraftEntity);
    const [rows, total] = await repo.findAndCount({
      where: { work_id: workId },
      order: { created_at: 'DESC', id: 'DESC' },
      skip: offset,
      take: limit
    });
    return {
      items: rows.map(mapDraft),
      next_cursor: offset + limit < total ? String(offset + limit) : null
    };
  }

  // ──────────────────── 11. 任务绑定 / 失败 ────────────────────

  async linkTask(
    draftId: string,
    taskId: string,
    actor?: { authorId: string; workId: string }
  ): Promise<CharacterAiDraftEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(CharacterAiDraftEntity);
      const draft = await repo.findOneBy({ id: draftId });
      if (!draft) throw new NotFoundException('草稿不存在');
      if (actor) await this.assertOwnedWork(manager, actor.authorId, actor.workId);
      draft.task_id = taskId;
      const saved = await repo.save(draft);
      if (actor) {
        await this.audit.record(
          actor.authorId, 'character_ai_draft_link_task', 'character_ai_draft', saved.id,
          { task_id: taskId }, actor.workId, manager
        );
      }
      return saved;
    });
  }

  async markFailed(
    draftId: string,
    error: Record<string, unknown>,
    actor?: { authorId: string; workId: string }
  ): Promise<CharacterAiDraftEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(CharacterAiDraftEntity);
      const draft = await repo.findOneBy({ id: draftId });
      if (!draft) throw new NotFoundException('草稿不存在');
      if (actor) await this.assertOwnedWork(manager, actor.authorId, actor.workId);
      if (draft.status !== 'pending') return draft;
      draft.status = 'failed';
      draft.error = error;
      const saved = await repo.save(draft);
      if (actor) {
        await this.audit.record(
          actor.authorId, 'character_ai_draft_failed', 'character_ai_draft', saved.id,
          { error }, actor.workId, manager
        );
      }
      return saved;
    });
  }

  // ──────────────────── 12. 批量确认（先全量预校验，再逐条执行） ────────────────────

  async confirmBatch(
    authorId: string,
    workId: string,
    draftId: string,
    itemIds: string[],
    resolutions?: Array<{ item_id: string; action: DuplicateResolution; target_character_id?: string }>
  ): Promise<{ items: Record<string, unknown>[]; confirmed: number }> {
    const ids = Array.from(new Set(itemIds));
    if (ids.length === 0) throw new BadRequestException('item_ids 不能为空');

    // 预校验：全部属于该草稿，且 pending/confirmed
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draft = await manager
        .getRepository(CharacterAiDraftEntity)
        .findOneBy({ id: draftId, work_id: workId });
      if (!draft) throw new NotFoundException('草稿不存在');
      const items = await manager
        .getRepository(CharacterAiCandidateItemEntity)
        .find({ where: { draft_id: draftId, id: In(ids) } });
      if (items.length !== ids.length) throw new NotFoundException('候选条目不存在');
      const invalid = items.filter((i) => i.status !== 'pending' && i.status !== 'confirmed');
      if (invalid.length > 0) {
        throw new ConflictException({
          code: 'AI_ITEM_ALREADY_RESOLVED',
          item_ids: invalid.map((i) => i.id)
        });
      }
    });

    const resolutionMap = new Map((resolutions ?? []).map((r) => [r.item_id, r]));
    const results: CharacterAiCandidateItemEntity[] = [];
    for (const id of ids) {
      const item = await this.dataSource
        .getRepository(CharacterAiCandidateItemEntity)
        .findOneBy({ id, draft_id: draftId });
      if (!item) throw new NotFoundException('候选条目不存在');
      const resolution = resolutionMap.get(id);
      const options: ConfirmItemOptions = {
        ...(resolution ? { resolution: resolution.action } : {}),
        ...(resolution?.target_character_id
          ? { targetCharacterId: resolution.target_character_id }
          : {})
      };
      results.push(await this.confirmItem(authorId, workId, draftId, item.item_index, options));
    }
    return {
      items: results.map(mapItem),
      confirmed: results.filter((i) => i.status === 'confirmed').length
    };
  }
}
