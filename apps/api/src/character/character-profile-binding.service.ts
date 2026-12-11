import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Character, CharacterProfileSource } from '@storyforge/contracts';
import type { DataSource } from 'typeorm';
import { env } from '../config/env';
import { CharacterEntity } from '../database/character.entity';
import { WorkCharacterBindingEntity } from '../database/work-character-binding.entity';

// RA-3 T02 合并视图服务（技术方案 §2.2~§2.4、任务规划 T02、门禁 G1）。
// 双层来源：全局档案（knowledge_entries entry_type='character'）+ 作品覆盖（work_character_bindings.overrides）。
// 覆盖白名单七字段（profileOverrideFieldSchema）：name/identity/background/personality/speech_style/abilities/notes。
// 只读字段 arc / key_quotes 永远来自全局档案，不进入覆盖层（DB CHECK 亦禁止）。
// binding_mode 决定读取口径：global 只读全局 / instance 只读覆盖 / merged 全局+覆盖（默认）。
// 空值（null / ''）不覆盖；无绑定行按「纯作品角色」返回（只含作品实例字段），不报错。

const OVERRIDE_FIELDS = [
  'name',
  'identity',
  'background',
  'personality',
  'speech_style',
  'abilities',
  'notes'
] as const;

/** 只读字段：永远来自全局档案 structured，忽略覆盖 */
const READONLY_GLOBAL_FIELDS = ['arc', 'key_quotes'] as const;

/** 六维与基础资料列：全局档案不含这些键，取「覆盖 > 实例列」（RA-0 COLUMN_KEYS 对齐） */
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

const IDENTITY_MAX = 80;
const PERSONALITY_MAX = 2000;

type Structured = Record<string, unknown>;

