import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import {
  characterStructuredSchema,
  novelCharacterSchema,
  type NovelCharacterSnapshot,
  type PromoteCharacterFields,
  type PromoteNovelCharacterCandidate,
  type PromoteNovelCharacterInput,
  type PromoteNovelCharacterPreview,
  type PromoteNovelCharacterResult,
  type PromotionMissingField
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { hashContent, normalizeTitleKey } from './knowledge.service';

// RA-4 T05 流程 A：novel.characters[] 快照 → 知识库 character 条目（技术方案 §3.1）。
// - 预览（confirm=false）只返回将创建的字段与重名候选，不落库；
// - 确认（confirm=true）在单事务内建/关联/合并条目并回写 linked_character_id / promoted_at；
// - linked_character_id 指向 knowledge_entries.id（entry_type='character'），不是作品 characters 表；
// - 删除全局角色档案时由 clearNovelCharacterLinks 清空快照引用（回到「未建档」）。

type PromoteResponse = PromoteNovelCharacterPreview | PromoteNovelCharacterResult;

interface LoadedNovel {
  entry: KnowledgeEntryEntity;
  structured: Record<string, unknown>;
  characters: NovelCharacterSnapshot[];
}

function plainRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 快照关系字符串 → characterStructured.relationships（"A：B" / "A-B" / "A→B"） */
function mapRelationships(items: string[]): Array<{ target: string; relation: string }> {
  const out: Array<{ target: string; relation: string }> = [];
  for (const raw of items) {
    const text = raw.trim();
    if (!text) continue;
    const match = text.match(/^(.+?)\s*[：:|｜—\-→>]+\s*(.+)$/);
    const target = (match?.[1] ?? text).trim();
    const relation = (match?.[2] ?? '关系待补充').trim();
    if (target) out.push({ target: target.slice(0, 200), relation: relation.slice(0, 200) });
    if (out.length >= 100) break;
  }
  return out;
}

/**
 * 删除全局角色档案后清空 novel 快照引用见 clearNovelCharacterLinks（novel-character-links.ts）。
 */
@Injectable()
export class NovelCharacterPromoteService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async promote(
    authorId: string,
    novelId: string,
    input: PromoteNovelCharacterInput
  ): Promise<PromoteResponse> {
    return this.dataSource.transaction(async (manager) => {
      const novel = await this.loadNovel(manager, authorId, novelId);
      const { index, snapshot } = this.pickSnapshot(novel.characters, input);
      const fields = this.buildFields(snapshot, input);
      const missingFields = this.missingFields(fields);
      const candidates = await this.findCandidates(manager, authorId, fields.name);
      const currentLink = await this.resolveCurrentLink(manager, authorId, snapshot);
      // 服务层兜底默认值（HTTP 层由 zod 填充；直接调用时 mode/confirm 可能省略）
      const mode = input.mode ?? 'create';

      if (input.confirm !== true) {
        return {
          status: 'preview',
          novel_id: novelId,
          character_index: index,
          snapshot: {
            name: snapshot.name,
            description: snapshot.description,
            ...(snapshot.relationships ? { relationships: snapshot.relationships } : {})
          },
          fields,
          missing_fields: missingFields,
          candidates,
          current_link: currentLink
        };
      }

      // 幂等：create 模式下已提升过同一角色，不重复建档
      if (mode === 'create' && currentLink) {
        return {
          status: 'promoted',
          novel_id: novelId,
          character_index: index,
          character_id: currentLink.character_id,
          created: false,
          promoted_at: currentLink.promoted_at ?? new Date().toISOString()
        };
      }

      const target =
        mode === 'create'
          ? await this.createCharacterEntry(manager, authorId, novel.entry.title, fields, snapshot.description)
          : mode === 'merge'
            ? await this.mergeIntoExisting(manager, authorId, input.existing_character_id as string, fields)
            : { id: await this.requireCharacterEntry(manager, authorId, input.existing_character_id as string), created: false };

      const promotedAt = new Date().toISOString();
      await this.writeBackLink(manager, novel, index, target.id, promotedAt);

      return {
        status: 'promoted',
        novel_id: novelId,
        character_index: index,
        character_id: target.id,
        created: target.created,
        promoted_at: promotedAt
      };
    });
  }

  private async loadNovel(
    manager: EntityManager,
    authorId: string,
    novelId: string
  ): Promise<LoadedNovel> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({
      id: novelId,
      owner_id: authorId,
      entry_type: 'novel',
      deleted_at: IsNull()
    });
    if (!entry) throw new NotFoundException('小说条目不存在');
    const structured = plainRecord(entry.structured);
    const raw = Array.isArray(structured.characters) ? structured.characters : [];
    const characters: NovelCharacterSnapshot[] = [];
    raw.forEach((item, index) => {
      const parsed = novelCharacterSchema.safeParse(item);
      if (!parsed.success) {
        throw new UnprocessableEntityException({
          code: 'NOVEL_CHARACTER_SNAPSHOT_INVALID',
          message: `小说角色快照第 ${index + 1} 条不可解析`,
          details: { index }
        });
      }
      characters.push(parsed.data);
    });
    return { entry, structured, characters };
  }

  private pickSnapshot(
    characters: NovelCharacterSnapshot[],
    input: PromoteNovelCharacterInput
  ): { index: number; snapshot: NovelCharacterSnapshot } {
    if (input.name !== undefined) {
      const name = input.name.trim();
      const index = characters.findIndex((character) => character.name === name);
      if (index < 0) throw new NotFoundException('角色快照不存在');
      return { index, snapshot: characters[index]! };
    }
    const index = input.character_index ?? 0;
    const snapshot = characters[index];
    if (!snapshot) throw new NotFoundException('角色快照不存在');
    return { index, snapshot };
  }

  private buildFields(
    snapshot: NovelCharacterSnapshot,
    input: PromoteNovelCharacterInput
  ): PromoteCharacterFields {
    const overrides = input.overrides;
    return {
      name: snapshot.name,
      identity: overrides?.identity ?? '',
      personality: overrides?.personality ?? [],
      background: overrides?.background ?? snapshot.description,
      relationships: overrides?.relationships ?? mapRelationships(snapshot.relationships ?? [])
    };
  }

  /** characterStructuredSchema 必填项中快照无法保证的字段 */
  private missingFields(fields: PromoteCharacterFields): PromotionMissingField[] {
    const missing: PromotionMissingField[] = [];
    if (fields.identity.trim() === '') missing.push('identity');
    if (fields.personality.length < 3) missing.push('personality');
    const backgroundLength = fields.background.trim().length;
    if (backgroundLength < 100 || backgroundLength > 400) missing.push('background');
    return missing;
  }

  /** 同作者知识库 character 条目按姓名 + 别名查重（命中只返回候选，不自动合并） */
  private async findCandidates(
    manager: EntityManager,
    authorId: string,
    name: string
  ): Promise<PromoteNovelCharacterCandidate[]> {
    const entries = await manager.getRepository(KnowledgeEntryEntity).find({
      where: { owner_id: authorId, entry_type: 'character', deleted_at: IsNull() }
    });
    const nameKey = normalizeTitleKey(name);
    const candidates: PromoteNovelCharacterCandidate[] = [];
    for (const entry of entries) {
      const structured = plainRecord(entry.structured);
      const displayName =
        typeof structured.name === 'string' && structured.name.trim() ? structured.name : entry.title;
      const aliases = Array.isArray(structured.aliases)
        ? structured.aliases.filter((alias): alias is string => typeof alias === 'string')
        : [];
      const matchedOn: 'name' | 'alias' | null =
        normalizeTitleKey(displayName) === nameKey
          ? 'name'
          : aliases.some((alias) => normalizeTitleKey(alias) === nameKey)
            ? 'alias'
            : null;
      if (!matchedOn) continue;
      candidates.push({ character_id: entry.id, title: entry.title, name: displayName, matched_on: matchedOn });
      if (candidates.length >= 10) break;
    }
    return candidates;
  }

  private async resolveCurrentLink(
    manager: EntityManager,
    authorId: string,
    snapshot: NovelCharacterSnapshot
  ): Promise<{ character_id: string; promoted_at: string | null } | null> {
    if (!snapshot.linked_character_id) return null;
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({
      id: snapshot.linked_character_id,
      owner_id: authorId,
      entry_type: 'character'
    });
    if (!entry || entry.deleted_at) return null;
    return { character_id: entry.id, promoted_at: snapshot.promoted_at ?? null };
  }

  private buildStructured(fields: PromoteCharacterFields): Record<string, unknown> {
    return {
      name: fields.name,
      identity: fields.identity,
      personality: fields.personality,
      background: fields.background,
      relationships: fields.relationships
    };
  }

  private async createCharacterEntry(
    manager: EntityManager,
    authorId: string,
    novelTitle: string,
    fields: PromoteCharacterFields,
    description: string
  ): Promise<{ id: string; created: boolean }> {
    const missing = this.missingFields(fields);
    const structured = this.buildStructured(fields);
    const parsed = characterStructuredSchema.safeParse(structured);
    if (missing.length > 0 || !parsed.success) {
      throw new UnprocessableEntityException({
        code: 'PROMOTION_FIELDS_INCOMPLETE',
        message: '提升前需补全角色档案必填字段',
        details: { missing_fields: missing }
      });
    }

    const repo = manager.getRepository(KnowledgeEntryEntity);
    const rawContent = `从《${novelTitle}》角色快照提升：${fields.name}\n${description}`;
    const contentHash = hashContent(rawContent);
    const existing = await repo.findOneBy({
      owner_id: authorId,
      content_hash: contentHash,
      library_scope: 'global'
    });
    if (existing) return { id: existing.id, created: false };

    const entity = repo.create({
      // 迁移 DDL 的 id 无 DEFAULT，必须显式生成
      id: randomUUID(),
      owner_id: authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'character',
      type_source: 'manual',
      type_confidence: null,
      title: fields.name,
      title_key: normalizeTitleKey(fields.name),
      original_text: rawContent,
      content_hash: contentHash,
      search_text: [fields.name, fields.identity, fields.personality.join(' '), fields.background]
        .join('\n')
        .slice(0, 2000),
      structured: parsed.data,
      structure_status: 'ready',
      structure_error: null,
      outline_status: null,
      outline: null,
      favorite: false,
      pinned: false,
      pinned_at: null,
      origin: 'manual',
      source_entry_id: null,
      version: 1,
      deleted_at: null,
      deleted_by: null
    });
    try {
      await repo.save(entity);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        const raced = await repo.findOneBy({ owner_id: authorId, content_hash: contentHash });
        if (raced) return { id: raced.id, created: false };
      }
      throw err;
    }
    return { id: entity.id, created: true };
  }

  private async requireCharacterEntry(
    manager: EntityManager,
    authorId: string,
    entryId: string
  ): Promise<string> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({
      id: entryId,
      owner_id: authorId,
      entry_type: 'character',
      deleted_at: IsNull()
    });
    if (!entry) throw new NotFoundException('目标角色档案不存在');
    return entry.id;
  }

  /** merge 模式：只补空字段，不覆盖已有非空值（合并可逆：快照数据不被破坏） */
  private async mergeIntoExisting(
    manager: EntityManager,
    authorId: string,
    entryId: string,
    fields: PromoteCharacterFields
  ): Promise<{ id: string; created: boolean }> {
    const repo = manager.getRepository(KnowledgeEntryEntity);
    const entry = await repo.findOneBy({
      id: entryId,
      owner_id: authorId,
      entry_type: 'character',
      deleted_at: IsNull()
    });
    if (!entry) throw new NotFoundException('目标角色档案不存在');

    const structured = plainRecord(entry.structured);
    const merged: Record<string, unknown> = { ...structured };
    if (!(typeof structured.name === 'string' && structured.name.trim())) merged.name = fields.name;
    if (!(typeof structured.identity === 'string' && structured.identity.trim())) {
      merged.identity = fields.identity;
    }
    if (!(Array.isArray(structured.personality) && structured.personality.length > 0)) {
      merged.personality = fields.personality;
    }
    if (!(typeof structured.background === 'string' && structured.background.trim())) {
      merged.background = fields.background;
    }
    if (!(Array.isArray(structured.relationships) && structured.relationships.length > 0)) {
      merged.relationships = fields.relationships;
    }
    entry.structured = merged;
    await repo.save(entry);
    return { id: entry.id, created: false };
  }

  /** 回写快照：linked_character_id 指向 knowledge_entries.id，promoted_at 为 ISO 时间 */
  private async writeBackLink(
    manager: EntityManager,
    novel: LoadedNovel,
    index: number,
    characterEntryId: string,
    promotedAt: string
  ): Promise<void> {
    const next = novel.characters.map((character, current) =>
      current === index
        ? { ...character, linked_character_id: characterEntryId, promoted_at: promotedAt }
        : character
    );
    const parsed = novelCharacterSchema.safeParse(next[index]);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'NOVEL_CHARACTER_SNAPSHOT_INVALID',
        message: '快照回写后不可解析',
        details: { index }
      });
    }
    const structured = { ...novel.structured, characters: next };
    await manager.update(KnowledgeEntryEntity, { id: novel.entry.id }, { structured });
  }
}
