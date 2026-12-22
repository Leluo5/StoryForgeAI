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
import { CharacterEntity } from '../database/character.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import type { RelationLineStyle, RelationOrigin } from '../database/character-enums';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { computePairKey } from './character-candidate.normalize';

// F2 §5.3：关系颜色按类型顺序轮转；调色板 8 色
export const RELATION_COLOR_PALETTE = [
  '#FF6B6B',
  '#4ECDC4',
  '#45B7D1',
  '#96CEB4',
  '#FFEAA7',
  '#DDA0DD',
  '#98D8C8',
  '#F7DC6F'
] as const;

export interface RelationTypeInput {
  label: string;
  group_key: string;
  group_label: string;
  directed: boolean;
  reverse_label?: string | null;
  is_disabled?: boolean;
  sort_order?: number;
}

export interface RelationInput {
  source_id: string;
  target_id: string;
  type_id: string;
  label: string;
  reverse_label?: string | null;
  color?: string;
  line_style?: RelationLineStyle;
  tag?: string;
  origin?: RelationOrigin;
}

export interface RelationCreateResult {
  created: boolean;
  id: string;
}

/** RA-4 T06 时序关系写入入参：source 由路径 characterId 指定，target 来自 body */
export interface TemporalRelationInput {
  target_id: string;
  type_id: string;
  label?: string;
  reverse_label?: string | null;
  color?: string;
  line_style?: RelationLineStyle;
  tag?: string;
  origin?: RelationOrigin;
  valid_from_position?: number | null;
  valid_to_position?: number | null;
  change_reason?: string;
}

// ──────────────────── 关系类型服务 ────────────────────

