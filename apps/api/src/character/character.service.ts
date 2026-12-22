import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  Character,
  CharacterAttribute,
  CharacterDossier,
  CharacterOrigin,
  CharacterProfileOverrideKey
} from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterArchiveScanEntity } from '../database/character-archive-scan.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { CharacterArcEntity } from '../database/character-arc.entity';
import { CharacterArcStageEntity } from '../database/character-arc-stage.entity';
import { CharacterTextAnchorEntity } from '../database/character-text-anchor.entity';
import { CharacterViewNodeEntity } from '../database/character-view-node.entity';
import type { ArchiveScanStatus } from '../database/character-enums';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { AuditService } from '../revision/audit.service';
import { env } from '../config/env';
import {
  ageToBand,
  computePairKey,
  mapCharacter,
  normalizeAliasKey,
  normalizeName
} from './character-candidate.normalize';
import { generateRandomDossier } from './character-random';
import { CharacterAnchorService } from './character-anchor.service';
import { CharacterArchiveScanService } from './character-scan.service';
import { CharacterProfileResolver } from './character-profile.resolver';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { CharacterViewService } from './character-view.service';

const ALIAS_MAX = 10;

/** 版图 six_dim 可见列（事件触发判定用） */
const BOARD_DIM_KEYS = [
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band'
] as const;

/** 别名集合等价判定（与 upsertAliases 同口径：trim + 去空 + 去重 + 截断上限） */
function sameAliasSet(before: Set<string>, after: string[]): boolean {
  const unique = new Set(after.map((alias) => alias.trim()).filter(Boolean).slice(0, ALIAS_MAX));
  if (unique.size !== before.size) return false;
  for (const alias of unique) if (!before.has(alias)) return false;
  return true;
}

// linked 创建时写入 profile_overrides 的覆盖键（§6.2，与契约 characterProfileOverrideKeySchema 对齐）
const PROFILE_OVERRIDE_KEYS: readonly CharacterProfileOverrideKey[] = [
  'identity',
  'personality',
  'experience',
  'age',
  'gender',
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band',
  'attributes'
];

// 创建链接后把合并结果回写现有列作为快照的列（§6.1：来源失效时按现有列兜底）
const PROFILE_SNAPSHOT_COLUMNS = [
  'identity',
  'age',
  'gender',
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band',
  'attributes',
  'personality',
  'experience'
] as const satisfies readonly CharacterProfileOverrideKey[];

export interface DuplicateGroup {
  key: string;
  matched_on: 'name' | 'alias';
  character_ids: string[];
}

export interface MergeIntoResult {
  source_id: string;
  target_id: string;
  alias_transferred: number;
  alias_skipped: number;
  growth_transferred: number;
  plot_owner_transferred: number;
  plot_owner_skipped: number;
  relation_transferred: number;
  relation_skipped: number;
  view_node_transferred: number;
  view_node_skipped: number;
  avatar_left: boolean;
}

type WriteableStatus = 'active';

export interface CreateCharacterInput {
  // 可省略：链接来源时回落条目标题（§6.1），无来源时必填
  name?: string;
  aliases?: string[];
  identity?: string | null;
  age?: number | null;
  gender?: string | null;
  personality?: string;
  experience?: string;
  country_region?: string | null;
  faith?: string | null;
  faction?: string | null;
  race?: string | null;
  occupation?: string | null;
  age_band?: string | null;
  attributes?: CharacterAttribute[];
  origin?: CharacterOrigin;
  expected_version?: number;
  // RA-0 T04：可选链接的知识库角色条目（全局或同作品域）
  source_character_id?: string;
}

export interface UpdateCharacterInput {
  name?: string;
  aliases?: string[];
  identity?: string | null;
  age?: number | null;
  gender?: string | null;
  personality?: string;
  experience?: string;
  country_region?: string | null;
  faith?: string | null;
  faction?: string | null;
  race?: string | null;
  occupation?: string | null;
  age_band?: string | null;
  attributes?: CharacterAttribute[];
  expected_version?: number;
  // RA-0 T04（§6.2）：显式清除的覆盖键（先删后写，同键以本次值为准）
  clear_overrides?: CharacterProfileOverrideKey[];
}

export interface RandomDossierResponse {
  seed: string;
  dossier: CharacterDossier;
}

export interface ArchiveImpact {
  relations: number;
  growth_events: number;
  chapters: number;
  exclusive_plot_nodes: number;
}

export interface ArchiveScanSummary {
  id: string;
  status: ArchiveScanStatus;
  total_chapters: number;
}

export interface CharacterArchiveResult {
  changed: boolean;
  character: Character;
  impact: ArchiveImpact;
  scan: ArchiveScanSummary;
  version: number;
}

export interface DuplicateCandidate {
  character_id: string;
  name: string;
  matched_on: 'name' | 'alias';
}

export interface CharacterRestoreResult {
  changed: boolean;
  character: Character;
  duplicate_candidates: DuplicateCandidate[];
}

