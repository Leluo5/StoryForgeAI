import { DataSource, In } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type { Character, CharacterProfileSource } from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import type { CharacterAliasEntity } from '../database/character-alias.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { env } from '../config/env';
import type { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';

// RA-0 T03 读取层（技术方案 §4.4/§5.3、ADR-0004 决策 7/8）
// - 开关关闭：resolve 直接返回空 Map（0 额外查询，R0-1）
// - 开关开启：按作品批量查 knowledge_entries + knowledge_work_refs 各 1 次（无 N+1）
// - 合并优先级：profile_overrides > 全局 structured（软删降级 ref 快照） > characters 现有列
// - name 永远取 characters.name，不参与合并（全局改名不扇出，ADR-0004 决策 7）
// - 截断规则（ADR-0004 决策 8）：identity 80 / personality 2000 / aliases 10，
//   超限记入 profile_source.truncated_fields

export interface CharacterProfileResolution {
  profile_source: CharacterProfileSource;
  /** 需要覆盖到 mapCharacter 结果上的合并字段；detached 为空对象 */
  merged: Partial<Character>;
}

type Structured = Record<string, unknown>;

const IDENTITY_MAX = 80;
const PERSONALITY_MAX = 2000;
const ALIASES_MAX = 10;

/** 六维与基础资料列：仅覆盖层可能改变，全局档案不含这些键 */
const COLUMN_KEYS = [
  'age',
  'gender',
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band',
  'attributes'
] as const;

/** 扩展字段：仅 linked 行、仅来自全局档案/快照层（现有列没有这些键） */
const EXTENSION_KEYS = [
  'background',
  'appearance',
  'speech_style',
  'arc',
  'abilities',
  'key_quotes',
  'notes'
] as const;

function isRecord(value: unknown): value is Structured {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object: Structured, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export class CharacterProfileResolver {
  /**
   * @param runtimeFlags 批次 4：CHARACTER_PROFILE_LINKING 运行态判定；缺省（单测直接 new、
   *   或调用方未注入）时回落 env 直读，行为与改造前一致。
   */
  constructor(
    private readonly dataSource: DataSource,
    private readonly runtimeFlags?: RuntimeFlagsService | null
  ) {}

  /**
   * 批量解析角色档案合并结果。
   * @param aliasesById 角色现有别名（并集去重用）；board 等不需要别名的调用方可省略
   * @param manager 可选事务连接：T04 创建链接时在写事务内合并快照（默认独立连接）
   */
  async resolve(
    authorId: string,
    workId: string,
    characters: CharacterEntity[],
    aliasesById?: Map<string, CharacterAliasEntity[]>,
    manager?: EntityManager
  ): Promise<Map<string, CharacterProfileResolution>> {
    const em: EntityManager = manager ?? this.dataSource.manager;
    const resolutions = new Map<string, CharacterProfileResolution>();
    const linkingEnabled = this.runtimeFlags
      ? await this.runtimeFlags.isEnabled('CHARACTER_PROFILE_LINKING', { authorId, workId })
      : env.CHARACTER_PROFILE_LINKING;
    if (!linkingEnabled || characters.length === 0) return resolutions;

    const linked = characters.filter((character) => character.profile_mode === 'linked');
    const sourceIds = Array.from(
      new Set(
        linked
          .map((character) => character.source_character_id)
          .filter((sourceId): sourceId is string => Boolean(sourceId))
      )
    );

    const entryById = new Map<string, KnowledgeEntryEntity>();
    const refByEntryId = new Map<string, KnowledgeWorkRefEntity>();
    if (sourceIds.length > 0) {
      const [entries, refs] = await Promise.all([
        em.getRepository(KnowledgeEntryEntity).find({
          where: { id: In(sourceIds), owner_id: authorId, entry_type: 'character' }
        }),
        em.getRepository(KnowledgeWorkRefEntity).find({
          where: { work_id: workId, entry_id: In(sourceIds) }
        })
      ]);
      for (const entry of entries) entryById.set(entry.id, entry);
      for (const ref of refs) {
        if (ref.entry_id) refByEntryId.set(ref.entry_id, ref);
      }
    }

    for (const character of characters) {
      resolutions.set(character.id, this.resolveOne(character, entryById, refByEntryId, aliasesById));
    }
    return resolutions;
  }

  private resolveOne(
    character: CharacterEntity,
    entryById: Map<string, KnowledgeEntryEntity>,
    refByEntryId: Map<string, KnowledgeWorkRefEntity>,
    aliasesById?: Map<string, CharacterAliasEntity[]>
  ): CharacterProfileResolution {
    const overrides: Structured = isRecord(character.profile_overrides)
      ? character.profile_overrides
      : {};
    const has_overrides = Object.keys(overrides).length > 0;

    if (character.profile_mode !== 'linked') {
      return {
        profile_source: {
          mode: 'detached',
          source_character_id: null,
          source_title: null,
          source_version: null,
          has_overrides,
          stale: false,
          truncated_fields: []
        },
        merged: {}
      };
    }

    const sourceId = character.source_character_id;
    const entry = sourceId ? entryById.get(sourceId) : undefined;
    const entryReady =
      entry !== undefined && entry.deleted_at === null && entry.structure_status === 'ready';
    const stale = !entryReady;

    // 降级基准（ADR-0004 决策 8）：全局 structured → ref 快照（snapshot_type=character）
    // → 无基准（仅现有列兜底）。结构未就绪/软删同样先回落快照。
    const refKey = entry?.id ?? sourceId;
    const ref = refKey ? refByEntryId.get(refKey) : undefined;
    const snapshot =
      ref && ref.snapshot_type === 'character' && isRecord(ref.snapshot_structured)
        ? ref.snapshot_structured
        : null;
    const base: Structured | null =
      entryReady && entry && isRecord(entry.structured) ? entry.structured : snapshot;

    const truncatedFields: string[] = [];
    const merged: Partial<Character> = {};

    // 覆盖 > 全局 > 现有列（覆盖值可为 null，实现显式置空）
    const pick = (key: string): unknown => {
      if (hasOwn(overrides, key)) return overrides[key];
      const fromBase = base ? base[key] : undefined;
      if (fromBase !== undefined && fromBase !== null) return fromBase;
      return (character as unknown as Structured)[key];
    };

    const identity = pick('identity');
    if (typeof identity === 'string') {
      if (identity.length > IDENTITY_MAX) {
        merged.identity = identity.slice(0, IDENTITY_MAX);
        truncatedFields.push('identity');
      } else {
        merged.identity = identity;
      }
    } else if (identity === null) {
      merged.identity = null;
    }

    // personality：全局 structured.personality 是 string[]，合并视图按「、」拼接
    let personality: unknown;
    if (hasOwn(overrides, 'personality')) {
      personality = overrides.personality;
    } else {
      const globalPersonality = base ? base.personality : undefined;
      personality =
        Array.isArray(globalPersonality) &&
        globalPersonality.every((item) => typeof item === 'string')
          ? globalPersonality.join('、')
          : character.personality;
    }
    if (typeof personality === 'string') {
      if (personality.length > PERSONALITY_MAX) {
        merged.personality = personality.slice(0, PERSONALITY_MAX);
        truncatedFields.push('personality');
      } else {
        merged.personality = personality;
      }
    }

    // experience ← 全局 structured.background（§4.4）
    let experience: unknown;
    if (hasOwn(overrides, 'experience')) {
      experience = overrides.experience;
    } else if (base && typeof base.background === 'string' && base.background.length > 0) {
      experience = base.background;
    } else {
      experience = character.experience;
    }
    if (typeof experience === 'string') {
      merged.experience = experience;
    }

    // aliases：并集（现有别名 + 全局 structured.aliases），去重，最多 10 个（§4.4）
    let aliases: string[] | undefined;
    if (hasOwn(overrides, 'aliases')) {
      const overrideAliases = overrides.aliases;
      aliases = Array.isArray(overrideAliases)
        ? overrideAliases.filter((item): item is string => typeof item === 'string')
        : undefined;
    } else {
      const workAliases = (aliasesById?.get(character.id) ?? []).map((alias) => alias.alias);
      const globalAliases = base && Array.isArray(base.aliases)
        ? base.aliases.filter((item): item is string => typeof item === 'string')
        : [];
      aliases = Array.from(new Set([...workAliases, ...globalAliases]));
    }
    if (aliases !== undefined) {
      if (aliases.length > ALIASES_MAX) {
        merged.aliases = aliases.slice(0, ALIASES_MAX);
        truncatedFields.push('aliases');
      } else {
        merged.aliases = aliases;
      }
    }

    // 六维与基础资料列：全局档案不含这些键，实际取「覆盖 > 现有列」
    for (const key of COLUMN_KEYS) {
      const value = pick(key);
      if (value !== undefined) (merged as unknown as Structured)[key] = value;
    }

    // 扩展字段：仅来自全局档案/快照层，undefined/null 不写入（响应里省略即为未提供）
    for (const key of EXTENSION_KEYS) {
      const value = pick(key);
      if (value !== undefined && value !== null) (merged as unknown as Structured)[key] = value;
    }

    return {
      profile_source: {
        mode: 'linked',
        source_character_id: sourceId,
        source_title: entry ? entry.title : null,
        source_version: entry ? entry.updated_at.toISOString().slice(0, 10) : null,
        has_overrides,
        stale,
        truncated_fields: truncatedFields
      },
      merged
    };
  }
}