@Injectable()
export class CharacterRelationTypeService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    /** P1-10：关系类型变化影响整图边渲染（edge_rebuild）；缺省注入时不发布 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  async list(authorId: string, workId: string): Promise<CharacterRelationTypeEntity[]> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    return this.dataSource
      .getRepository(CharacterRelationTypeEntity)
      .find({ where: { work_id: workId }, order: { sort_order: 'ASC', created_at: 'ASC' } });
  }

  async create(authorId: string, workId: string, input: RelationTypeInput): Promise<CharacterRelationTypeEntity> {
    if (!input.label.trim()) throw new BadRequestException('label 不能为空');
    if (!input.group_key.trim() || !input.group_label.trim()) throw new BadRequestException('group_key/group_label 必填');
    if (!input.directed) {
      // DB CHECK：无方向类型 reverse_label 必须为空
      if (input.reverse_label && input.reverse_label.trim()) {
        throw new BadRequestException('无方向类型 reverse_label 必须为空');
      }
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationTypeEntity);
      const entity = repo.create({
        id: randomUUID(),
        work_id: workId,
        code: `custom_${Date.now().toString(36)}`,
        label: input.label.trim(),
        group_key: input.group_key.trim(),
        group_label: input.group_label.trim(),
        directed: input.directed,
        reverse_label: input.directed ? (input.reverse_label?.trim() ?? null) : null,
        is_builtin: false,
        is_disabled: false,
        sort_order: input.sort_order ?? 100
      });
      const created = await repo.save(entity);
      await this.audit.record(
        authorId,
        'relation_type_create',
        'relation_type',
        created.id,
        { label: created.label, group_key: created.group_key, directed: created.directed },
        workId,
        manager
      );
      return created;
    });
    // P1-10：新增关系类型 → 版图边渲染整体重算（edge_rebuild）
    await this.graphEvents?.publish({
      workId,
      type: 'edge_rebuild',
      source: 'relation_type',
      reason: 'relation_type_created'
    });
    return saved;
  }

  async update(
    authorId: string,
    workId: string,
    typeId: string,
    input: Partial<RelationTypeInput>
  ): Promise<CharacterRelationTypeEntity> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationTypeEntity);
      const type = await repo.findOneBy({ id: typeId, work_id: workId });
      if (!type) throw new NotFoundException('关系类型不存在');

      // 不允许修改 directed / reverse_label 影响已有实例——
      // 因为已有实例保存了 directed 快照
      if (input.directed !== undefined && input.directed !== type.directed) {
        const refCount = await manager
          .getRepository(CharacterRelationEntity)
          .count({ where: { type_id: type.id } });
        if (refCount > 0) {
          throw new ConflictException({ code: 'RELATION_TYPE_HAS_INSTANCES', message: '类型已有实例，禁止修改方向' });
        }
      }

      // P1-10：仅类型渲染字段变化才推（无变更不推）
      const before = [
        type.label,
        type.group_key,
        type.group_label,
        String(type.sort_order),
        type.directed ? '1' : '0',
        type.reverse_label ?? ''
      ].join('\u001f');

      // 内置类型允许改名/改 group/停用，但不允许删
      if (input.label !== undefined) type.label = input.label.trim();
      if (input.group_key !== undefined) type.group_key = input.group_key.trim();
      if (input.group_label !== undefined) type.group_label = input.group_label.trim();
      if (input.sort_order !== undefined) type.sort_order = input.sort_order;
      if (input.directed !== undefined) type.directed = input.directed;
      // 批次 3：停用 / 恢复只影响“能否用于新建关系”，不改既有关系的渲染，故不触发 edge_rebuild
      if (input.is_disabled !== undefined) type.is_disabled = input.is_disabled;
      if (input.reverse_label !== undefined) {
        if (!type.directed && input.reverse_label?.trim()) {
          throw new BadRequestException('无方向类型 reverse_label 必须为空');
        }
        type.reverse_label = input.reverse_label?.trim() ?? null;
      }
      const saved = await repo.save(type);
      await this.audit.record(
        authorId,
        'relation_type_update',
        'relation_type',
        saved.id,
        { label: saved.label, directed: saved.directed, is_disabled: saved.is_disabled },
        workId,
        manager
      );
      const after = [
        saved.label,
        saved.group_key,
        saved.group_label,
        String(saved.sort_order),
        saved.directed ? '1' : '0',
        saved.reverse_label ?? ''
      ].join('\u001f');
      return { saved, changed: before !== after };
    });
    if (outcome.changed) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_rebuild',
        source: 'relation_type',
        reason: 'relation_type_updated'
      });
    }
    return outcome.saved;
  }

  async delete(authorId: string, workId: string, typeId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationTypeEntity);
      const type = await repo.findOneBy({ id: typeId, work_id: workId });
      if (!type) throw new NotFoundException('关系类型不存在');
      if (type.is_builtin) {
        throw new ConflictException({ code: 'RELATION_TYPE_BUILTIN', message: '内置类型不可删除' });
      }
      const refCount = await manager
        .getRepository(CharacterRelationEntity)
        .count({ where: { type_id: type.id } });
      if (refCount > 0) {
        throw new ConflictException({ code: 'RELATION_TYPE_HAS_INSTANCES', message: '类型已被引用，禁止删除' });
      }
      await repo.delete({ id: type.id });
      await this.audit.record(
        authorId,
        'relation_type_delete',
        'relation_type',
        type.id,
        { label: type.label },
        workId,
        manager
      );
    });
    // P1-10：删除关系类型 → 版图边渲染整体重算
    await this.graphEvents?.publish({
      workId,
      type: 'edge_rebuild',
      source: 'relation_type',
      reason: 'relation_type_deleted'
    });
  }
}

// ──────────────────── 关系实例服务 ────────────────────

@Injectable()
export class CharacterRelationService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CharacterRelationTypeService) private readonly types: CharacterRelationTypeService,
    /** 批次 4（敏感）：CHARACTER_TEMPORAL_RELATIONS 运行态判定；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null,
    /** P1-10：关系实例变化发布 edge_upsert；缺省注入时不发布 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null
  ) {}

  /** 批次 4：开关只决定区间写入与按章过滤，不改关系本身的读写语义 */
  private async temporalEnabled(authorId: string, workId: string): Promise<boolean> {
    if (!this.runtimeFlags) return env.CHARACTER_TEMPORAL_RELATIONS;
    return this.runtimeFlags.isEnabled('CHARACTER_TEMPORAL_RELATIONS', { authorId, workId });
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  async list(authorId: string, workId: string): Promise<CharacterRelationEntity[]> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    return this.dataSource
      .getRepository(CharacterRelationEntity)
      .find({ where: { work_id: workId }, order: { created_at: 'ASC' } });
  }

  /** 创建关系实例；UNIQUE (work_id, pair_key, type_id) 冲突返回既有 id（created=false） */
  async create(
    authorId: string,
    workId: string,
    input: RelationInput
  ): Promise<RelationCreateResult> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      if (input.source_id === input.target_id) {
        throw new BadRequestException({ code: 'RELATION_SELF', message: '不能与自己建立关系' });
      }

      const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
      const type = await typeRepo.findOneBy({ id: input.type_id, work_id: workId });
      if (!type) throw new NotFoundException('关系类型不存在');
      // 批次 3 T3.3：停用类型不可用于新建关系；既有关系仍可读、可编辑、可删除
      if (type.is_disabled) {
        throw new ConflictException({ code: 'RELATION_TYPE_DISABLED', message: '关系类型已停用，不能用于新建关系' });
      }

      // 方向快照：读取时的 type.directed
      const directed = type.directed;

      const charRepo = manager.getRepository(CharacterEntity);
      const chars = await charRepo.find({
        where: { id: In([input.source_id, input.target_id]), work_id: workId }
      });
      if (chars.length !== 2) throw new NotFoundException('角色不存在或跨作品');
      const archived = chars.filter((c) => c.status !== 'active');
      if (archived.length > 0) {
        throw new ConflictException({ code: 'CHARACTER_NOT_WRITABLE', message: '归档/合并角色不可新增关系' });
      }

      // 无方向关系 reverse_label 必须为空
      if (!directed && input.reverse_label && input.reverse_label.trim()) {
        throw new BadRequestException('无方向关系 reverse_label 必须为空');
      }

      const pairKey = computePairKey(input.source_id, input.target_id);
      const repo = manager.getRepository(CharacterRelationEntity);

      // 调色板轮转：同 work 同 type 下已存在的颜色数模 8
      const paletteIndex = (await repo.count({ where: { work_id: workId, type_id: type.id } })) % RELATION_COLOR_PALETTE.length;
      const color = input.color?.trim() || RELATION_COLOR_PALETTE[paletteIndex]!;

      const label = input.label.trim();
      const existing = await repo.findOneBy({ work_id: workId, pair_key: pairKey, type_id: type.id });
      if (existing) {
        return { created: false, id: existing.id };
      }

      const entity = repo.create({
        id: randomUUID(),
        work_id: workId,
        source_id: input.source_id,
        target_id: input.target_id,
        type_id: type.id,
        directed,
        pair_key: pairKey,
        label,
        reverse_label: directed ? (input.reverse_label?.trim() ?? null) : null,
        color,
        line_style: input.line_style ?? 'solid',
        tag: input.tag?.trim() || label,
        origin: input.origin ?? 'manual'
      });
      const saved = await repo.save(entity);
      await this.audit.record(
        authorId,
        'relation_create',
        'character_relation',
        saved.id,
        { type_code: type.code, directed, pair_key: pairKey, label },
        workId,
        manager
      );
      return { created: true, id: saved.id };
    });
    // P1-10：新建边 → 源角色出边重算（重复创建 created=false 不推）
    if (outcome.created) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_upsert',
        characterId: input.source_id,
        relationId: outcome.id,
        source: 'relation',
        reason: 'relation_created'
      });
    }
    return outcome;
  }

  async update(
    authorId: string,
    workId: string,
    relationId: string,
    input: Partial<RelationInput>
  ): Promise<CharacterRelationEntity> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationEntity);
      const rel = await repo.findOneBy({ id: relationId, work_id: workId });
      if (!rel) throw new NotFoundException('关系不存在');

      // P1-10：写入前快照（无可见变更不推）
      const before = [rel.label, rel.color, rel.line_style, rel.tag, rel.reverse_label ?? ''].join('\u001f');

      if (input.label !== undefined) rel.label = input.label.trim();
      if (input.color !== undefined) rel.color = input.color.trim();
      if (input.line_style !== undefined) rel.line_style = input.line_style;
      if (input.tag !== undefined) rel.tag = input.tag.trim();
      // directed / pair_key / type_id / source_id / target_id 不可改（方向快照一旦落下不改）
      // reverse_label 仅 directed 关系可改
      if (input.reverse_label !== undefined) {
        if (!rel.directed && input.reverse_label?.trim()) {
          throw new BadRequestException('无方向关系 reverse_label 必须为空');
        }
        rel.reverse_label = input.reverse_label?.trim() ?? null;
      }
      const saved = await repo.save(rel);
      await this.audit.record(
        authorId,
        'relation_update',
        'character_relation',
        saved.id,
        { label: saved.label },
        workId,
        manager
      );
      const after = [saved.label, saved.color, saved.line_style, saved.tag, saved.reverse_label ?? ''].join('\u001f');
      return { saved, changed: before !== after };
    });
    if (outcome.changed) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_upsert',
        characterId: outcome.saved.source_id,
        relationId: outcome.saved.id,
        source: 'relation',
        reason: 'relation_updated'
      });
    }
    return outcome.saved;
  }

  async delete(authorId: string, workId: string, relationId: string): Promise<void> {
    let sourceId: string | null = null;
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationEntity);
      const rel = await repo.findOneBy({ id: relationId, work_id: workId });
      if (!rel) throw new NotFoundException('关系不存在');
      sourceId = rel.source_id;
      await repo.delete({ id: relationId });
      await this.audit.record(
        authorId,
        'relation_delete',
        'character_relation',
        rel.id,
        { pair_key: rel.pair_key },
        workId,
        manager
      );
    });
    // P1-10：删边按「源角色出边重算」处理（与 edge_upsert 语义一致）
    await this.graphEvents?.publish({
      workId,
      type: 'edge_upsert',
      ...(sourceId ? { characterId: sourceId } : {}),
      relationId,
      source: 'relation',
      reason: 'relation_deleted'
    });
  }

  // ──────────────────── RA-4 T06 关系时序 ────────────────────
  // 技术方案 §3.2：valid_from 空 = 开篇（position 1），valid_to 空 = 当前（上界无穷）。
  // 写入前应用层校验区间重叠并返回 409（附既有记录 id 与区间）；DB 排他约束兜底（23P01）。
  // 开关关闭（CHARACTER_TEMPORAL_RELATIONS=false）时忽略区间：不校验、读走全书视图。

  /** 区间归一化：from 缺省 1（开篇）；to 为空表示当前（上界无穷） */
  private static normalizePositions(
    validFrom?: number | null,
    validTo?: number | null
  ): { from: number; to: number | null } {
    return { from: validFrom ?? 1, to: validTo ?? null };
  }

  /** int4range 字面量：to 为空 → 上界无穷 [from,∞) */
  private static rangeLiteral(from: number, to: number | null): string {
    return to === null ? `[${from},)` : `[${from},${to})`;
  }

  /** 应用层区间重叠校验：同一对角色同一类型下有效区间不得相交 */
  private async assertNoOverlap(
    manager: EntityManager,
    workId: string,
    pairKey: string,
    typeId: string,
    range: string,
    ignoreId?: string
  ): Promise<void> {
    const conflicts = (await manager.query(
      `SELECT id, valid_range::text AS range
         FROM character_relations
        WHERE work_id = $1 AND pair_key = $2 AND type_id = $3
          AND valid_range IS NOT NULL
          AND valid_range && $4::int4range
          AND ($5::uuid IS NULL OR id <> $5::uuid)
        ORDER BY id`,
      [workId, pairKey, typeId, range, ignoreId ?? null]
    )) as Array<{ id: string; range: string }>;
    if (conflicts.length > 0) {
      throw new ConflictException({
        code: 'RELATION_RANGE_OVERLAP',
        message: '关系生效区间与既有记录重叠',
        // 全局异常过滤器在存在 details 时只透出 details，故业务码同时放进 details 便于客户端判定
        details: { code: 'RELATION_RANGE_OVERLAP', conflicts }
      });
    }
  }

  /** 新建时序关系：同对同类型允许按区间多条，冲突按区间是否相交判定 */
  async createTemporal(
    authorId: string,
    workId: string,
    characterId: string,
    input: TemporalRelationInput
  ): Promise<{ created: boolean; id: string }> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      if (characterId === input.target_id) {
        throw new BadRequestException({ code: 'RELATION_SELF', message: '不能与自己建立关系' });
      }

      const chars = await manager.getRepository(CharacterEntity).find({
        where: { id: In([characterId, input.target_id]), work_id: workId }
      });
      if (chars.length !== 2) throw new NotFoundException('角色不存在或跨作品');
      if (chars.some((character) => character.status !== 'active')) {
        throw new ConflictException({ code: 'CHARACTER_NOT_WRITABLE', message: '归档/合并角色不可新增关系' });
      }

      const type = await manager
        .getRepository(CharacterRelationTypeEntity)
        .findOneBy({ id: input.type_id, work_id: workId });
      if (!type) throw new NotFoundException('关系类型不存在');
      // 批次 3 T3.3：时序关系同口径，停用类型不可用于新建关系
      if (type.is_disabled) {
        throw new ConflictException({ code: 'RELATION_TYPE_DISABLED', message: '关系类型已停用，不能用于新建关系' });
      }

      const enabled = await this.temporalEnabled(authorId, workId);
      const pairKey = computePairKey(characterId, input.target_id);
      const { from, to } = CharacterRelationService.normalizePositions(
        input.valid_from_position,
        input.valid_to_position
      );
      const range = CharacterRelationService.rangeLiteral(from, to);

      if (enabled) await this.assertNoOverlap(manager, workId, pairKey, type.id, range);

      const repo = manager.getRepository(CharacterRelationEntity);
      const paletteIndex =
        (await repo.count({ where: { work_id: workId, type_id: type.id } })) %
        RELATION_COLOR_PALETTE.length;
      const label = input.label?.trim() || type.label;
      const directed = type.directed;

      const entity = repo.create({
        id: randomUUID(),
        work_id: workId,
        source_id: characterId,
        target_id: input.target_id,
        type_id: type.id,
        directed,
        pair_key: pairKey,
        label,
        reverse_label: directed ? (input.reverse_label?.trim() ?? null) : null,
        color: input.color?.trim() || RELATION_COLOR_PALETTE[paletteIndex]!,
        line_style: input.line_style ?? 'solid',
        tag: input.tag?.trim() || label,
        origin: input.origin ?? 'manual',
        valid_from_position: enabled ? from : null,
        valid_to_position: enabled ? to : null,
        change_reason: input.change_reason?.trim() || null
      });

      let saved: CharacterRelationEntity;
      try {
        saved = await repo.save(entity);
      } catch (error) {
        if ((error as { code?: string })?.code === '23P01') {
          throw new ConflictException({
            code: 'RELATION_RANGE_OVERLAP',
            message: '关系生效区间与既有记录重叠'
          });
        }
        throw error;
      }
      if (enabled) {
        await manager.query('UPDATE character_relations SET valid_range = $2::int4range WHERE id = $1', [
          saved.id,
          range
        ]);
      }
      await this.audit.record(
        authorId,
        'relation_create',
        'character_relation',
        saved.id,
        {
          type_code: type.code,
          directed,
          pair_key: pairKey,
          label,
          valid_range: enabled ? range : null
        },
        workId,
        manager
      );
      return { created: true, id: saved.id };
    });
    // P1-10：时序关系新增同样进入版图（作品级 edge_upsert）
    await this.graphEvents?.publish({
      workId,
      type: 'edge_upsert',
      characterId,
      relationId: outcome.id,
      source: 'relation',
      reason: 'relation_created'
    });
    return outcome;
  }

  /**
   * 关系查询：传 chapterId 时按 valid_range @> position 过滤（当前章节视图），
   * 不传或开关关闭时返回全书视图（忽略区间）。
   */
  async listTemporal(
    authorId: string,
    workId: string,
    characterId: string,
    chapterId?: string
  ): Promise<CharacterRelationEntity[]> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    // 跨作品 / 角色不存在 → 404（与 T08 跨作品门禁口径一致）
    const character = await manager
      .getRepository(CharacterEntity)
      .findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在或跨作品');
    const rows = await manager.getRepository(CharacterRelationEntity).find({
      where: [
        { work_id: workId, source_id: characterId },
        { work_id: workId, target_id: characterId }
      ],
      order: { created_at: 'ASC' }
    });

    if (!chapterId || !(await this.temporalEnabled(authorId, workId))) return rows;

    const chapter = await manager
      .getRepository(ChapterEntity)
      .findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在或不属于该作品');

    const effective = (await manager.query(
      `SELECT id FROM character_relations
        WHERE work_id = $1 AND (source_id = $2 OR target_id = $2)
          AND (valid_range IS NULL OR valid_range @> $3::int4)`,
      [workId, characterId, chapter.position]
    )) as Array<{ id: string }>;
    const activeIds = new Set(effective.map((row) => row.id));
    return rows.filter((row) => activeIds.has(row.id));
  }

  /** 区间修正：结束/调整区间，改称谓等仍走既有 PATCH relations/:relationId */
  async patchTemporal(
    authorId: string,
    workId: string,
    characterId: string,
    relationId: string,
    input: { valid_to_position?: number | null; change_reason?: string }
  ): Promise<CharacterRelationEntity> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterRelationEntity);
      const rel = await repo.findOneBy({ id: relationId, work_id: workId });
      if (!rel || (rel.source_id !== characterId && rel.target_id !== characterId)) {
        throw new NotFoundException('关系不存在');
      }
      const rangeChanged = input.valid_to_position !== undefined;

      if (input.change_reason !== undefined) rel.change_reason = input.change_reason;

      let range: string | null = null;
      if (input.valid_to_position !== undefined) {
        const from = rel.valid_from_position ?? 1;
        const to = input.valid_to_position ?? null;
        if (to !== null && to < from) {
          throw new BadRequestException({
            code: 'RELATION_RANGE_INVALID',
            message: '起始章节不得晚于结束章节'
          });
        }
        rel.valid_from_position = from;
        rel.valid_to_position = to;
        range = CharacterRelationService.rangeLiteral(from, to);
        if (await this.temporalEnabled(authorId, workId)) {
          await this.assertNoOverlap(manager, workId, rel.pair_key, rel.type_id, range, rel.id);
        }
      }

      let saved: CharacterRelationEntity;
      try {
        saved = await repo.save(rel);
      } catch (error) {
        if ((error as { code?: string })?.code === '23P01') {
          throw new ConflictException({
            code: 'RELATION_RANGE_OVERLAP',
            message: '关系生效区间与既有记录重叠'
          });
        }
        throw error;
      }
      if (range) {
        await manager.query('UPDATE character_relations SET valid_range = $2::int4range WHERE id = $1', [
          saved.id,
          range
        ]);
        saved.valid_range = range;
      }
      await this.audit.record(
        authorId,
        'relation_update',
        'character_relation',
        saved.id,
        { valid_range: range, change_reason: saved.change_reason },
        workId,
        manager
      );
      return { saved, rangeChanged };
    });
    // P1-10：区间调整会改变「当前章节视图」的可见边（只改 change_reason 不推）
    if (outcome.rangeChanged) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_upsert',
        characterId: outcome.saved.source_id,
        relationId: outcome.saved.id,
        source: 'relation',
        reason: 'relation_range_updated'
      });
    }
    return outcome.saved;
  }
}
