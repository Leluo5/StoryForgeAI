import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, In, IsNull, type EntityManager } from 'typeorm';
import {
  characterStructuredSchema,
  novelCharacterSchema,
  type CharacterPromotionResolvedTagScope,
  type KnowledgeTagRef,
  type NovelCharacterSnapshot,
  type PromoteCharacterFields,
  type PromoteNovelCharacterCandidate,
  type PromoteNovelCharacterInput,
  type PromoteNovelCharacterPreview,
  type PromoteNovelCharacterResult,
  type PromotionMissingField,
  type PromoteNovelCharactersBatchInput,
  type PromoteNovelCharactersBatchItem,
  type PromoteNovelCharactersBatchResponse
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { WorkEntity } from '../database/work.entity';
import { hashContent, normalizeTitleKey } from './knowledge.service';
import { compareTagRef, computeSearchText, loadTagRefsForEntries, toTagRef } from './entries.service';
import { ensureTags } from './tag-ensure';
import { SYSTEM_TAG_CATEGORIES, isSystemTagName, tagSlug, type TagCategory } from './tag-domain';

// RA-4 T05 流程 A：novel.characters[] 快照 → 知识库 character 条目（技术方案 §3.1）。
// - 预览（confirm=false）只返回将创建的字段、重名候选与「将写入」标签，不落库；
// - 确认（confirm=true）在单事务内建/关联/合并条目、携带标签并回写 linked_character_id / promoted_at；
// - linked_character_id 指向 knowledge_entries.id（entry_type='character'），不是作品 characters 表；
// - 删除全局角色档案时由 clearNovelCharacterLinks 清空快照引用（回到「未建档」）。
// D-4 标签携带（卷 R2 第二部）：角色名 entity + theme 白名单 + element 共现；三种提升方式并集去重。

type PromoteResponse = PromoteNovelCharacterPreview | PromoteNovelCharacterResult;

interface LoadedNovel {
  entry: KnowledgeEntryEntity;
  structured: Record<string, unknown>;
  characters: NovelCharacterSnapshot[];
}

/** 待写入的单个标签：域在组装阶段即确定，写库时按域 resolve/ensure */
interface TagToken {
  name: string;
  scope: 'author' | 'work';
  work_id: string | null;
  category?: TagCategory;
}

interface InheritedTag {
  name: string;
  category: string;
}

// element 继承白名单：系统预置母题（反转 / 救赎 / 权谋 …）才允许按共现默认勾选，
// 自定义 element 标签只建议不预填（细则 §3.2）。
const ELEMENT_INHERIT_WHITELIST = new Set(
  SYSTEM_TAG_CATEGORIES.filter((seed) => seed.category === 'element').map((seed) => tagSlug(seed.name))
);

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

/** 双域去重键：同一 slug 在作者域与作品域可并存（细则 §二/§五） */
function tagRefKey(ref: KnowledgeTagRef): string {
  return `${ref.scope}:${ref.work_id ?? ''}:${ref.slug}`;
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
      const tagScope = this.resolveTagScope(input, novel.entry);
      await this.assertTagScopeOwned(manager, authorId, tagScope);

      if (input.confirm !== true) {
        const unionTargetId =
          mode === 'create' ? null : (input.existing_character_id ?? null);
        const tagRefs = await this.previewTagRefs(
          manager,
          authorId,
          novel,
          snapshot,
          input,
          tagScope,
          unionTargetId
        );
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
          current_link: currentLink,
          tags: tagRefs.map((ref) => ref.name),
          tag_refs: tagRefs,
          tag_scope: tagScope
        };
      }

      // 幂等：create 模式下已提升过同一角色，不重复建档、也不重复写标签
      if (mode === 'create' && currentLink) {
        const tagRefs = (await loadTagRefsForEntries(manager, [currentLink.character_id])).get(
          currentLink.character_id
        ) ?? [];
        return {
          status: 'promoted',
          novel_id: novelId,
          character_index: index,
          character_id: currentLink.character_id,
          created: false,
          promoted_at: currentLink.promoted_at ?? new Date().toISOString(),
          tags: tagRefs.map((ref) => ref.name),
          tag_refs: tagRefs,
          tag_scope: tagScope
        };
      }

      const target =
        mode === 'create'
          ? await this.createCharacterEntry(manager, authorId, novel.entry.title, fields, snapshot.description)
          : mode === 'merge'
            ? await this.mergeIntoExisting(manager, authorId, input.existing_character_id as string, fields)
            : { id: await this.requireCharacterEntry(manager, authorId, input.existing_character_id as string), created: false };

      const tagRefs = await this.writeCharacterTags(manager, authorId, target.id, novel, snapshot, input, tagScope);

      const promotedAt = new Date().toISOString();
      await this.writeBackLink(manager, novel, index, target.id, promotedAt);

      return {
        status: 'promoted',
        novel_id: novelId,
        character_index: index,
        character_id: target.id,
        created: target.created,
        promoted_at: promotedAt,
        tags: tagRefs.map((ref) => ref.name),
        tag_refs: tagRefs,
        tag_scope: tagScope
      };
    });
  }

  /**
   * 批量提升（P0-1 前半「批量」）：仅 create 模式 + 服务端默认标签组装。
   * 逐项复用单提升（每项独立事务，部分成功可保留）；重名候选非空时标 duplicate 跳过——
   * link_existing / merge 需要人工决策，走单提升接口。
   * confirm=false 逐项返回预览（字段清单 / 缺失项 / 重名候选 / 已提升链），不落库。
   */
  async promoteBatch(
    authorId: string,
    novelId: string,
    input: PromoteNovelCharactersBatchInput
  ): Promise<PromoteNovelCharactersBatchResponse> {
    const uniqueIndexes = [...new Set(input.character_indexes)];
    const results: PromoteNovelCharactersBatchItem[] = [];

    let promoted = 0;
    let duplicates = 0;
    let invalid = 0;
    let failed = 0;

    for (const characterIndex of uniqueIndexes) {
      // 预览：快照名 / 缺失项 / 重名候选 / 已提升链（越界或快照缺失在此抛出 → invalid）
      let preview: PromoteNovelCharacterPreview;
      let previewOk = true;
      try {
        const previewResult = await this.promote(authorId, novelId, {
          character_index: characterIndex,
          mode: 'create',
          confirm: false
        });
        if (previewResult.status !== 'preview') {
          throw new Error(`预期 preview，收到 ${previewResult.status}`);
        }
        preview = previewResult;
      } catch (previewError) {
        // 预览阶段的异常 = 索引越界 / 快照缺失 / 服务端异常
        invalid += 1;
        results.push({
          character_index: characterIndex,
          status: 'invalid',
          character_id: null,
          created: null,
          name: null,
          missing_fields: [],
          candidates: [],
          error: previewError instanceof Error ? previewError.message : String(previewError)
        });
        continue;
      }

      if (input.confirm !== true) {
        results.push({
          character_index: characterIndex,
          status: 'preview',
          character_id: preview.current_link?.character_id ?? null,
          created: null,
          name: preview.fields.name,
          missing_fields: preview.missing_fields,
          candidates: preview.candidates,
          error: null
        });
        continue;
      }

      try {
        // 已提升过（幂等）：直接确认，返回 created=false 的提升结果
        if (preview.current_link !== null) {
          const done = await this.promote(authorId, novelId, {
            character_index: characterIndex,
            mode: 'create',
            confirm: true
          });
          if (done.status !== 'promoted') throw new Error('确认阶段返回非 promoted 状态');
          promoted += 1;
          results.push({
            character_index: characterIndex,
            status: 'promoted',
            character_id: done.character_id,
            created: done.created,
            name: preview.fields.name,
            missing_fields: [],
            candidates: [],
            error: null
          });
          continue;
        }

        // 重名候选非空：批量不静默建档
        if (preview.candidates.length > 0) {
          duplicates += 1;
          results.push({
            character_index: characterIndex,
            status: 'duplicate',
            character_id: null,
            created: null,
            name: preview.fields.name,
            missing_fields: preview.missing_fields,
            candidates: preview.candidates,
            error: null
          });
          continue;
        }

        // 快照必填字段缺失（identity / personality）：无 overrides 补全则标 invalid 不落库
        const overrides = input.overrides_by_index?.[String(characterIndex)];
        if (preview.missing_fields.length > 0 && overrides === undefined) {
          invalid += 1;
          results.push({
            character_index: characterIndex,
            status: 'invalid',
            character_id: null,
            created: null,
            name: preview.fields.name,
            missing_fields: preview.missing_fields,
            candidates: [],
            error: '提升前需补全角色档案必填字段'
          });
          continue;
        }

        const done = await this.promote(authorId, novelId, {
          character_index: characterIndex,
          mode: 'create',
          overrides,
          confirm: true
        });
        if (done.status !== 'promoted') throw new Error('确认阶段返回非 promoted 状态');
        promoted += 1;
        results.push({
          character_index: characterIndex,
          status: 'promoted',
          character_id: done.character_id,
          created: done.created,
          name: preview.fields.name,
          missing_fields: [],
          candidates: [],
          error: null
        });
      } catch (confirmError) {
        failed += 1;
        results.push({
          character_index: characterIndex,
          status: 'failed',
          character_id: null,
          created: null,
          name: preview.fields.name,
          missing_fields: preview.missing_fields,
          candidates: [],
          error: confirmError instanceof Error ? confirmError.message : String(confirmError)
        });
      }
    }

    return { novel_id: novelId, results, promoted, duplicates, invalid, failed };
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

  // ───────────────────────── D-4 标签携带（卷 R2 第二部） ─────────────────────────

  /**
   * 解析标签写入域（细则 §7）：省略时从来源 novel 的 library_scope / work_id 推导；
   * entity_work_id 缺省跟随 work_id，为 null 时跳过角色名 entity 自动创建。
   */
  private resolveTagScope(
    input: PromoteNovelCharacterInput,
    novelEntry: KnowledgeEntryEntity
  ): CharacterPromotionResolvedTagScope {
    const explicit = input.tag_scope;
    const novelWorkId = novelEntry.library_scope === 'work' ? (novelEntry.work_id ?? null) : null;
    const workId = explicit?.work_id !== undefined ? explicit.work_id : novelWorkId;
    const entityWorkId = explicit?.entity_work_id !== undefined ? explicit.entity_work_id : workId;
    return { work_id: workId, entity_work_id: entityWorkId };
  }

  /** 显式指定的作品域必须是当前作者的作品（否则标签会落到他人作品域） */
  private async assertTagScopeOwned(
    manager: EntityManager,
    authorId: string,
    scope: CharacterPromotionResolvedTagScope
  ): Promise<void> {
    const workIds = [...new Set([scope.work_id, scope.entity_work_id].filter((id): id is string => !!id))];
    if (workIds.length === 0) return;
    const works = await manager.getRepository(WorkEntity).find({ where: { id: In(workIds) } });
    const owned = new Set(works.filter((work) => work.author_id === authorId).map((work) => work.id));
    if (workIds.some((id) => !owned.has(id))) {
      throw new NotFoundException('标签写入域的作品不存在或无权访问');
    }
  }

  /** novel 条目已有关联标签（只读取 category，用于 theme 白名单与 element 共现判定） */
  private async loadInheritedTags(
    manager: EntityManager,
    novelEntryId: string
  ): Promise<InheritedTag[]> {
    const links = await manager
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: novelEntryId } });
    if (links.length === 0) return [];
    const tags = await manager
      .getRepository(KnowledgeTagEntity)
      .find({ where: { id: In([...new Set(links.map((link) => link.tag_id))]) } });
    return tags
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((tag) => ({ name: tag.name, category: tag.category }));
  }

  /** 角色 description / relationships 文本（element 共现判定口径，细则 §3.2） */
  private cooccurrenceText(snapshot: NovelCharacterSnapshot): string {
    return [snapshot.description, ...(snapshot.relationships ?? [])].join('\n').toLowerCase();
  }

  /** 纯数字 / 单字 / 超长 / 与系统预置标签冲突的名字不自动建 entity（细则 §3.1） */
  private canAutoEntityName(name: string): boolean {
    const value = name.trim();
    if (value.length < 2) return false;
    // 标签名上限 40（KNOWLEDGE_TAG_NAME_MAX），超长角色名不进标签表
    if (value.length > 40) return false;
    if (/^\d+$/.test(value)) return false;
    return !isSystemTagName(value);
  }

  /**
   * 组装待写入标签（细则 §二）：
   * - 客户端传 tags 时以客户端列表为准（已含用户编辑，去掉预勾选即不写入）；
   * - 未传时默认组装：P1 角色名 entity → P2 theme 白名单 → P2 element 共现；
   * - 同域同 slug 去重，保留首次出现。
   */
  private assembleTagTokens(
    snapshot: NovelCharacterSnapshot,
    input: PromoteNovelCharacterInput,
    inherited: InheritedTag[],
    scope: CharacterPromotionResolvedTagScope
  ): TagToken[] {
    const normalDomain: Pick<TagToken, 'scope' | 'work_id'> = scope.work_id
      ? { scope: 'work', work_id: scope.work_id }
      : { scope: 'author', work_id: null };
    const entityDomain: Pick<TagToken, 'scope' | 'work_id'> | null = scope.entity_work_id
      ? { scope: 'work', work_id: scope.entity_work_id }
      : null;

    const tokens: TagToken[] = [];
    const seen = new Set<string>();
    const push = (rawName: string, domain: Pick<TagToken, 'scope' | 'work_id'>, category?: TagCategory) => {
      const name = rawName.trim();
      if (!name) return;
      const slug = tagSlug(name);
      if (!slug) return;
      const key = `${domain.scope}:${domain.work_id ?? ''}:${slug}`;
      if (seen.has(key)) return;
      seen.add(key);
      tokens.push({ name, ...domain, ...(category ? { category } : {}) });
    };

    if (input.tags !== undefined) {
      const entityNameSlug = tagSlug(snapshot.name);
      for (const raw of input.tags) {
        // 角色名在同一请求里出现时按 entity 域与分类写入（否则会落成 custom）
        if (tagSlug(raw) === entityNameSlug && entityDomain) {
          push(raw, entityDomain, 'entity');
        } else {
          push(raw, normalDomain);
        }
      }
      return tokens;
    }

    if (entityDomain && this.canAutoEntityName(snapshot.name)) {
      push(snapshot.name, entityDomain, 'entity');
    }

    // theme：小说题材默认继承（角色检索常按题材过滤）
    for (const tag of inherited) {
      if (tag.category === 'theme') push(tag.name, normalDomain);
    }

    // element：白名单母题 + 与角色描述/关系共现才默认继承，其余只建议不写入
    const text = this.cooccurrenceText(snapshot);
    for (const tag of inherited) {
      if (tag.category !== 'element') continue;
      if (!ELEMENT_INHERIT_WHITELIST.has(tagSlug(tag.name))) continue;
      if (!text.includes(tag.name.trim().toLowerCase())) continue;
      push(tag.name, normalDomain);
    }

    return tokens;
  }

  /** 预览阶段解析标签引用：命中既有标签用库内口径，未命中按目标域合成（不建标签） */
  private async previewTagRefs(
    manager: EntityManager,
    authorId: string,
    novel: LoadedNovel,
    snapshot: NovelCharacterSnapshot,
    input: PromoteNovelCharacterInput,
    scope: CharacterPromotionResolvedTagScope,
    unionTargetId: string | null
  ): Promise<KnowledgeTagRef[]> {
    const tokens = this.assembleTagTokens(
      snapshot,
      input,
      await this.loadInheritedTags(manager, novel.entry.id),
      scope
    );
    const planned: KnowledgeTagRef[] = [];
    for (const token of tokens) {
      const where =
        token.scope === 'work'
          ? { owner_id: authorId, scope: 'work', work_id: token.work_id ?? '', slug: tagSlug(token.name) }
          : { owner_id: authorId, scope: 'author', slug: tagSlug(token.name) };
      const tag = await manager.getRepository(KnowledgeTagEntity).findOneBy(where);
      planned.push(
        tag
          ? toTagRef(tag)
          : {
              slug: tagSlug(token.name),
              name: token.name,
              scope: token.scope,
              work_id: token.scope === 'work' ? token.work_id : null
            }
      );
    }
    // merge / link_existing 预览展示「并集后的最终标签」，与确认结果一致
    if (!unionTargetId) return this.sortAndDedupeTagRefs(planned);
    const existing = (await loadTagRefsForEntries(manager, [unionTargetId])).get(unionTargetId) ?? [];
    return this.sortAndDedupeTagRefs([...existing, ...planned]);
  }

  /**
   * 确认阶段写入标签：三种提升方式都与既有标签做并集（不删已有标签），
   * 重复关联由主键/唯一约束兜底，因此幂等回放不会重复写标签。
   */
  private async writeCharacterTags(
    manager: EntityManager,
    authorId: string,
    entryId: string,
    novel: LoadedNovel,
    snapshot: NovelCharacterSnapshot,
    input: PromoteNovelCharacterInput,
    scope: CharacterPromotionResolvedTagScope
  ): Promise<KnowledgeTagRef[]> {
    const tokens = this.assembleTagTokens(
      snapshot,
      input,
      await this.loadInheritedTags(manager, novel.entry.id),
      scope
    );
    const linkRepo = manager.getRepository(KnowledgeEntryTagEntity);
    const existingLinks = await linkRepo.find({ where: { entry_id: entryId } });
    const linked = new Set(existingLinks.map((link) => link.tag_id));
    for (const token of tokens) {
      const [tag] = await ensureTags(
        manager,
        authorId,
        token.scope === 'work' ? 'work' : 'global',
        token.work_id,
        [token.name],
        token.category ? { category: token.category } : {}
      );
      if (!tag || linked.has(tag.id)) continue;
      await linkRepo.insert({ entry_id: entryId, tag_id: tag.id }).catch((err: { code?: string }) => {
        if (err?.code === '23505') return; // 并发/回放已关联：幂等
        throw err;
      });
      linked.add(tag.id);
    }

    const refs = (await loadTagRefsForEntries(manager, [entryId])).get(entryId) ?? [];
    await this.refreshSearchText(manager, entryId, refs);
    return refs;
  }

  /** 标签名参与 search_text，保持与条目创建/更新同口径（关键词检索可命中标签） */
  private async refreshSearchText(
    manager: EntityManager,
    entryId: string,
    refs: KnowledgeTagRef[]
  ): Promise<void> {
    const repo = manager.getRepository(KnowledgeEntryEntity);
    const entry = await repo.findOneBy({ id: entryId });
    if (!entry) return;
    entry.search_text = computeSearchText(
      entry.title,
      refs.map((ref) => ref.name),
      entry.structured as Record<string, unknown> | null,
      entry.original_text
    );
    await repo.save(entry);
  }

  private sortAndDedupeTagRefs(refs: KnowledgeTagRef[]): KnowledgeTagRef[] {
    const unique = new Map<string, KnowledgeTagRef>();
    for (const ref of refs) {
      const key = tagRefKey(ref);
      if (!unique.has(key)) unique.set(key, ref);
    }
    return [...unique.values()].sort(compareTagRef);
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
