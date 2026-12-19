import { Inject, Optional } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import type { Character, CharacterProfileSource } from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterProfileResolver } from './character-profile.resolver';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import {
  buildProfileCard,
  type ProfileCardInput,
  type ProfileCardMeta,
  type ProfileCardRelation,
  type ProfileCardVariant
} from './profile-card.template';

// RA-1 T03：人设压缩卡服务（设计见 角色人设压缩卡技术方案.md §3、§4.3）
// - 版本哈希由模板纯函数负责；服务按 expected_version 懒重建（§3.3）
// - 批量读取：角色 / 关系 / 当前状态 / 已有卡片各 1 次查询，6/200 卡无 N+1（风险 #8）
// - 并发懒生成：INSERT ... ON CONFLICT DO NOTHING 后重查（风险 #10）
// - 兜底（§3.4）：关系读取失败省略关系段；写表失败返回内存卡片（fallback=true），
//   卡片失败不得阻断推衍 / 起草 / 注入

export interface ProfileCardRecord {
  /** 卡片行 id；写表失败（fallback）时为空串 */
  id: string;
  work_id: string;
  character_id: string;
  variant: ProfileCardVariant;
  card_version: string;
  content: string;
  meta: ProfileCardMeta;
  profile_source: CharacterProfileSource;
  /** true = 未写入卡片表（写表失败），内容为内存兜底卡片 */
  fallback: boolean;
  generated_at: Date | null;
}

export interface GetCardsOptions {
  /** 强制重建：跳过已有卡片查询，直接生成并 upsert（幂等） */
  force?: boolean;
}

interface CardRow {
  id: string;
  character_id: string;
  card_version: string;
  content: string;
  meta: ProfileCardMeta;
  generated_at: Date;
}

interface RelationRow {
  relation_id: string;
  source_id: string;
  target_id: string;
  label: string;
  reverse_label: string | null;
  group_key: string | null;
  source_name: string | null;
  target_name: string | null;
}

interface GrowthRow {
  character_id: string;
  event_id: string;
  title: string;
}

interface InsertRow {
  character_id: string;
  card_version: string;
  id: string;
  generated_at: Date;
}

/** 热表保留版本数（技术方案 §3.2：默认保留最近 5 个版本） */
const HOT_RETENTION = 5;

/** 关系组优先级：亲属 > 情感 > 师徒（society）> 敌对（camp）> 其他（技术方案 §2.2） */
const RELATION_GROUP_PRIORITY: Record<string, number> = {
  kinship: 4,
  emotion: 3,
  society: 2,
  camp: 1,
  other: 0
};

const DETACHED_SOURCE: CharacterProfileSource = {
  mode: 'detached',
  source_character_id: null,
  source_title: null,
  source_version: null,
  has_overrides: false,
  stale: false,
  truncated_fields: []
};

type Structured = Record<string, unknown>;