@Injectable()
export class CharacterService {
  // RA-0 T03 读取层：内部按需构造（开关关闭时零额外查询，不进 DI providers）
  private readonly profileResolver: CharacterProfileResolver;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(CharacterArchiveScanService) private readonly scans?: CharacterArchiveScanService,
    @Optional() @Inject(CharacterAnchorService) private readonly anchors?: CharacterAnchorService,
    /** 批次 4：CHARACTER_PROFILE_LINKING 运行态判定；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null,
    /** P1-10：版图变更事件发布端；缺省注入（单测直接 new）时不发布事件 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null,
    /** 批次 1 T1.1：默认视图成员收口；缺省注入（单测直接 new）时不写默认视图 */
    @Optional()
    @Inject(CharacterViewService)
    private readonly views: CharacterViewService | null = null
  ) {
    this.profileResolver = new CharacterProfileResolver(this.dataSource, this.runtimeFlags);
  }

  /** 批次 4：开关只决定合并读取与快照列写入是否发生，不改角色本身的读写语义 */
  private async profileLinkingEnabled(authorId: string, workId: string): Promise<boolean> {
    if (!this.runtimeFlags) return env.CHARACTER_PROFILE_LINKING;
    return this.runtimeFlags.isEnabled('CHARACTER_PROFILE_LINKING', { authorId, workId });
  }

  // ─────────────────── 私有守卫 ───────────────────

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async requireCharacter(manager: EntityManager, workId: string, characterId: string): Promise<CharacterEntity> {
    const character = await manager.getRepository(CharacterEntity).findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在');
    return character;
  }

  private assertWriteable(character: CharacterEntity): void {
    if (character.status === 'archived') {
      throw new ConflictException({ code: 'CHARACTER_ARCHIVED', message: '角色已归档，禁止写入' });
    }
    if (character.status === 'merged') {
      throw new ConflictException({ code: 'CHARACTER_MERGED', message: '角色已合并，禁止写入' });
    }
  }

  private assertVersion(expected: number | undefined, actual: number, code: string): void {
    if (expected !== undefined && expected !== actual) {
      throw new ConflictException({ code, current_version: actual });
    }
  }

  private async loadAliases(manager: EntityManager, characterIds: string[]): Promise<Map<string, CharacterAliasEntity[]>> {
    if (characterIds.length === 0) return new Map();
    const aliasRepo = manager.getRepository(CharacterAliasEntity);
    const aliases = await aliasRepo.find({ where: { character_id: In(characterIds) } });
    const grouped = new Map<string, CharacterAliasEntity[]>();
    for (const alias of aliases) {
      const list = grouped.get(alias.character_id) ?? [];
      list.push(alias);
      grouped.set(alias.character_id, list);
    }
    return grouped;
  }

  // ─────────────────── 档案读取层（RA-0 T03） ───────────────────

  /**
   * 统一经 resolver 合并角色档案后返回（技术方案 §5.2）。
   * 开关关闭时 resolver 返回空 Map：0 额外查询、响应与原 mapCharacter 完全一致（R0-1）。
   */
  private async withProfileSource(
    authorId: string,
    workId: string,
    items: Array<{ entity: CharacterEntity; aliases: CharacterAliasEntity[] }>
  ): Promise<Character[]> {
    const resolved = await this.profileResolver.resolve(
      authorId,
      workId,
      items.map((item) => item.entity),
      new Map(items.map((item) => [item.entity.id, item.aliases]))
    );
    return items.map((item) => {
      const base = mapCharacter(item.entity, item.aliases);
      const resolution = resolved.get(item.entity.id);
      if (!resolution) return base;
      return { ...base, ...resolution.merged, profile_source: resolution.profile_source };
    });
  }

  // ─────────────────── 随机资料（无持久化） ───────────────────

  async randomDossier(seed?: string): Promise<RandomDossierResponse> {
    const { seed: finalSeed, dossier } = generateRandomDossier(seed);
    return { seed: finalSeed, dossier };
  }

  // ─────────────────── 写入分流（RA-0 T04，§6.1/§6.2/§3.7 D7） ───────────────────

  /**
   * 链接来源校验（§6.1）：
   * - 不存在 / 非同作者 / entry_type≠character / 已软删 / 跨作品（作品域条目非本作品）→ 404
   *   （统一 404 不泄露他人条目存在性）
   * - structure_status 非 ready 或 structured 非空对象 → 422 CHARACTER_PROFILE_SOURCE_NOT_READY
   */
  private async resolveLinkSource(
    manager: EntityManager,
    authorId: string,
    workId: string,
    sourceId: string
  ): Promise<KnowledgeEntryEntity> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: sourceId });
    const linkable =
      entry !== null &&
      entry.entry_type === 'character' &&
      entry.deleted_at === null &&
      entry.owner_id === authorId &&
      (entry.library_scope === 'global' ||
        (entry.library_scope === 'work' && entry.work_id === workId));
    if (!linkable) {
      throw new NotFoundException({
        code: 'CHARACTER_PROFILE_SOURCE_NOT_FOUND',
        message: '来源档案不存在或不可链接'
      });
    }
    const structured = entry!.structured;
    if (
      entry!.structure_status !== 'ready' ||
      structured === null ||
      typeof structured !== 'object' ||
      Array.isArray(structured) ||
      Object.keys(structured).length === 0
    ) {
      throw new UnprocessableEntityException({
        code: 'CHARACTER_PROFILE_SOURCE_NOT_READY',
        message: '来源档案结构化未就绪，暂不能链接'
      });
    }
    return entry!;
  }

  /**
   * linked 创建：请求中的资料字段（name 除外）写入 profile_overrides（§6.1）。
   * zod 默认值 ≠「请求中的字段」：personality/experience 空串、attributes 空数组
   * 视为未提供——否则空值会按「覆盖 > 全局」遮蔽全局档案。
   */
  private buildCreateOverrides(input: CreateCharacterInput): Record<string, unknown> {
    const overrides: Record<string, unknown> = {};
    for (const key of PROFILE_OVERRIDE_KEYS) {
      const value = input[key];
      if (value === undefined) continue;
      if ((key === 'personality' || key === 'experience') && value === '') continue;
      if (key === 'attributes' && Array.isArray(value) && value.length === 0) continue;
      overrides[key] = value;
    }
    return overrides;
  }

  /**
   * 全局来源时确保存在 knowledge_work_refs 行（§6.1 风险 5）：
   * 只确保行存在，不覆盖既有 snapshot_structured；structured >16KB 存有界副本。
   */
  private async ensureWorkRef(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entry: KnowledgeEntryEntity
  ): Promise<void> {
    if (entry.library_scope !== 'global') return;
    const refRepo = manager.getRepository(KnowledgeWorkRefEntity);
    const existing = await refRepo.findOneBy({ work_id: workId, entry_id: entry.id });
    if (existing) return;
    let snapshot: Record<string, unknown> | null = null;
    try {
      snapshot = JSON.parse(JSON.stringify(entry.structured).slice(0, 16_000)) as Record<string, unknown>;
    } catch {
      snapshot = null;
    }
    await refRepo.save(
      refRepo.create({
        id: randomUUID(),
        owner_id: authorId,
        work_id: workId,
        entry_id: entry.id,
        snapshot_title: entry.title,
        snapshot_excerpt: (entry.search_text ?? '').slice(0, 2000),
        snapshot_type: 'character',
        snapshot_structured: snapshot,
        snapshot_tags: [],
        added_by: authorId
      })
    );
  }

  /**
   * linked 创建后把合并结果复制到现有列作为快照（§6.1）：
   * 来源失效时读取层可按现有列兜底降级。开关关闭时 resolver 返回空 Map，
   * 列保持请求值（与 R0-1 同一开关语义）。
   */
  private async snapshotProfileColumns(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entity: CharacterEntity
  ): Promise<void> {
    if (!(await this.profileLinkingEnabled(authorId, workId))) return;
    const aliases = await manager
      .getRepository(CharacterAliasEntity)
      .findBy({ character_id: entity.id });
    const resolved = await this.profileResolver.resolve(
      authorId,
      workId,
      [entity],
      new Map([[entity.id, aliases]]),
      manager
    );
    const resolution = resolved.get(entity.id);
    if (!resolution) return;
    const patch: Partial<Omit<CharacterEntity, 'profile_overrides'>> = {};
    for (const key of PROFILE_SNAPSHOT_COLUMNS) {
      const value = resolution.merged[key];
      if (value !== undefined) Object.assign(patch, { [key]: value });
    }
    if (Object.keys(patch).length > 0) {
      await manager.getRepository(CharacterEntity).update({ id: entity.id }, patch);
    }
  }

  private plainRecord(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  /**
   * P1-10：版图可见六维签名（board 的 six_dim 口径：linked 覆盖 > 现有列）。
   * 仅用于「无可见变更不推事件」判定，不参与业务读取。
   */
  private boardDimsSignature(character: CharacterEntity): string {
    const overrides = this.plainRecord(character.profile_overrides);
    return BOARD_DIM_KEYS.map((key) => {
      const override = overrides[key];
      const value = override === null || typeof override === 'string' ? override : character[key];
      return value === null || value === undefined ? '' : String(value);
    }).join('\u001f');
  }

  // ─────────────────── 角色 CRUD ───────────────────

  async create(authorId: string, workId: string, input: CreateCharacterInput): Promise<Character> {
    if ((input.aliases ?? []).length > ALIAS_MAX) {
      throw new UnprocessableEntityException({ code: 'CHARACTER_ALIAS_TOO_MANY', max: ALIAS_MAX });
    }
    const created = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterEntity);

      // —— 链接来源校验与分流（§6.1）——
      const source = input.source_character_id
        ? await this.resolveLinkSource(manager, authorId, workId, input.source_character_id)
        : null;
      // name 可省略：回落来源标题；全局标题超 60 需请求提供 name，否则 422
      const name = input.name?.trim() ?? source?.title.trim() ?? '';
      if (!name || name.length > 60) {
        throw new UnprocessableEntityException({
          code: 'CHARACTER_PROFILE_NAME_REQUIRED',
          max: 60,
          message: name ? '来源标题超过 60 字，请提供作品显示名 name' : 'name 必填'
        });
      }

      const nameKey = normalizeName(name);
      const age = input.age ?? null;
      const age_band = input.age_band ?? ageToBand(age);
      const entity = repo.create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: nameKey,
        identity: input.identity ?? null,
        age,
        gender: input.gender ?? null,
        personality: input.personality ?? '',
        experience: input.experience ?? '',
        country_region: input.country_region ?? null,
        faith: input.faith ?? null,
        faction: input.faction ?? null,
        race: input.race ?? null,
        occupation: input.occupation ?? null,
        age_band,
        attributes: input.attributes ?? [],
        avatar_asset_id: null,
        status: 'active',
        merged_into_id: null,
        archived_at: null,
        archived_by: null,
        origin: input.origin ?? 'manual',
        // 分流（§6.1）：linked 行带来源与覆盖；detached 行三列保持默认
        profile_mode: source ? 'linked' : 'detached',
        source_character_id: source?.id ?? null,
        profile_overrides: source ? this.buildCreateOverrides(input) : {},
        profile_linked_at: source ? new Date() : null,
        version: 1
      });
      const saved = await repo.save(entity);
      await this.upsertAliases(manager, workId, saved.id, input.aliases ?? []);
      if (source) {
        await this.ensureWorkRef(manager, authorId, workId, source);
        await this.snapshotProfileColumns(manager, authorId, workId, saved);
      }
      // 批次 1 T1.1：新建 active 角色在同一事务内进入默认视图（不自开事务）
      await this.views?.addDefaultViewMembers(manager, workId, [saved.id]);
      await this.audit.record(
        authorId,
        'character_create',
        'character',
        saved.id,
        {
          name: saved.name,
          profile_mode: source ? 'linked' : 'detached',
          ...(source ? { source_character_id: source.id } : {})
        },
        workId,
        manager
      );
      return saved;
    });
    const aliases = await this.dataSource.getRepository(CharacterAliasEntity).find({
      where: { character_id: created.id },
      order: { created_at: 'ASC' }
    });
    // P1-10：新角色进入版图（作品级事件，view_id=null）
    await this.graphEvents?.publish({
      workId,
      type: 'node_upsert',
      characterId: created.id,
      source: 'character',
      reason: 'character_created'
    });
    const [result] = await this.withProfileSource(authorId, workId, [{ entity: created, aliases }]);
    return result!;
  }

  async get(authorId: string, workId: string, characterId: string): Promise<Character> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const character = await this.requireCharacter(this.dataSource.manager, workId, characterId);
    const aliases = await this.dataSource.getRepository(CharacterAliasEntity).find({
      where: { character_id: character.id },
      order: { created_at: 'ASC' }
    });
    const [mapped] = await this.withProfileSource(authorId, workId, [{ entity: character, aliases }]);
    return mapped!;
  }

  async list(authorId: string, workId: string): Promise<Character[]> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const characters = await this.dataSource.getRepository(CharacterEntity).find({
      where: { work_id: workId },
      order: { created_at: 'ASC' }
    });
    const grouped = await this.loadAliases(this.dataSource.manager, characters.map((c) => c.id));
    return this.withProfileSource(
      authorId,
      workId,
      characters.map((c) => ({ entity: c, aliases: grouped.get(c.id) ?? [] }))
    );
  }

  async update(
    authorId: string,
    workId: string,
    characterId: string,
    input: UpdateCharacterInput
  ): Promise<Character> {
    if (input.aliases !== undefined && input.aliases.length > ALIAS_MAX) {
      throw new UnprocessableEntityException({ code: 'CHARACTER_ALIAS_TOO_MANY', max: ALIAS_MAX });
    }
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterEntity);
      const character = await this.requireCharacter(manager, workId, characterId);
      this.assertWriteable(character);
      this.assertVersion(input.expected_version, character.version, 'CHARACTER_VERSION_CONFLICT');

      // P1-10：写入前快照（用于「无可见变更不推事件」）
      const beforeName = character.name;
      const beforeDims = this.boardDimsSignature(character);
      const beforeAliases = input.aliases !== undefined
        ? new Set(
            (
              await manager
                .getRepository(CharacterAliasEntity)
                .find({ where: { character_id: characterId } })
            ).map((alias) => alias.alias)
          )
        : null;

      const linked = character.profile_mode === 'linked';
      const overrides: Record<string, unknown> = this.plainRecord(character.profile_overrides);

      if (linked) {
        // linked（§6.2 禁止双写）：资料字段只写 profile_overrides；
        // 例外——name 仍写 characters.name + name_key，aliases 仍走别名表
        // clear_overrides 先删、本次提供的值后写（同键以本次值为准）
        for (const key of input.clear_overrides ?? []) delete overrides[key];
        for (const key of PROFILE_OVERRIDE_KEYS) {
          const value = input[key];
          if (value !== undefined) overrides[key] = value;
        }
        if (input.age !== undefined && input.age_band === undefined) {
          overrides.age_band = ageToBand(input.age);
        }
        if (input.name !== undefined) {
          character.name = input.name.trim();
          character.name_key = normalizeName(character.name);
        }
        character.profile_overrides = overrides;
        character.version += 1;
        character.updated_at = new Date();
        // jsonb 列不走 QueryDeepPartialEntity：读取-赋值-save
        await repo.save(character);
      } else {
        // detached：资料字段写现有列（原行为不变）
        const patch: Partial<Omit<CharacterEntity, 'profile_overrides'>> = { version: character.version + 1, updated_at: new Date() };
        if (input.name !== undefined) {
          patch.name = input.name.trim();
          patch.name_key = normalizeName(input.name);
        }
        if (input.identity !== undefined) patch.identity = input.identity;
        if (input.age !== undefined) {
          patch.age = input.age;
          if (input.age_band === undefined) patch.age_band = ageToBand(input.age);
        }
        if (input.gender !== undefined) patch.gender = input.gender;
        if (input.personality !== undefined) patch.personality = input.personality;
        if (input.experience !== undefined) patch.experience = input.experience;
        if (input.country_region !== undefined) patch.country_region = input.country_region;
        if (input.faith !== undefined) patch.faith = input.faith;
        if (input.faction !== undefined) patch.faction = input.faction;
        if (input.race !== undefined) patch.race = input.race;
        if (input.occupation !== undefined) patch.occupation = input.occupation;
        if (input.age_band !== undefined) patch.age_band = input.age_band;
        if (input.attributes !== undefined) patch.attributes = input.attributes;

        if (Object.keys(patch).length > 0) {
          await repo.update({ id: character.id }, patch);
        }
      }
      if (input.aliases !== undefined) {
        await this.upsertAliases(manager, workId, character.id, input.aliases);
      }

      const updated = await repo.findOneByOrFail({ id: character.id });
      await this.audit.record(
        authorId,
        'character_update',
        'character',
        character.id,
        {
          ...(linked
            ? {
                profile_mode: 'linked' as const,
                ...(input.clear_overrides?.length ? { cleared_overrides: input.clear_overrides } : {})
              }
            : {})
        },
        workId,
        manager
      );
      return { entity: updated, beforeName, beforeDims, beforeAliases };
    });
    const aliases = await this.dataSource.getRepository(CharacterAliasEntity).find({
      where: { character_id: saved.entity.id },
      order: { created_at: 'ASC' }
    });
    const [mapped] = await this.withProfileSource(authorId, workId, [{ entity: saved.entity, aliases }]);

    // P1-10：只发「版图可见」变更；仅改 personality/experience 等非版图字段不推
    const nameChanged = saved.beforeName !== saved.entity.name;
    const aliasesChanged = saved.beforeAliases !== null
      && !sameAliasSet(saved.beforeAliases, input.aliases ?? []);
    const dimsChanged = saved.beforeDims !== this.boardDimsSignature(saved.entity);
    if (dimsChanged) {
      await this.graphEvents?.publish({
        workId,
        type: 'node_upsert',
        characterId: saved.entity.id,
        source: 'character',
        reason: 'character_updated'
      });
    }
    if (nameChanged || aliasesChanged) {
      // 改名 / 别名变化会影响关系 target 对齐（卷 S3 §3.3）
      await this.graphEvents?.publish({
        workId,
        type: 'alias_change',
        characterId: saved.entity.id,
        source: 'character',
        reason: nameChanged ? 'character_renamed' : 'character_aliases_changed'
      });
    }
    return mapped!;
  }

  // ─────────────────── 别名写入（同事务内替换式更新 + 去重 + 上限） ───────────────────

  private async upsertAliases(
    manager: EntityManager,
    workId: string,
    characterId: string,
    aliases: string[]
  ): Promise<void> {
    const unique = Array.from(new Set(aliases.map((a) => a.trim()).filter(Boolean))).slice(0, ALIAS_MAX);
    const aliasRepo = manager.getRepository(CharacterAliasEntity);
    await aliasRepo.delete({ character_id: characterId });
    for (const alias of unique) {
      await aliasRepo.save(
        aliasRepo.create({
          id: randomUUID(),
          work_id: workId,
          character_id: characterId,
          alias,
          alias_key: normalizeName(alias)
        })
      );
    }
  }

  // ─────────────────── 疑似重复检测 ───────────────────

  async findDuplicates(authorId: string, workId: string): Promise<DuplicateGroup[]> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const charRepo = this.dataSource.getRepository(CharacterEntity);
    // merged 角色不参与检测
    const characters = await charRepo.find({
      where: { work_id: workId, status: 'active' },
      select: ['id', 'name', 'name_key', 'status', 'profile_mode', 'source_character_id']
    });
    const linkingOn = await this.profileLinkingEnabled(authorId, workId);
    // 收集 name key 命中：key 非空 && 命中 ≥ 2
    // §4.4：linked 角色用合并后 name（characters.name）现算 key，不读快照列 name_key
    const byNameKey = new Map<string, string[]>();
    for (const c of characters) {
      const key = linkingOn && c.profile_mode === 'linked' ? normalizeName(c.name) : c.name_key;
      if (!key) continue;
      const list = byNameKey.get(key) ?? [];
      list.push(c.id);
      byNameKey.set(key, list);
    }

    const groups: DuplicateGroup[] = [];
    const seenIds = new Set<string>();

    for (const [key, ids] of byNameKey) {
      if (ids.length >= 2) {
        groups.push({ key, matched_on: 'name', character_ids: ids });
        ids.forEach((id) => seenIds.add(id));
        if (groups.length >= 50) return groups;
      }
    }

    const aliasRepo = this.dataSource.getRepository(CharacterAliasEntity);
    const aliases = await aliasRepo.find({ where: { work_id: workId } });
    const byAliasKey = new Map<string, string[]>();
    const pushAliasKey = (key: string, characterId: string): void => {
      if (!key) return;
      const list = byAliasKey.get(key) ?? [];
      list.push(characterId);
      byAliasKey.set(key, list);
    };
    for (const a of aliases) {
      pushAliasKey(a.alias_key, a.character_id);
    }
    // §4.4/§八：开关开启时 linked 角色匹配别名用并集
    // = 作品别名表 ∪ 全局知识库条目 structured.aliases（经 normalizeAliasKey）
    if (linkingOn) {
      for (const { characterId, aliasKey } of await this.loadLinkedGlobalAliasKeys(authorId, characters)) {
        pushAliasKey(aliasKey, characterId);
      }
    }

    for (const [key, ids] of byAliasKey) {
      const uniqueIds = Array.from(new Set(ids));
      const activeIds = uniqueIds.filter((id) => !seenIds.has(id));
      if (activeIds.length >= 2) {
        groups.push({ key, matched_on: 'alias', character_ids: activeIds });
        activeIds.forEach((id) => seenIds.add(id));
        if (groups.length >= 50) return groups;
      }
    }
    return groups;
  }

  /**
   * §4.4/§八：linked 角色的全局知识库别名（resolver 同款查询口径：
   * 按 source_character_id → entry（owner=author、entry_type=character），
   * 取 structured.aliases 逐个 normalizeAliasKey）。
   * 仅在开关开启时被 findDuplicates 调用。
   */
  private async loadLinkedGlobalAliasKeys(
    authorId: string,
    characters: CharacterEntity[]
  ): Promise<Array<{ characterId: string; aliasKey: string }>> {
    const linked = characters.filter((c) => c.profile_mode === 'linked' && c.source_character_id);
    if (linked.length === 0) return [];
    const sourceIds = Array.from(new Set(linked.map((c) => c.source_character_id as string)));
    const entries = await this.dataSource.getRepository(KnowledgeEntryEntity).find({
      where: { id: In(sourceIds), owner_id: authorId, entry_type: 'character' }
    });
    const keysByEntry = new Map<string, string[]>();
    for (const entry of entries) {
      const structured = entry.structured;
      if (structured === null || typeof structured !== 'object' || Array.isArray(structured)) continue;
      const raw = (structured as Record<string, unknown>).aliases;
      if (!Array.isArray(raw)) continue;
      const keys: string[] = [];
      for (const a of raw) {
        if (typeof a !== 'string') continue;
        const key = normalizeAliasKey(a);
        if (key) keys.push(key);
      }
      if (keys.length > 0) keysByEntry.set(entry.id, keys);
    }
    const out: Array<{ characterId: string; aliasKey: string }> = [];
    for (const c of linked) {
      const keys = keysByEntry.get(c.source_character_id as string);
      if (!keys) continue;
      for (const aliasKey of keys) out.push({ characterId: c.id, aliasKey });
    }
    return out;
  }

  // ─────────────────── 合并转移（单事务，九步） ───────────────────

  async mergeInto(
    authorId: string,
    workId: string,
    sourceId: string,
    targetId: string,
    keepAlias: boolean,
    expectedVersion?: number
  ): Promise<MergeIntoResult> {
    if (sourceId === targetId) {
      throw new UnprocessableEntityException({ code: 'CHARACTER_MERGE_SELF', message: '不能将角色合并到自己' });
    }

    const result = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const charRepo = manager.getRepository(CharacterEntity);

      // 按 id 升序 FOR UPDATE，防死锁
      const orderedIds = [sourceId, targetId].sort((a, b) => a.localeCompare(b));
      const locked = await charRepo
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.work_id = :workId', { workId })
        .andWhere('c.id IN (:...ids)', { ids: orderedIds })
        .getMany();
      if (locked.length !== 2) throw new NotFoundException('合并角色中至少一个不存在或被锁定');
      const source = locked.find((c) => c.id === sourceId)!;
      const target = locked.find((c) => c.id === targetId)!;

      // 写守卫（允许 merged → 谁也不能写，但 merged 角色不应该被选为 source）
      if (source.status !== 'active') {
        throw new ConflictException({ code: 'CHARACTER_NOT_WRITABLE', message: '来源角色非 active' });
      }
      if (target.status !== 'active') {
        throw new ConflictException({ code: 'CHARACTER_NOT_WRITABLE', message: '目标角色非 active' });
      }
      if (expectedVersion !== undefined && source.version !== expectedVersion) {
        throw new ConflictException({ code: 'CHARACTER_VERSION_CONFLICT', current_version: source.version });
      }

      // Step 0：档案来源与覆盖合并（ADR-0004 决策 7 / §3.7 D7）——
      // 保留目标行的来源；同源（非空且相等）→ 目标覆盖优先、源覆盖只补目标缺失键；
      // 异源（含一方 detached）→ 保留目标并记审计，不自动改全局
      const sameProfileSource =
        target.source_character_id !== null &&
        target.source_character_id === source.source_character_id;
      let profileOverridesMerged = false;
      if (sameProfileSource) {
        const merged = {
          ...this.plainRecord(source.profile_overrides),
          ...this.plainRecord(target.profile_overrides)
        };
        if (JSON.stringify(merged) !== JSON.stringify(this.plainRecord(target.profile_overrides))) {
          target.profile_overrides = merged;
          profileOverridesMerged = true;
        }
      }
      if (profileOverridesMerged) await charRepo.save(target);

      // 预取目标已有的 alias_key / view 成员 / plot owner 节点 / relation pair_key
      const aliasRepo = manager.getRepository(CharacterAliasEntity);
      const growthRepo = manager.getRepository(CharacterGrowthEventEntity);
      const ownerRepo = manager.getRepository(PlotNodeCharacterOwnerEntity);
      const relationRepo = manager.getRepository(CharacterRelationEntity);
      const viewRepo = manager.getRepository(CharacterViewNodeEntity);

      const targetAliasKeys = new Set(
        (await aliasRepo.find({ where: { character_id: target.id } })).map((a) => a.alias_key)
      );
      const targetOwners = await ownerRepo.find({ where: { character_id: target.id } });
      const targetOwnerNodeIds = new Set(targetOwners.map((o) => o.node_id));
      const targetViewKeys = new Set(
        (await viewRepo.find({ where: { character_id: target.id } })).map((v) => `${v.view_id}~${v.character_id}`)
      );
      const targetRelations = await relationRepo.find({ where: { work_id: workId } });
      const targetRelationKeys = new Set(
        targetRelations.map((r) => `${r.type_id}~${r.pair_key}`)
      );

      let alias_transferred = 0;
      let alias_skipped = 0;
      let growth_transferred = 0;
      let plot_owner_transferred = 0;
      let plot_owner_skipped = 0;
      let relation_transferred = 0;
      let relation_skipped = 0;
      let view_node_transferred = 0;
      let view_node_skipped = 0;

      // Step 1: 转移别名
      if (keepAlias) {
        const sourceAliases = await aliasRepo.find({ where: { character_id: source.id } });
        for (const a of sourceAliases) {
          if (targetAliasKeys.has(a.alias_key)) {
            alias_skipped += 1;
            continue;
          }
          await aliasRepo.save(
            aliasRepo.create({
              id: randomUUID(),
              work_id: workId,
              character_id: target.id,
              alias: a.alias,
              alias_key: a.alias_key
            })
          );
          alias_transferred += 1;
        }
      }
      // 来源别名清空（无论 keepAlias 是否）
      await aliasRepo.delete({ character_id: source.id });

      // Step 2: 转移成长事件（全部）
      // M3c-6 T15：先归档源角色弧光并解绑事件（设计 §6.5 角色合并）——
      // 阶段绑定必须属于同角色 active 弧光，跨角色转移后不能沿用源阶段。
      const sourceArcRepo = manager.getRepository(CharacterArcEntity);
      const sourceArcs = await sourceArcRepo.find({ where: { character_id: source.id } });
      if (sourceArcs.length > 0) {
        const sourceStageIds = (
          await manager
            .getRepository(CharacterArcStageEntity)
            .find({ where: { arc_id: In(sourceArcs.map((arc) => arc.id)) } })
        ).map((stage) => stage.id);
        if (sourceStageIds.length > 0) {
          await growthRepo
            .createQueryBuilder()
            .update()
            .set({ arc_stage_id: null })
            .where('arc_stage_id IN (:...stageIds)', { stageIds: sourceStageIds })
            .execute();
        }
        await sourceArcRepo
          .createQueryBuilder()
          .update()
          .set({ status: 'archived' })
          .where('character_id = :source', { source: source.id })
          .execute();
      }
      const growthUpdate = await growthRepo
        .createQueryBuilder()
        .update()
        .set({ character_id: target.id })
        .where('character_id = :source', { source: source.id })
        .execute();
      growth_transferred = growthUpdate.affected ?? 0;

      // Step 3: 转移 plot 归属
      const sourceOwners = await ownerRepo.find({ where: { character_id: source.id } });
      for (const o of sourceOwners) {
        if (targetOwnerNodeIds.has(o.node_id)) {
          plot_owner_skipped += 1;
          continue;
        }
        await ownerRepo.save(
          ownerRepo.create({
            id: randomUUID(),
            work_id: workId,
            node_id: o.node_id,
            character_id: target.id,
            is_exclusive: o.is_exclusive
          })
        );
        plot_owner_transferred += 1;
      }
      await ownerRepo.delete({ character_id: source.id });

      // Step 4: 转移关系（重算 pair_key，唯一键冲突跳过）
      const sourceRelations = await relationRepo.find({
        where: [{ source_id: source.id }, { target_id: source.id }]
      });
      // 预算目标的 pair_key 覆盖全集，用于前置冲突检测
      const existingPairKeyByType = new Map<string, Set<string>>();
      for (const r of targetRelations) {
        const s = existingPairKeyByType.get(r.type_id) ?? new Set<string>();
        s.add(r.pair_key);
        existingPairKeyByType.set(r.type_id, s);
      }
      for (const r of sourceRelations) {
        let newSource = r.source_id === source.id ? target.id : r.source_id;
        let newTarget = r.target_id === source.id ? target.id : r.target_id;
        // 自关系保护
        if (newSource === newTarget) {
          relation_skipped += 1;
          continue;
        }
        const newPairKey = computePairKey(newSource, newTarget);
        const existingKeys = existingPairKeyByType.get(r.type_id) ?? new Set<string>();
        if (existingKeys.has(newPairKey)) {
          relation_skipped += 1;
          continue;
        }
        // 更新
        const qb = relationRepo.createQueryBuilder().update();
        await qb
          .set({ source_id: newSource, target_id: newTarget, pair_key: newPairKey, updated_at: new Date() })
          .where('id = :id', { id: r.id })
          .execute();
        existingKeys.add(newPairKey);
        relation_transferred += 1;
      }

      // Step 5: 转移视图成员（(view_id, character_id) 唯一键）
      const sourceViewNodes = await viewRepo.find({ where: { character_id: source.id } });
      for (const v of sourceViewNodes) {
        const key = `${v.view_id}~${target.id}`;
        if (targetViewKeys.has(key)) {
          view_node_skipped += 1;
          continue;
        }
        await viewRepo.save(
          viewRepo.create({
            id: randomUUID(),
            view_id: v.view_id,
            character_id: target.id,
            x: v.x,
            y: v.y,
            arranged: v.arranged,
            sort_index: v.sort_index
          })
        );
        view_node_transferred += 1;
      }
      await viewRepo.delete({ character_id: source.id });

      // Step 6: 头像不覆盖（保留目标 active 头像）——不做任何动作

      // Step 7: 来源角色 merged + merged_into_id
      await charRepo.update(
        { id: source.id },
        { status: 'merged', merged_into_id: target.id, version: source.version + 1, updated_at: new Date() }
      );

      // Step 8: 审计
      await this.audit.record(
        authorId,
        'character_merge',
        'character',
        source.id,
        {
          target_id: target.id,
          keep_alias: keepAlias,
          profile: {
            same_source: sameProfileSource,
            overrides_merged: profileOverridesMerged,
            target_source_character_id: target.source_character_id,
            source_source_character_id: source.source_character_id
          },
          counts: {
            alias_transferred, alias_skipped,
            growth_transferred,
            plot_owner_transferred, plot_owner_skipped,
            relation_transferred, relation_skipped,
            view_node_transferred, view_node_skipped,
            avatar_left: true
          }
        },
        workId,
        manager
      );

      return {
        source_id: source.id,
        target_id: target.id,
        alias_transferred, alias_skipped,
        growth_transferred,
        plot_owner_transferred, plot_owner_skipped,
        relation_transferred, relation_skipped,
        view_node_transferred, view_node_skipped,
        avatar_left: true
      };
    });
    // P1-10：合并会移除来源节点并把关系/别名转入目标（边集合整体变化 → edge_rebuild）
    await this.graphEvents?.publish({
      workId,
      type: 'node_remove',
      characterId: sourceId,
      source: 'character',
      reason: 'character_merged'
    });
    await this.graphEvents?.publish({
      workId,
      type: 'edge_rebuild',
      source: 'character',
      reason: 'character_merged'
    });
    return result;
  }

  // ─────────────────── 归档 / 恢复（F2 §5.5） ───────────────────

  async archive(
    authorId: string,
    workId: string,
    characterId: string,
    expectedVersion?: number
  ): Promise<CharacterArchiveResult> {
    const outcome = await this.dataSource.transaction<{
      changed: boolean;
      version: number;
      impact: ArchiveImpact;
      scan: CharacterArchiveScanEntity;
      scanToRun: string | null;
    }>(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterEntity);
      const character = await repo
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.id = :characterId AND c.work_id = :workId', { characterId, workId })
        .getOne();
      if (!character) throw new NotFoundException('角色不存在');
      if (character.status === 'merged') {
        throw new ConflictException({ code: 'CHARACTER_MERGED', message: '角色已合并，禁止归档' });
      }
      this.assertVersion(expectedVersion, character.version, 'CHARACTER_VERSION_CONFLICT');

      const impact = await this.computeArchiveImpact(manager, workId, characterId);

      // 已归档：幂等返回既有扫描；历史数据无扫描时补建一次
      if (character.status === 'archived') {
        const latest = await manager
          .getRepository(CharacterArchiveScanEntity)
          .findOne({ where: { character_id: characterId }, order: { created_at: 'DESC' } });
        if (latest) {
          return { changed: false, version: character.version, impact, scan: latest, scanToRun: null };
        }
        const created = await this.createOrReusePendingScan(manager, workId, characterId, authorId, impact.chapters);
        return { changed: false, version: character.version, impact, scan: created, scanToRun: created.id };
      }

      await repo.update(
        { id: characterId },
        {
          status: 'archived',
          archived_at: new Date(),
          archived_by: authorId,
          version: character.version + 1,
          updated_at: new Date()
        }
      );
      await manager
        .getRepository(CharacterGrowthEventEntity)
        .createQueryBuilder()
        .update()
        .set({ status: 'archived', archived_at: new Date() })
        .where('character_id = :characterId', { characterId })
        .execute();

      const scan = await this.createOrReusePendingScan(manager, workId, characterId, authorId, impact.chapters);
      await this.audit.record(
        authorId,
        'character_archive',
        'character',
        characterId,
        { impact, scan_id: scan.id },
        workId,
        manager
      );
      return { changed: true, version: character.version + 1, impact, scan, scanToRun: scan.id };
    });

    // 事务提交后异步扫描，不阻塞归档响应
    if (outcome.scanToRun && this.scans) {
      void this.scans.runBatches(authorId, workId, outcome.scanToRun).catch(() => undefined);
    }

    // P1-10：归档 = 版图移除节点（幂等重复归档 changed=false 不推）
    if (outcome.changed) {
      await this.graphEvents?.publish({
        workId,
        type: 'node_remove',
        characterId,
        source: 'character',
        reason: 'character_archived'
      });
    }

    const character = await this.get(authorId, workId, characterId);
    return {
      changed: outcome.changed,
      character,
      impact: outcome.impact,
      scan: {
        id: outcome.scan.id,
        status: outcome.scan.status,
        total_chapters: outcome.scan.total_chapters
      },
      version: outcome.version
    };
  }

  async restore(authorId: string, workId: string, characterId: string): Promise<CharacterRestoreResult> {
    const outcome = await this.dataSource.transaction<{ changed: boolean }>(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repo = manager.getRepository(CharacterEntity);
      const character = await repo
        .createQueryBuilder('c')
        .setLock('pessimistic_write')
        .where('c.id = :characterId AND c.work_id = :workId', { characterId, workId })
        .getOne();
      if (!character) throw new NotFoundException('角色不存在');
      if (character.status === 'merged') {
        throw new ConflictException({ code: 'CHARACTER_MERGED', message: '已合并角色不可恢复' });
      }
      if (character.status === 'active') {
        return { changed: false };
      }

      await repo.update(
        { id: characterId },
        {
          status: 'active',
          archived_at: null,
          archived_by: null,
          version: character.version + 1,
          updated_at: new Date()
        }
      );
      await manager
        .getRepository(CharacterGrowthEventEntity)
        .createQueryBuilder()
        .update()
        .set({ status: 'active', archived_at: null })
        .where('character_id = :characterId', { characterId })
        .execute();

      // 无锚点服务时在事务内直接失效（测试场景 new CharacterService(ds, audit)）
      if (!this.anchors) {
        await manager
          .getRepository(CharacterTextAnchorEntity)
          .createQueryBuilder()
          .update()
          .set({ status: 'invalid', invalid_reason: 'character_restored' })
          .where('work_id = :workId AND character_id = :characterId AND status = :status', {
            workId,
            characterId,
            status: 'active'
          })
          .execute();
      }

      await this.audit.record(authorId, 'character_restore', 'character', characterId, {}, workId, manager);
      return { changed: true };
    });

    if (outcome.changed) {
      // 扫描置失败放在主事务提交后，避免与异步扫描事务的扫描行锁形成循环等待
      await this.dataSource
        .getRepository(CharacterArchiveScanEntity)
        .createQueryBuilder()
        .update()
        .set({ status: 'failed', finished_at: new Date(), error: { code: 'CHARACTER_RESTORED' } })
        .where('character_id = :characterId AND status IN (:...statuses)', {
          characterId,
          statuses: ['pending', 'running']
        })
        .execute();
    }

    if (outcome.changed && this.anchors) {
      await this.anchors.markAnchorsRestored(authorId, workId, characterId);
    }

    // P1-10：恢复 = 节点重新进入版图（已 active 的幂等恢复不推）
    if (outcome.changed) {
      await this.graphEvents?.publish({
        workId,
        type: 'node_upsert',
        characterId,
        source: 'character',
        reason: 'character_restored'
      });
    }

    const character = await this.get(authorId, workId, characterId);
    const duplicate_candidates = outcome.changed
      ? await this.findDuplicateCandidates(authorId, workId, characterId)
      : [];
    return { changed: outcome.changed, character, duplicate_candidates };
  }

  private async findDuplicateCandidates(
    authorId: string,
    workId: string,
    characterId: string
  ): Promise<DuplicateCandidate[]> {
    const groups = await this.findDuplicates(authorId, workId);
    const related = groups.filter((group) => group.character_ids.includes(characterId));
    const otherIds = new Set<string>();
    for (const group of related) {
      for (const id of group.character_ids) {
        if (id !== characterId) otherIds.add(id);
      }
    }
    const characters = otherIds.size
      ? await this.dataSource.getRepository(CharacterEntity).find({ where: { id: In([...otherIds]) } })
      : [];
    const nameById = new Map(characters.map((c) => [c.id, c.name]));

    const seen = new Set<string>();
    const candidates: DuplicateCandidate[] = [];
    for (const group of related) {
      for (const id of group.character_ids) {
        if (id === characterId || seen.has(id)) continue;
        const name = nameById.get(id);
        if (!name) continue;
        seen.add(id);
        candidates.push({ character_id: id, name, matched_on: group.matched_on });
        if (candidates.length >= 50) return candidates;
      }
    }
    return candidates;
  }

  private async computeArchiveImpact(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<ArchiveImpact> {
    const relations = await manager.getRepository(CharacterRelationEntity).count({
      where: [{ work_id: workId, source_id: characterId }, { work_id: workId, target_id: characterId }]
    });
    const growth_events = await manager
      .getRepository(CharacterGrowthEventEntity)
      .count({ where: { work_id: workId, character_id: characterId } });
    const chapters = await manager.getRepository(ChapterEntity).count({ where: { work_id: workId } });
    const exclusive_plot_nodes = await this.countExclusiveHiddenNodes(manager, workId, characterId);
    return { relations, growth_events, chapters, exclusive_plot_nodes };
  }

  /**
   * 归档后将被隐藏的专属剧情节点数：
   * 该角色为 is_exclusive 归属者，且这些节点上其他 is_exclusive 归属角色全部非 active。
   */
  private async countExclusiveHiddenNodes(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<number> {
    const ownerRepo = manager.getRepository(PlotNodeCharacterOwnerEntity);
    const mine = await ownerRepo.find({ where: { work_id: workId, character_id: characterId, is_exclusive: true } });
    const nodeIds = Array.from(new Set(mine.map((o) => o.node_id)));
    if (nodeIds.length === 0) return 0;

    const validNodes = await manager
      .getRepository(PlotNodeEntity)
      .createQueryBuilder('n')
      .innerJoin(PlotTreeEntity, 't', 't.id = n.tree_id AND t.work_id = :workId', { workId })
      .where('n.id IN (:...nodeIds)', { nodeIds })
      .select('n.id', 'id')
      .getRawMany<{ id: string }>();
    const validIds = validNodes.map((n) => n.id);
    if (validIds.length === 0) return 0;

    const allExclusive = await ownerRepo.find({ where: { node_id: In(validIds), is_exclusive: true } });
    const others = allExclusive.filter((o) => o.character_id !== characterId);
    const otherIds = Array.from(new Set(others.map((o) => o.character_id)));
    const characters = otherIds.length
      ? await manager.getRepository(CharacterEntity).find({ where: { id: In(otherIds) } })
      : [];
    const statusById = new Map(characters.map((c) => [c.id, c.status]));

    let count = 0;
    for (const nodeId of validIds) {
      const nodeOthers = others.filter((o) => o.node_id === nodeId);
      const anyActive = nodeOthers.some((o) => statusById.get(o.character_id) === 'active');
      if (!anyActive) count += 1;
    }
    return count;
  }

  private async createOrReusePendingScan(
    manager: EntityManager,
    workId: string,
    characterId: string,
    authorId: string,
    totalChapters: number
  ): Promise<CharacterArchiveScanEntity> {
    // 部分唯一索引兜底：同角色同时只允许一次 pending/running，冲突时复用既有扫描
    await manager.query(
      `INSERT INTO character_archive_scans
         (id, work_id, character_id, requested_by, status, total_chapters, scanned_chapters, matched_paragraphs, started_at)
       VALUES ($1, $2, $3, $4, 'pending', $5, 0, 0, now())
       ON CONFLICT (character_id) WHERE status IN ('pending', 'running') DO NOTHING`,
      [randomUUID(), workId, characterId, authorId, totalChapters]
    );
    const scan = await manager.getRepository(CharacterArchiveScanEntity).findOne({
      where: { character_id: characterId, status: In(['pending', 'running'] as ArchiveScanStatus[]) },
      order: { created_at: 'DESC' }
    });
    if (!scan) throw new Error('归档扫描创建失败');
    return scan;
  }
}