function isRecord(value: unknown): value is Structured {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(object: Structured, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export interface MergedProfileResult {
  has_binding: boolean;
  binding_mode: 'global' | 'instance' | 'merged';
  source_character_id: string | null;
  profile_source: CharacterProfileSource;
  /** 合并视图结果（映射到 Character 契约）；无全局来源时仅作品实例字段 */
  merged: Partial<Character>;
}

@Injectable()
export class CharacterProfileBindingService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * 合并视图：返回「全局档案 + 作品覆盖」合并结果。
   * 开关关闭（CHARACTER_BINDING_V2=false）时退化为「只读全局档案」：忽略覆盖、仍返回全局+实例列。
   */
  async getMergedProfile(
    authorId: string,
    workId: string,
    characterId: string
  ): Promise<MergedProfileResult> {
    await this.assertOwnedWork(authorId, workId);
    const character = await this.requireCharacter(workId, characterId);

    const binding = await this.dataSource
      .getRepository(WorkCharacterBindingEntity)
      .createQueryBuilder('b')
      .where('b.work_id = :workId AND b.character_id = :characterId', { workId, characterId })
      .getOne();

    // 开关关闭：忽略绑定覆盖，退化为只读全局档案（读取口径按 global 处理）
    // 无绑定行：纯作品角色，仅实例列 + 全局无来源 → 无全局来源时不读取覆盖
    const effectiveMode: 'global' | 'instance' | 'merged' = !env.CHARACTER_BINDING_V2
      ? 'global'
      : binding
        ? (binding.binding_mode as 'global' | 'instance' | 'merged')
        : 'merged';

    const sourceId = binding?.source_character_id ?? null;

    // 全局档案基准：绑定存在且指向来源时读取；否则无全局来源（纯作品角色）
    const base = sourceId
      ? await this.loadGlobalBase(authorId, workId, sourceId)
      : null;

    const { merged, truncatedFields } = this.merge(
      character,
      binding?.overrides ?? null,
      base,
      effectiveMode
    );

    return {
      has_binding: !!binding,
      binding_mode: effectiveMode,
      source_character_id: sourceId,
      profile_source: this.buildProfileSource(binding, base, sourceId, truncatedFields),
      merged
    };
  }

  /** 读取全局档案 structured 基准；来源指向他人条目 / 软删 / 非 character 类型时 404 */
  private async loadGlobalBase(
    authorId: string,
    workId: string,
    sourceId: string
  ): Promise<Structured | null> {
    const rows: Array<{
      entry_type: string;
      owner_id: string;
      library_scope: string;
      entry_work_id: string | null;
      structure_status: string;
      deleted_at: Date | null;
      structured: unknown;
    }> = await this.dataSource.query(
      `SELECT entry_type, owner_id, library_scope, work_id AS entry_work_id,
              structure_status, deleted_at, structured
       FROM knowledge_entries WHERE id = $1`,
      [sourceId]
    );
    const entry = rows[0];
    const ok =
      entry !== undefined &&
      entry.entry_type === 'character' &&
      entry.deleted_at === null &&
      entry.owner_id === authorId &&
      (entry.library_scope === 'global' ||
        (entry.library_scope === 'work' && entry.entry_work_id === workId));
    if (!ok) {
      throw new NotFoundException({
        code: 'CHARACTER_PROFILE_SOURCE_NOT_FOUND',
        message: '来源档案不存在或不可链接'
      });
    }
    return isRecord(entry.structured) ? entry.structured : null;
  }

  /** 合并：覆盖 > 全局 > 实例列（空值不覆盖；只读字段永远全局；按 binding_mode 定口径） */
  private merge(
    character: CharacterEntity,
    overrides: Structured | null,
    base: Structured | null,
    mode: 'global' | 'instance' | 'merged'
  ): { merged: Partial<Character>; truncatedFields: string[] } {
    const ov: Structured = overrides ?? {};
    const merged: Partial<Character> = {};

    // 单字段取值：空值（null / ''）不覆盖 → 回退全局，再回退实例列。
    // global 模式跳过覆盖；instance 模式跳过全局（arc/key_quotes 无全局来源时不出现）。
    const pick = (key: string): unknown => {
      if (mode !== 'global' && hasOwn(ov, key)) {
        const v = ov[key];
        if (v !== null && v !== '') return v;
      }
      if (mode !== 'instance') {
        const fromBase = base ? base[key] : undefined;
        if (fromBase !== undefined && fromBase !== null) return fromBase;
      }
      return (character as unknown as Structured)[key];
    };

    const truncatedFields: string[] = [];

    // 白名单覆盖字段（含 name / identity / background / speech_style / abilities / notes）
    for (const key of OVERRIDE_FIELDS) {
      if (key === 'personality') continue; // personality 单独拼接处理
      const value = pick(key);
      if (value === undefined) continue;
      if (typeof value === 'string') {
        if (key === 'identity' && value.length > IDENTITY_MAX) {
          merged[key as keyof Character] = value.slice(0, IDENTITY_MAX) as never;
          truncatedFields.push('identity');
        } else {
          merged[key as keyof Character] = value as never;
        }
      } else {
        merged[key as keyof Character] = value as never;
      }
    }

    // personality：覆盖为字符串；全局 structured.personality 是 string[] 按「、」拼接；实例列兜底
    let personality: unknown;
    if (mode !== 'global' && hasOwn(ov, 'personality') && ov.personality !== null && ov.personality !== '') {
      personality = ov.personality;
    } else if (mode !== 'instance') {
      const globalPersonality = base ? base.personality : undefined;
      personality =
        Array.isArray(globalPersonality) &&
        globalPersonality.every((item) => typeof item === 'string')
          ? globalPersonality.join('、')
          : character.personality;
    } else {
      personality = character.personality;
    }
    if (typeof personality === 'string') {
      if (personality.length > PERSONALITY_MAX) {
        merged.personality = personality.slice(0, PERSONALITY_MAX);
        truncatedFields.push('personality');
      } else {
        merged.personality = personality;
      }
    }

    // experience ← 全局 structured.background（§4.4 对齐 RA-0）；instance 模式忽略全局
    let experience: unknown;
    if (mode !== 'global' && hasOwn(ov, 'experience') && ov.experience !== null && ov.experience !== '') {
      experience = ov.experience;
    } else if (mode !== 'instance' && base && typeof base.background === 'string' && base.background.length > 0) {
      experience = base.background;
    } else {
      experience = character.experience;
    }
    if (typeof experience === 'string') merged.experience = experience;

    // 六维与基础资料列：全局档案不含这些键，取「覆盖 > 实例列」
    for (const key of COLUMN_KEYS) {
      const value = pick(key);
      if (value !== undefined) (merged as unknown as Structured)[key] = value;
    }

    // 只读字段：永远来自全局档案（覆盖忽略）；instance 模式无全局来源则不出现
    for (const key of READONLY_GLOBAL_FIELDS) {
      if (mode === 'instance') continue;
      const value = base ? base[key] : undefined;
      if (value !== undefined && value !== null) (merged as unknown as Structured)[key] = value;
    }

    // 无绑定来源时仍按纯作品角色返回（merged 只含实例字段）
    return { merged, truncatedFields };
  }

  private buildProfileSource(
    binding: WorkCharacterBindingEntity | null,
    base: Structured | null,
    sourceId: string | null,
    truncatedFields: string[]
  ): CharacterProfileSource {
    if (!binding || !sourceId || !base) {
      return {
        mode: 'detached',
        source_character_id: sourceId,
        source_title: null,
        source_version: null,
        has_overrides: !!binding && Object.keys(binding.overrides ?? {}).length > 0,
        stale: !!(binding && sourceId && !base),
        truncated_fields: truncatedFields
      };
    }
    return {
      mode: 'linked',
      source_character_id: sourceId,
      source_title: null,
      source_version: null,
      has_overrides: Object.keys(binding.overrides ?? {}).length > 0,
      stale: false,
      truncated_fields: truncatedFields
    };
  }

  private async assertOwnedWork(authorId: string, workId: string): Promise<void> {
    const row = await this.dataSource.query('SELECT 1 FROM works WHERE id = $1 AND author_id = $2', [
      workId,
      authorId
    ]);
    if (row.length === 0) throw new NotFoundException('作品不存在');
  }

  private async requireCharacter(workId: string, characterId: string): Promise<CharacterEntity> {
    const character = await this.dataSource
      .getRepository(CharacterEntity)
      .createQueryBuilder('c')
      .where('c.id = :characterId AND c.work_id = :workId', { characterId, workId })
      .getOne();
    if (!character) throw new NotFoundException('角色不存在或不属于该作品');
    return character;
  }
}