function asRecord(value: unknown): Structured {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Structured)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export class CharacterProfileCardService {
  private readonly profileResolver: CharacterProfileResolver;

  // DataSource 由 TypeOrmModule 以字符串 token 注册，需显式 @Inject
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    /** 批次 4：CHARACTER_PROFILE_LINKING 运行态判定（透传给合并读取层）；缺省注入时回落 env */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {
    this.profileResolver = new CharacterProfileResolver(dataSource, this.runtimeFlags);
  }

  /** 单卡读取：不存在 / 跨作品角色返回 null（T04 映射 404） */
  async getCard(
    authorId: string,
    workId: string,
    characterId: string,
    variant: ProfileCardVariant = 'normal'
  ): Promise<ProfileCardRecord | null> {
    const cards = await this.getCards(authorId, workId, [characterId], variant);
    return cards.get(characterId) ?? null;
  }

  /** 强制重建：幂等（同输入同版本 → ON CONFLICT 命中同一行） */
  async rebuildCard(
    authorId: string,
    workId: string,
    characterId: string,
    variant: ProfileCardVariant = 'normal'
  ): Promise<ProfileCardRecord | null> {
    const cards = await this.getCards(authorId, workId, [characterId], variant, { force: true });
    return cards.get(characterId) ?? null;
  }

  /**
   * 批量读取（推衍 / 注入 / 预览共用）。
   * 查询预算（与角色数无关）：角色 1 + resolver ≤2 + 关系 1 + 当前状态 1 + 已有卡片 1 + 插入 1
   * + 冲突重查 ≤1；缺失角色不入 Map。
   */
  async getCards(
    authorId: string,
    workId: string,
    characterIds: string[],
    variant: ProfileCardVariant = 'normal',
    options: GetCardsOptions = {}
  ): Promise<Map<string, ProfileCardRecord>> {
    const result = new Map<string, ProfileCardRecord>();
    const ids = Array.from(new Set(characterIds.filter(Boolean)));
    if (ids.length === 0) return result;

    const characters = await this.dataSource
      .getRepository(CharacterEntity)
      .find({ where: { work_id: workId, id: In(ids) } });
    if (characters.length === 0) return result;

    const [resolutions, relationsById, currentStates] = await Promise.all([
      this.profileResolver.resolve(authorId, workId, characters),
      this.fetchRelations(workId, characters.map((character) => character.id)),
      this.fetchCurrentStates(workId, characters.map((character) => character.id))
    ]);

    const built = new Map<string, { record: ProfileCardRecord; cardVersion: string }>();
    for (const character of characters) {
      const resolution = resolutions.get(character.id);
      const input = this.buildInput(
        character,
        resolution?.merged,
        relationsById.get(character.id) ?? []
      );
      const current = currentStates.get(character.id);
      if (current) {
        input.currentState = current.title;
        input.currentStateSource = `growth_event:${current.event_id}`;
      }
      const builtCard = buildProfileCard(input, variant);
      const profileSource =
        resolution?.profile_source ??
        ({ ...DETACHED_SOURCE, mode: character.profile_mode } satisfies CharacterProfileSource);
      built.set(character.id, {
        cardVersion: builtCard.cardVersion,
        record: {
          id: '',
          work_id: workId,
          character_id: character.id,
          variant,
          card_version: builtCard.cardVersion,
          content: builtCard.content,
          meta: builtCard.meta,
          profile_source: profileSource,
          fallback: false,
          generated_at: null
        }
      });
    }

    // 已有卡片：1 次查询（force 重建时跳过，直接 upsert）
    const existing = options.force
      ? new Map<string, CardRow>()
      : await this.fetchExisting(workId, characters.map((character) => character.id), variant, [
          ...new Set([...built.values()].map((entry) => entry.cardVersion))
        ]);

    for (const [characterId, entry] of built) {
      const row = existing.get(characterId);
      if (row) {
        result.set(characterId, { ...entry.record, id: row.id, generated_at: row.generated_at });
      }
    }

    const missing = [...built.keys()].filter((characterId) => !result.has(characterId));
    if (missing.length > 0) {
      let inserted: InsertRow[] = [];
      try {
        inserted = await this.insertCards(
          workId,
          variant,
          missing.map((characterId) => built.get(characterId)!.record)
        );
      } catch (error) {
        // 写表失败：返回内存卡片并记日志，不阻断任务（技术方案 §3.4）
        // eslint-disable-next-line no-console
        console.error('[profile-card] insert failed, fallback to in-memory card', error);
      }
      // T08 懒触发归档：写库是唯一产生新版本路径，成功后清理超限旧版本。
      // 归档失败不影响本次插入结果（独立 try/catch，§3.4 兜底）。
      if (inserted.length > 0) {
        try {
          await this.archiveExcessVersions(
            workId,
            inserted.map((row) => row.character_id),
            variant
          );
        } catch (error) {
          // eslint-disable-next-line no-console
          console.error('[profile-card] archive excess versions failed', error);
        }
      }
      for (const row of inserted) {
        const entry = built.get(row.character_id);
        if (!entry) continue;
        result.set(row.character_id, {
          ...entry.record,
          id: row.id,
          generated_at: row.generated_at
        });
      }
      // 仍缺 = 并发插入冲突（ON CONFLICT DO NOTHING 未返回）：重查取赢家行
      const stillMissing = missing.filter((characterId) => !result.has(characterId));
      if (stillMissing.length > 0) {
        const conflicted = await this.fetchExisting(workId, stillMissing, variant, [
          ...new Set(stillMissing.map((characterId) => built.get(characterId)!.cardVersion))
        ]);
        for (const [characterId, row] of conflicted) {
          const entry = built.get(characterId);
          if (!entry) continue;
          result.set(characterId, {
            ...entry.record,
            id: row.id,
            generated_at: row.generated_at
          });
        }
        // 冲突重查仍缺（异常）：内存兜底，不阻断
        for (const characterId of stillMissing) {
          if (result.has(characterId)) continue;
          const entry = built.get(characterId);
          if (entry) result.set(characterId, { ...entry.record, fallback: true });
        }
      }
    }

    return result;
  }

  // ── 输入组装 ──────────────────────────────────────────────────────────

  private buildInput(
    character: CharacterEntity,
    merged: Partial<Character> | undefined,
    relations: ProfileCardRelation[]
  ): ProfileCardInput {
    const mergedRecord = asRecord(merged);
    const pick = (key: string, fallback: unknown): unknown =>
      Object.prototype.hasOwnProperty.call(mergedRecord, key) ? mergedRecord[key] : fallback;

    return {
      name: character.name,
      identity: text(pick('identity', character.identity)),
      personality: String(pick('personality', character.personality) ?? ''),
      relations,
      speechStyle: text(pick('speech_style', null)),
      // M3c-6 D 弧光阶段未交付：省略弧光字段，不阻塞卡片（技术方案 风险 #2）
      arcStage: null
    };
  }

  // ── 数据读取（每类 1 次批量查询） ────────────────────────────────────

  private async fetchRelations(
    workId: string,
    characterIds: string[]
  ): Promise<Map<string, ProfileCardRelation[]>> {
    const map = new Map<string, ProfileCardRelation[]>();
    try {
      const rows = await this.dataSource.query<RelationRow[]>(
        `SELECT r.id AS relation_id, r.source_id, r.target_id, r.label, r.reverse_label,
                rt.group_key, src.name AS source_name, tgt.name AS target_name
         FROM character_relations r
         LEFT JOIN character_relation_types rt ON rt.id = r.type_id
         LEFT JOIN characters src ON src.id = r.source_id
         LEFT JOIN characters tgt ON tgt.id = r.target_id
         WHERE r.work_id = $1
           AND (r.source_id = ANY($2::uuid[]) OR r.target_id = ANY($2::uuid[]))`,
        [workId, characterIds]
      );
      const idSet = new Set(characterIds);
      for (const row of rows) {
        // 关系是无向的两条端点：为两端角色各记一条，称谓按方向取 label / reverse_label
        const pairs: Array<[string, string | null, string | null]> = [
          [row.source_id, row.target_name, row.label],
          [row.target_id, row.source_name, row.reverse_label ?? row.label]
        ];
        for (const [ownerId, targetName, label] of pairs) {
          if (!idSet.has(ownerId) || !targetName) continue;
          const relation: ProfileCardRelation = {
            id: row.relation_id,
            label: label ?? '',
            targetName,
            priority: RELATION_GROUP_PRIORITY[row.group_key ?? 'other'] ?? 0
          };
          const list = map.get(ownerId) ?? [];
          list.push(relation);
          map.set(ownerId, list);
        }
      }
    } catch (error) {
      // 关系读取失败：省略关系段，保留名称与设定（技术方案 §3.4）
      void error;
    }
    return map;
  }

  private async fetchCurrentStates(
    workId: string,
    characterIds: string[]
  ): Promise<Map<string, { title: string; event_id: string }>> {
    const map = new Map<string, { title: string; event_id: string }>();
    try {
      const rows = await this.dataSource.query<GrowthRow[]>(
        `SELECT DISTINCT ON (character_id) character_id, id AS event_id, title
         FROM character_growth_events
         WHERE work_id = $1 AND character_id = ANY($2::uuid[]) AND status = 'active'
         ORDER BY character_id, created_at DESC`,
        [workId, characterIds]
      );
      for (const row of rows) {
        if (row.title.trim()) map.set(row.character_id, { title: row.title, event_id: row.event_id });
      }
    } catch (error) {
      void error;
    }
    return map;
  }

  private async fetchExisting(
    workId: string,
    characterIds: string[],
    variant: ProfileCardVariant,
    versions: string[]
  ): Promise<Map<string, CardRow>> {
    const map = new Map<string, CardRow>();
    const rows = await this.dataSource.query<CardRow[]>(
      `SELECT id, character_id, card_version, content, meta, generated_at
       FROM character_profile_cards
       WHERE work_id = $1
         AND character_id = ANY($2::uuid[])
         AND variant = $3
         AND card_version = ANY($4::varchar[])`,
      [workId, characterIds, variant, versions]
    );
    for (const row of rows) map.set(row.character_id, row);
    return map;
  }

  /**
   * T08 保留策略：每组 (work_id, character_id, variant) 按 generated_at DESC 保留最近
   * HOT_RETENTION 版在热表，更早版本搬入归档冷表（可审计，仍可追溯）。
   * - 最新版永不归档（不删除当前版本）；
   * - 归档幂等：INSERT ... ON CONFLICT DO NOTHING 后无条件删除超限行（冷表已有副本）；
   * - 单条原子语句，事务内完成归档 + 清理；
   * - 可独立调用、可单测；未来可接定时器对存量版本批量归档。
   */
  async archiveExcessVersions(
    workId: string,
    characterIds: string[],
    variant: ProfileCardVariant
  ): Promise<number> {
    const ids = Array.from(new Set(characterIds.filter(Boolean)));
    if (ids.length === 0) return 0;
    const deleted = await this.dataSource.query<Array<{ id: string }>>(
      `WITH ranked AS (
         SELECT id, row_number() OVER (
           PARTITION BY character_id, variant
           ORDER BY generated_at DESC, id DESC
         ) AS rn
         FROM character_profile_cards
         WHERE work_id = $1 AND character_id = ANY($2::uuid[]) AND variant = $3
       ),
       excess AS (
         SELECT c.id, c.work_id, c.character_id, c.variant, c.card_version,
                c.content, c.meta, c.generated_at
         FROM character_profile_cards c
         JOIN ranked r ON r.id = c.id
         WHERE r.rn > $4
       )
       INSERT INTO character_profile_cards_archive
         (id, work_id, character_id, variant, card_version, content, meta, generated_at, archived_at)
       SELECT id, work_id, character_id, variant, card_version, content, meta, generated_at, now()
       FROM excess
       ON CONFLICT (work_id, character_id, variant, card_version) DO NOTHING`,
      [workId, ids, variant, HOT_RETENTION]
    );
    // 无论是否成功归档（冷表已有副本即 DO NOTHING），都清理热表超限行
    const removed = await this.dataSource.query<Array<{ id: string }>>(
      `WITH ranked AS (
         SELECT id, row_number() OVER (
           PARTITION BY character_id, variant
           ORDER BY generated_at DESC, id DESC
         ) AS rn
         FROM character_profile_cards
         WHERE work_id = $1 AND character_id = ANY($2::uuid[]) AND variant = $3
       )
       DELETE FROM character_profile_cards c
       USING ranked r
       WHERE c.id = r.id AND r.rn > $4
       RETURNING c.id`,
      [workId, ids, variant, HOT_RETENTION]
    );
    return deleted.length + removed.length;
  }

  /** 写表失败由调用方兜底：返回空数组 = 全部 fallback（技术方案 §3.4） */
  private async insertCards(
    workId: string,
    variant: ProfileCardVariant,
    records: ProfileCardRecord[]
  ): Promise<InsertRow[]> {
    const payload = JSON.stringify(
      records.map((record) => ({
        character_id: record.character_id,
        card_version: record.card_version,
        content: record.content,
        meta: JSON.stringify(record.meta)
      }))
    );
    const rows = await this.dataSource.query<InsertRow[]>(
      `INSERT INTO character_profile_cards (id, work_id, character_id, variant, card_version, content, meta)
       SELECT gen_random_uuid(), $1, c.character_id, $3, c.card_version, c.content, c.meta::jsonb
       FROM jsonb_to_recordset($2::jsonb) AS c(character_id uuid, card_version varchar, content text, meta text)
       ON CONFLICT (work_id, character_id, variant, card_version) DO NOTHING
       RETURNING character_id, card_version, id, generated_at`,
      [workId, payload, variant]
    );
    return rows;
  }
}
