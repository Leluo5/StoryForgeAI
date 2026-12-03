// M3c-3 知识库 T15 标签服务（改写旧 linker 相关逻辑）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §4.2、§2.2.3、§2.2.4
// 职责：标签 CRUD 与重命名（重命名批量刷新相关条目 search_text）；
//       标签删除级联清理条目关联，不删除条目本身；同名标签按库隔离（大小写不敏感）。
// 边界（L2 服务层）：纯数据访问 + 归属校验 + 业务规则；不写 controller 路由，不写前端。

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { KnowledgeTag } from '@storyforge/contracts';
import { knowledgeErrorCode } from '@storyforge/contracts';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { WorkEntity } from '../database/work.entity';
import { normalizeTitleKey } from './knowledge.service';
import {
  classifyTagCategory,
  isTagCategory,
  isTagStatus,
  tagSlug,
  toLegacyTagScope,
  toTagDomainScope,
  type LegacyTagScope,
  type TagCategory,
  type TagDomainScope,
  type TagStatus
} from './tag-domain';

// search_text 构成（与 entries.service 的 computeSearchText 一致，避免循环依赖）
const SEARCH_TEXT_ORIGINAL_MAX = 2000;

function extractStructuredSummary(structured: Record<string, unknown> | null): string {
  if (!structured) return '';
  const parts: string[] = [];
  if (Array.isArray(structured.sections)) {
    for (const s of structured.sections as Array<{ heading?: string; content?: string }>) {
      if (s.heading) parts.push(s.heading);
      if (s.content) parts.push(s.content);
    }
  }
  if (typeof structured.key_points === 'string') parts.push(structured.key_points);
  if (Array.isArray(structured.key_points)) {
    for (const k of structured.key_points as string[]) parts.push(k);
  }
  if (typeof structured.findings === 'string') parts.push(structured.findings);
  if (typeof structured.plot_summary === 'string') parts.push(structured.plot_summary);
  if (typeof structured.completion === 'string') parts.push(structured.completion);
  return parts.join(' ');
}

function computeSearchText(
  title: string,
  tagNames: string[],
  structured: Record<string, unknown> | null,
  originalText: string
): string {
  const excerpt = extractStructuredSummary(structured);
  const parts = [title, ...tagNames, excerpt, originalText.slice(0, SEARCH_TEXT_ORIGINAL_MAX)];
  return parts.filter((p) => p && p.length > 0).join(' ');
}

// T03 服务层错误码（契约层扩展在 T04；此处与现有 service 内联 code 风格一致）
const TAG_ERROR = {
  NOT_FOUND: 'KNOWLEDGE_TAG_NOT_FOUND',
  SCOPE_INVALID: 'KNOWLEDGE_TAG_SCOPE_INVALID',
  NAME_INVALID: 'KNOWLEDGE_TAG_NAME_INVALID',
  MERGE_SELF: 'KNOWLEDGE_TAG_MERGE_SELF',
  MERGE_CROSS_DOMAIN: 'KNOWLEDGE_TAG_MERGE_CROSS_DOMAIN',
  MERGE_SOURCE_MERGED: 'KNOWLEDGE_TAG_MERGE_SOURCE_MERGED',
  MERGE_TARGET_INACTIVE: 'KNOWLEDGE_TAG_MERGE_TARGET_INACTIVE',
  MERGE_SYSTEM_LOCKED: 'KNOWLEDGE_TAG_MERGE_SYSTEM_LOCKED',
  STATUS_MERGED: 'KNOWLEDGE_TAG_STATUS_MERGED',
  SYSTEM_LOCKED: 'KNOWLEDGE_TAG_SYSTEM_LOCKED'
} as const;

/** 双域标签视图（服务层内部结构；契约字段在 T04 扩展） */
export interface DomainTagView {
  id: string;
  name: string;
  slug: string;
  scope: TagDomainScope;
  work_id: string | null;
  category: TagCategory;
  description: string | null;
  is_system: boolean;
  is_pinned: boolean;
  status: TagStatus;
  merged_into_id: string | null;
  usage_count: number;
}

export interface CreateDomainTagInput {
  scope?: TagDomainScope;
  work_id?: string | null;
  name: string;
  category?: TagCategory;
  description?: string | null;
}

/** 更新双域标签可变字段（T04 PATCH 端点用；scope/work_id 不可变更） */
export interface UpdateDomainTagInput {
  name?: string;
  category?: TagCategory;
  description?: string | null;
  is_pinned?: boolean;
  status?: 'active' | 'disabled';
}

export interface TagSearchInput {
  q?: string;
  scope?: TagDomainScope;
  work_id?: string;
  category?: TagCategory;
  /** 默认 active；all 表示不过滤状态 */
  status?: TagStatus | 'all';
  page?: number;
  page_size?: number;
}

export interface TagSearchResult {
  items: DomainTagView[];
  total: number;
  page: number;
  page_size: number;
}

export interface TagMergeResult {
  from_id: string;
  to_id: string;
  /** 迁移到目标标签的关联数（已去重） */
  moved_links: number;
  /** 因目标已有同条目关联而被忽略的关联数 */
  dropped_links: number;
}

function toDomainTagView(tag: KnowledgeTagEntity, usageCount: number): DomainTagView {
  return {
    id: tag.id,
    name: tag.name,
    slug: tag.slug,
    scope: tag.scope as TagDomainScope,
    work_id: tag.work_id,
    category: tag.category as TagCategory,
    description: tag.description,
    is_system: tag.is_system,
    is_pinned: tag.is_pinned,
    status: tag.status as TagStatus,
    merged_into_id: tag.merged_into_id,
    usage_count: usageCount
  };
}

// 库归属校验：global 校验 owner_id；work 校验 works.author_id
async function assertOwnedLibrary(
  manager: EntityManager,
  authorId: string,
  scope: 'global' | 'work',
  workId?: string | null
): Promise<void> {
  if (scope === 'global') return;
  if (!workId) throw new NotFoundException('work_id is required for work scope');
  const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId });
  if (!work || work.author_id !== authorId) {
    throw new NotFoundException('Work not found or not owned by current author');
  }
}

@Injectable()
export class KnowledgeTagsService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  // 标签唯一性查询条件（双域：author=旧 global，work=旧 work；slug 即旧 name_key）
  private tagWhere(
    authorId: string,
    scope: LegacyTagScope,
    workId: string | null,
    slug: string
  ): { owner_id?: string; scope: 'author' | 'work'; work_id?: string; slug: string } {
    return scope === 'global'
      ? { owner_id: authorId, scope: 'author', slug }
      : { work_id: workId ?? '', scope: 'work', slug };
  }

  // ───────────────────────────── 标签列表（含条目数） ─────────────────────────────

  async listTags(
    authorId: string,
    scope: 'global' | 'work',
    workId?: string
  ): Promise<KnowledgeTag[]> {
    const repo = this.dataSource.getRepository(KnowledgeTagEntity);
    const where = scope === 'global'
      ? { owner_id: authorId, scope: 'author' as const }
      : { work_id: workId ?? '', scope: 'work' as const };
    const tags = await repo.find({ where, order: { name: 'ASC' } });

    // 条目数一次聚合查询（T03：避免逐标签 N+1；软删条目不计入）
    const usage = await this.countEntriesByTag(tags.map((tag) => tag.id));
    return tags.map((tag) => ({ id: tag.id, name: tag.name, entry_count: usage[tag.id] ?? 0 }));
  }

  // ───────────────────────────── 新建标签 ─────────────────────────────

  async createTag(
    authorId: string,
    input: { scope: 'global' | 'work'; work_id?: string; name: string }
  ): Promise<KnowledgeTag> {
    return this.dataSource.transaction(async (manager) => {
      await assertOwnedLibrary(manager, authorId, input.scope, input.work_id);
      const name = input.name.trim();
      if (!name) throw new NotFoundException('Tag name is required');
      const nameKey = normalizeTitleKey(name);
      const repo = manager.getRepository(KnowledgeTagEntity);
      const where = this.tagWhere(authorId, input.scope, input.work_id ?? null, nameKey);
      const existing = await repo.findOneBy(where);
      if (existing) {
        throw new ConflictException({
          code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
          message: '同名标签已存在',
          details: { tag_id: existing.id }
        });
      }
      const tag = repo.create({
        id: randomUUID(),
        owner_id: authorId,
        scope: toTagDomainScope(input.scope),
        work_id: input.scope === 'work' ? (input.work_id ?? '') : null,
        slug: nameKey,
        name
      });
      await repo.save(tag).catch((err: { code?: string }) => {
        // 并发同名：唯一索引冲突则重查并报 409
        if (err?.code === '23505') {
          throw new ConflictException({
            code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
            message: '同名标签已存在',
            details: {}
          });
        }
        throw err;
      });
      return { id: tag.id, name: tag.name, entry_count: 0 };
    });
  }

  // ───────────────────────────── 重命名（刷新相关条目 search_text） ─────────────────────────────

  async renameTag(authorId: string, tagId: string, newName: string): Promise<KnowledgeTag> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeTagEntity);
      const tag = await repo.findOneBy({ id: tagId });
      if (!tag || tag.owner_id !== authorId) {
        throw new NotFoundException('Tag not found');
      }
      const name = newName.trim();
      if (!name) throw new NotFoundException('Tag name is required');
      const nameKey = normalizeTitleKey(name);

      // 同名（不同标签）冲突：排除自身
      const dupWhere = this.tagWhere(authorId, toLegacyTagScope(tag.scope), tag.work_id, nameKey);
      const dup = await repo.findOne({ where: { ...dupWhere, id: Not(tag.id) } });
      if (dup) {
        throw new ConflictException({
          code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
          message: '同名标签已存在',
          details: { tag_id: dup.id }
        });
      }

      const oldName = tag.name;
      // 设计 §4.3：slug 不随重命名变化，避免历史引用失效
      tag.name = name;
      await repo.save(tag).catch((err: { code?: string }) => {
        if (err?.code === '23505') {
          throw new ConflictException({
            code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
            message: '同名标签已存在',
            details: {}
          });
        }
        throw err;
      });

      // 刷新绑定该标签的所有条目 search_text（名称变了，标签名进入 search_text）
      const bound = await manager.getRepository(KnowledgeEntryTagEntity).find({ where: { tag_id: tag.id } });
      if (bound.length > 0) {
        const entryIds = bound.map((b) => b.entry_id);
        await this.refreshSearchTextForEntries(manager, entryIds);
      }

      const count = bound.length;
      return { id: tag.id, name: tag.name, entry_count: count };
    });
  }

  // ───────────────────────────── 删除标签（级联清理，不删条目） ─────────────────────────────

  async deleteTag(authorId: string, tagId: string): Promise<{ ok: true }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeTagEntity);
      const tag = await repo.findOneBy({ id: tagId });
      if (!tag || tag.owner_id !== authorId) {
        throw new NotFoundException('Tag not found');
      }
      // 设计 §4.3：系统标签只能禁用，不能删除
      if (tag.is_system) {
        throw new ConflictException({
          code: TAG_ERROR.SYSTEM_LOCKED,
          message: '系统标签只能禁用，不能删除',
          details: { tag_id: tag.id }
        });
      }
      // 记录绑定条目以刷新 search_text
      const bound = await manager.getRepository(KnowledgeEntryTagEntity).find({ where: { tag_id: tag.id } });
      const entryIds = bound.map((b) => b.entry_id);
      // FK ON DELETE CASCADE 清理 entry_tags；显式 delete 保证删除顺序
      await manager.getRepository(KnowledgeEntryTagEntity).delete({ tag_id: tag.id });
      await repo.remove(tag);
      if (entryIds.length > 0) {
        await this.refreshSearchTextForEntries(manager, entryIds);
      }
      return { ok: true };
    });
  }

  // 对一组条目重算 search_text（读取各条目全部标签名后重算）
  private async refreshSearchTextForEntries(
    manager: EntityManager,
    entryIds: string[]
  ): Promise<void> {
    const entryRepo = manager.getRepository(KnowledgeEntryEntity);
    const etRepo = manager.getRepository(KnowledgeEntryTagEntity);
    const tagRepo = manager.getRepository(KnowledgeTagEntity);
    for (const entryId of entryIds) {
      const entry = await entryRepo.findOneBy({ id: entryId });
      if (!entry) continue;
      const rows = await etRepo.find({ where: { entry_id: entryId } });
      const tagIds = rows.map((r) => r.tag_id);
      const tags = tagIds.length > 0 ? await tagRepo.find({ where: { id: In(tagIds) } }) : [];
      const tagNames = tags.map((t) => t.name).sort();
      entry.search_text = computeSearchText(entry.title, tagNames, entry.structured, entry.original_text);
      await entryRepo.save(entry);
    }
  }

  // ═══════════════ T03 双域服务：分域 / 分类 / 合并 / 禁用 / 搜索 / 使用计数 ═══════════════

  private async assertWorkOwned(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId });
    if (!work || work.author_id !== authorId) {
      throw new NotFoundException({
        code: TAG_ERROR.NOT_FOUND,
        message: '作品不存在或无权访问',
        details: { work_id: workId }
      });
    }
  }

  // 读取归属标签：作者域校验 owner_id；作品域额外校验作品属于当前作者
  private async mustFindOwnedTag(
    manager: EntityManager,
    authorId: string,
    tagId: string
  ): Promise<KnowledgeTagEntity> {
    const tag = await manager.getRepository(KnowledgeTagEntity).findOneBy({ id: tagId });
    if (!tag || tag.owner_id !== authorId) {
      throw new NotFoundException({
        code: TAG_ERROR.NOT_FOUND,
        message: '标签不存在',
        details: { tag_id: tagId }
      });
    }
    if (tag.scope === 'work') {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: tag.work_id ?? '' });
      if (!work || work.author_id !== authorId) {
        throw new NotFoundException({
          code: TAG_ERROR.NOT_FOUND,
          message: '标签不存在',
          details: { tag_id: tagId }
        });
      }
    }
    return tag;
  }

  /**
   * 新建双域标签（T03 服务层；HTTP 端点与契约在 T04）。
   * - scope 缺省 author；author 不允许 work_id；work 必须 work_id 且作品归当前作者。
   * - category 缺省按系统词表分类，未命中落 custom。
   * - 同域同 slug 冲突 → 409 KNOWLEDGE_TAG_NAME_EXISTS。
   */
  async createDomainTag(authorId: string, input: CreateDomainTagInput): Promise<DomainTagView> {
    const name = input.name.trim();
    if (!name) {
      throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能为空' });
    }
    if (name.length > 40) {
      throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能超过 40 字' });
    }
    if (input.category !== undefined && !isTagCategory(input.category)) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '非法的标签分类',
        details: { category: input.category }
      });
    }
    if (input.description && input.description.length > 200) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '标签说明不能超过 200 字'
      });
    }

    const scope: TagDomainScope = input.scope ?? 'author';
    const workId = input.work_id ?? null;

    if (scope === 'author' && workId !== null) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '作者域标签不能指定 work_id'
      });
    }
    if (scope === 'work' && !workId) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '作品域标签必须指定 work_id'
      });
    }

    return this.dataSource.transaction(async (manager) => {
      if (scope === 'work') {
        await this.assertWorkOwned(manager, authorId, workId as string);
      }
      const slug = tagSlug(name);
      if (!slug) {
        throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能为空' });
      }
      if (slug.length > 40) {
        throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能超过 40 字' });
      }

      const repo = manager.getRepository(KnowledgeTagEntity);
      const where = scope === 'author'
        ? { owner_id: authorId, scope: 'author' as const, slug }
        : { work_id: workId as string, scope: 'work' as const, slug };
      const existing = await repo.findOneBy(where);
      if (existing) {
        throw new ConflictException({
          code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
          message: '同名标签已存在',
          details: { tag_id: existing.id }
        });
      }

      const tag = repo.create({
        id: randomUUID(),
        owner_id: authorId,
        scope,
        work_id: scope === 'work' ? workId : null,
        slug,
        name,
        category: input.category ?? classifyTagCategory(name),
        description: input.description ?? null,
        is_system: false,
        is_pinned: false,
        status: 'active',
        merged_into_id: null
      });
      await repo.save(tag).catch((err: { code?: string }) => {
        if (err?.code === '23505') {
          throw new ConflictException({
            code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
            message: '同名标签已存在',
            details: {}
          });
        }
        throw err;
      });
      return toDomainTagView(tag, 0);
    });
  }

  /**
   * 合并标签（T03；端点与契约在 T04）。
   * 同域同库才可合并：author 同 owner、work 同 work_id；跨域 / 跨作品 / 自合并 → 400。
   * 源已 merged、目标非 active、源为系统标签 → 409。
   * 关联迁移去重（同条目已有目标关联则保留一条），刷新受影响条目 search_text，
   * 源标签保留并标记 status='merged'、merged_into_id=目标，is_system 保持原值（用户标签为 false）。
   */
  async mergeTags(authorId: string, sourceId: string, targetId: string): Promise<TagMergeResult> {
    if (sourceId === targetId) {
      throw new BadRequestException({
        code: TAG_ERROR.MERGE_SELF,
        message: '不能与自己合并',
        details: { tag_id: sourceId }
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeTagEntity);
      const source = await this.mustFindOwnedTag(manager, authorId, sourceId);
      const target = await this.mustFindOwnedTag(manager, authorId, targetId);

      if (source.status === 'merged') {
        throw new ConflictException({
          code: TAG_ERROR.MERGE_SOURCE_MERGED,
          message: '源标签已被合并',
          details: { tag_id: source.id, merged_into_id: source.merged_into_id }
        });
      }
      if (target.status !== 'active') {
        throw new ConflictException({
          code: TAG_ERROR.MERGE_TARGET_INACTIVE,
          message: '目标标签不可用（需为 active）',
          details: { tag_id: target.id, status: target.status }
        });
      }
      // 系统标签只能禁用，不能通过合并变相删除
      if (source.is_system) {
        throw new ConflictException({
          code: TAG_ERROR.MERGE_SYSTEM_LOCKED,
          message: '系统标签不能合并，只能禁用',
          details: { tag_id: source.id }
        });
      }
      if (source.scope !== target.scope) {
        throw new BadRequestException({
          code: TAG_ERROR.MERGE_CROSS_DOMAIN,
          message: '不能跨域合并标签',
          details: { source_scope: source.scope, target_scope: target.scope }
        });
      }
      if (source.scope === 'work' && source.work_id !== target.work_id) {
        throw new BadRequestException({
          code: TAG_ERROR.MERGE_CROSS_DOMAIN,
          message: '不能跨作品合并标签',
          details: { source_work_id: source.work_id, target_work_id: target.work_id }
        });
      }

      const etRepo = manager.getRepository(KnowledgeEntryTagEntity);
      const sourceLinks = await etRepo.find({ where: { tag_id: source.id } });
      const entryIds = [...new Set(sourceLinks.map((link) => link.entry_id))];

      let moved = 0;
      let dropped = 0;
      if (sourceLinks.length > 0) {
        const targetLinks = await etRepo.find({
          where: { tag_id: target.id, entry_id: In(entryIds) }
        });
        const targetEntryIds = new Set(targetLinks.map((link) => link.entry_id));
        const toInsert = sourceLinks.filter((link) => !targetEntryIds.has(link.entry_id));
        dropped = sourceLinks.length - toInsert.length;
        if (toInsert.length > 0) {
          await etRepo
            .createQueryBuilder()
            .insert()
            .into(KnowledgeEntryTagEntity)
            .values(
              toInsert.map((link) => ({
                entry_id: link.entry_id,
                tag_id: target.id,
                created_at: link.created_at
              }))
            )
            .orIgnore()
            .execute();
          moved = toInsert.length;
        }
        await etRepo.delete({ tag_id: source.id });
      }

      source.status = 'merged';
      source.merged_into_id = target.id;
      await repo.save(source);

      // 标签名变了（source → target），重算受影响条目的 search_text
      if (entryIds.length > 0) {
        await this.refreshSearchTextForEntries(manager, entryIds);
      }

      return { from_id: source.id, to_id: target.id, moved_links: moved, dropped_links: dropped };
    });
  }

  /** 禁用标签：不出现在可选列表，历史关联保留 */
  async disableTag(authorId: string, tagId: string): Promise<DomainTagView> {
    return this.setTagStatus(authorId, tagId, 'disabled');
  }

  /** 启用标签（disabled → active） */
  async enableTag(authorId: string, tagId: string): Promise<DomainTagView> {
    return this.setTagStatus(authorId, tagId, 'active');
  }

  private async setTagStatus(
    authorId: string,
    tagId: string,
    status: 'active' | 'disabled'
  ): Promise<DomainTagView> {
    return this.dataSource.transaction(async (manager) => {
      const tag = await this.mustFindOwnedTag(manager, authorId, tagId);
      if (tag.status === 'merged') {
        throw new ConflictException({
          code: TAG_ERROR.STATUS_MERGED,
          message: '已合并的标签不能切换状态',
          details: { tag_id: tag.id, merged_into_id: tag.merged_into_id }
        });
      }
      if (tag.status !== status) {
        tag.status = status;
        await manager.getRepository(KnowledgeTagEntity).save(tag);
      }
      const usage = await this.countEntriesByTag([tag.id], manager);
      return toDomainTagView(tag, usage[tag.id] ?? 0);
    });
  }

  /**
   * 更新双域标签可变字段（T04 PATCH 端点用）：改名 / 分类 / 说明 / 置顶 / 启用禁用。
   * - 不允许改域（scope/work_id 不在入参）；
   * - 已合并 → 409 STATUS_MERGED；系统标签改名称/分类/说明 → 409 SYSTEM_LOCKED；
   * - 改名不改 slug（历史引用稳定），仅刷新相关条目 search_text。
   */
  async updateDomainTag(
    authorId: string,
    tagId: string,
    input: UpdateDomainTagInput
  ): Promise<DomainTagView> {
    if (input.category !== undefined && !isTagCategory(input.category)) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '非法的标签分类',
        details: { category: input.category }
      });
    }
    if (input.description != null && input.description.length > 200) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '标签说明不能超过 200 字'
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeTagEntity);
      const tag = await this.mustFindOwnedTag(manager, authorId, tagId);

      if (tag.status === 'merged') {
        throw new ConflictException({
          code: TAG_ERROR.STATUS_MERGED,
          message: '已合并的标签不能修改',
          details: { tag_id: tag.id, merged_into_id: tag.merged_into_id }
        });
      }
      // 系统标签只能切换状态 / 置顶，名称、分类、说明不可改
      if (
        tag.is_system &&
        (input.name !== undefined || input.category !== undefined || input.description !== undefined)
      ) {
        throw new ConflictException({
          code: TAG_ERROR.SYSTEM_LOCKED,
          message: '系统标签只能切换状态或置顶',
          details: { tag_id: tag.id }
        });
      }

      let nameChanged = false;
      if (input.name !== undefined) {
        const name = input.name.trim();
        if (!name) {
          throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能为空' });
        }
        if (name.length > 40) {
          throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能超过 40 字' });
        }
        const slug = tagSlug(name);
        if (!slug) {
          throw new BadRequestException({ code: TAG_ERROR.NAME_INVALID, message: '标签名不能为空' });
        }
        const dupWhere = tag.scope === 'author'
          ? { owner_id: authorId, scope: 'author' as const, slug }
          : { work_id: tag.work_id as string, scope: 'work' as const, slug };
        const dup = await repo.findOne({ where: { ...dupWhere, id: Not(tag.id) } });
        if (dup) {
          throw new ConflictException({
            code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
            message: '同名标签已存在',
            details: { tag_id: dup.id }
          });
        }
        if (name !== tag.name) {
          tag.name = name; // 设计 §4.3：slug 不随重命名变化
          nameChanged = true;
        }
      }
      if (input.category !== undefined) tag.category = input.category;
      if (input.description !== undefined) tag.description = input.description;
      if (input.is_pinned !== undefined) tag.is_pinned = input.is_pinned;
      if (input.status !== undefined) tag.status = input.status;

      await repo.save(tag).catch((err: { code?: string }) => {
        if (err?.code === '23505') {
          throw new ConflictException({
            code: knowledgeErrorCode.KNOWLEDGE_TAG_NAME_EXISTS,
            message: '同名标签已存在',
            details: {}
          });
        }
        throw err;
      });

      if (nameChanged) {
        const bound = await manager
          .getRepository(KnowledgeEntryTagEntity)
          .find({ where: { tag_id: tag.id } });
        if (bound.length > 0) {
          await this.refreshSearchTextForEntries(manager, bound.map((b) => b.entry_id));
        }
      }

      const usage = await this.countEntriesByTag([tag.id], manager);
      return toDomainTagView(tag, usage[tag.id] ?? 0);
    });
  }

  /**
   * 标签搜索（管理页 / 选择器，T03 服务层）。
   * 按 name/slug 模糊、scope/work_id/category/status 过滤、分页；
   * 只返回当前作者可见域（作者域本人 + 本人作品的作品域），默认仅 active。
   */
  async searchTags(authorId: string, input: TagSearchInput = {}): Promise<TagSearchResult> {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.page_size ?? 20));
    const status = input.status ?? 'active';

    if (input.category !== undefined && !isTagCategory(input.category)) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '非法的标签分类',
        details: { category: input.category }
      });
    }
    if (status !== 'all' && !isTagStatus(status)) {
      throw new BadRequestException({
        code: TAG_ERROR.SCOPE_INVALID,
        message: '非法的标签状态',
        details: { status }
      });
    }

    const qb = this.dataSource
      .getRepository(KnowledgeTagEntity)
      .createQueryBuilder('t');

    if (input.scope === 'author') {
      qb.andWhere('t.scope = :scope AND t.owner_id = :authorId', { scope: 'author', authorId });
    } else if (input.scope === 'work') {
      if (!input.work_id) {
        throw new BadRequestException({
          code: TAG_ERROR.SCOPE_INVALID,
          message: '作品域标签查询必须指定 work_id'
        });
      }
      await this.assertWorkOwned(this.dataSource.manager, authorId, input.work_id);
      qb.andWhere('t.scope = :scope AND t.work_id = :workId', {
        scope: 'work',
        workId: input.work_id
      });
    } else {
      qb.andWhere(
        `(
           (t.scope = 'author' AND t.owner_id = :authorId)
           OR (t.scope = 'work' AND EXISTS (
             SELECT 1 FROM works w WHERE w.id = t.work_id AND w.author_id = :authorId
           ))
         )`,
        { authorId }
      );
    }

    if (status !== 'all') qb.andWhere('t.status = :status', { status });
    if (input.category !== undefined) {
      qb.andWhere('t.category = :category', { category: input.category });
    }
    const keyword = input.q?.trim();
    if (keyword) {
      qb.andWhere('(t.name ILIKE :kw OR t.slug ILIKE :kw)', { kw: `%${keyword}%` });
    }

    const total = await qb.getCount();
    const tags = await qb
      .orderBy('t.is_pinned', 'DESC')
      .addOrderBy('t.name', 'ASC')
      .addOrderBy('t.id', 'ASC')
      .offset((page - 1) * pageSize)
      .limit(pageSize)
      .getMany();

    const usage = await this.countEntriesByTag(tags.map((tag) => tag.id));
    return {
      items: tags.map((tag) => toDomainTagView(tag, usage[tag.id] ?? 0)),
      total,
      page,
      page_size: pageSize
    };
  }

  /**
   * 批量统计标签使用次数（tag → 未删除条目数）。
   * 单条 GROUP BY 查询，避免逐标签 N+1；返回未出现的标签不建键（调用方按 0 处理）。
   */
  async countEntriesByTag(
    tagIds: string[],
    manager: EntityManager = this.dataSource.manager
  ): Promise<Record<string, number>> {
    if (tagIds.length === 0) return {};
    const rows = await manager
      .getRepository(KnowledgeEntryTagEntity)
      .createQueryBuilder('ket')
      .innerJoin(KnowledgeEntryEntity, 'k', 'k.id = ket.entry_id AND k.deleted_at IS NULL')
      .select('ket.tag_id', 'tag_id')
      .addSelect('COUNT(*)', 'count')
      .where('ket.tag_id = ANY(:tagIds)', { tagIds })
      .groupBy('ket.tag_id')
      .getRawMany<{ tag_id: string; count: string }>();
    const result: Record<string, number> = {};
    for (const row of rows) result[row.tag_id] = Number(row.count);
    return result;
  }
}
