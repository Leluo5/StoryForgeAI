// M3c-3 知识库 T11 条目 CRUD 与 search_text 重算（改写旧 knowledge.service）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §5.1、§2.2.1、§4.1
//
// 边界（L2 服务层）：纯数据访问 + 归属校验 + 业务规则；不写 controller 路由，不写前端。
// 本服务聚焦条目生命周期（创建/读取/更新/软删/恢复/收藏/置顶/版本校验）与 search_text 重算；
// 标签本体按名复用（knowledge_tags），条目-标签关联写 knowledge_entry_tags；
// 标签服务、引用/副本、回收站彻底删除、四维检索、上传解析、导入导出分别由 T15~T20 实现。

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { createHash } from 'node:crypto';
import type {
  KnowledgeBatchTagsResponse,
  KnowledgeEntryCreateRequest,
  KnowledgeEntryDetail,
  KnowledgeEntryPatchRequest,
  KnowledgeEntrySummary,
  KnowledgeEntryTagsPatchResponse,
  KnowledgeEntryType,
  KnowledgeEntryVisibilityRequest,
  KnowledgeEntryVisibilityResponse,
  KnowledgeSearchQuery,
  KnowledgeSearchResponse,
  KnowledgeTagRef,
  FeatureSettingValue
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';
import { classifyEntryType } from './classify';
import { buildEntryFlags, buildEntryPreview } from './knowledge-preview';
import { env } from '../config/env';
import { normalizeTitleKey } from './knowledge.service';
import { clearNovelCharacterLinks } from './novel-character-links';
import { toTagDomainScope, tagSlug } from './tag-domain';
import { decodeCursor, encodeCursor, KNOWLEDGE_EXCERPT_MAX, KNOWLEDGE_TAG_COUNT_MAX } from '@storyforge/contracts';
import {
  KNOWLEDGE_TYPE_DETECTION,
  type KnowledgeTypeDetectionPort,
  type TypeDetectionResult
} from './knowledge-type-detection.port';
import { resolveDetection } from './knowledge-type-orchestrator';
import { FeatureSettingsService } from '../feature-settings/feature-settings.service';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import {
  DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS,
  resolveKnowledgeConfidenceThresholds,
  type KnowledgeConfidenceThresholds
} from '../feature-settings/feature-limits';

// ───────────────────────────── 内容哈希归一化（§2.2.1） ─────────────────────────────
// content_hash = sha256( NFKC(原文) → 统一换行(CRLF/CR→LF) → 去首尾空白 )
export function normalizeContentForHash(rawContent: string): string {
  return rawContent.normalize('NFKC').replace(/\r\n?/g, '\n').trim();
}

export function hashContent(rawContent: string): string {
  return createHash('sha256').update(normalizeContentForHash(rawContent), 'utf8').digest('hex');
}

// search_text 构成：标题 + 标签名 + 结构化摘要 + 原文前 2000 字（§2.2.1）
const SEARCH_TEXT_ORIGINAL_MAX = 2000;

/** 作品私有条目关闭态错误码（批次 3：门禁下沉到 service 以带上作品维度，码与响应形状不变） */
export const KNOWLEDGE_WORK_PRIVATE_DISABLED = 'KNOWLEDGE_WORK_PRIVATE_DISABLED';

// 从结构化结果提取摘要文本（各类型通用：取 sections 拼接 / 五要素 / 情节摘要 / completion）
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

// 计算 search_text 聚合值
// W18 T02：合并/撤销后需按目标条目重算，导出供 merge-actions.service 复用同一口径。
export function computeSearchText(
  title: string,
  tagNames: string[],
  structured: Record<string, unknown> | null,
  originalText: string
): string {
  const excerpt = extractStructuredSummary(structured);
  const parts = [
    title,
    ...tagNames,
    excerpt,
    originalText.slice(0, SEARCH_TEXT_ORIGINAL_MAX)
  ];
  return parts.filter((p) => p && p.length > 0).join(' ');
}

// 条目 → 摘要（列表 / 检索；不含原文）
// refWorkCount：M3c-5 T11 引用计数；仅 >0 时输出 `ref_work_count`（0 不显示）。
// W18 T04：KNOWLEDGE_PREVIEW 开启时附带服务端算好的 preview / flags（关闭时不输出，旧行为）。
function hasOutline(outline: unknown): boolean {
  if (!outline || typeof outline !== 'object' || Array.isArray(outline)) return false;
  return Object.values(outline as Record<string, unknown>).some(
    (value) => Array.isArray(value) && value.length > 0
  );
}

function toSummary(
  entity: KnowledgeEntryEntity,
  tagRefs: KnowledgeTagRef[],
  refWorkCount: number | undefined,
  previewEnabled: boolean
): KnowledgeEntrySummary {
  const tagNames = tagRefs.map((tag) => tag.name);
  return {
    kind: 'entry',
    id: entity.id,
    entry_type: entity.entry_type as KnowledgeEntryType,
    type_source: entity.type_source as KnowledgeEntrySummary['type_source'],
    // R09：type_confidence 为 numeric 列存 string|null（惯例 toFixed(2)），契约为 number|null → 转换
    ...(entity.type_confidence !== null ? { type_confidence: Number(entity.type_confidence) } : {}),
    title: entity.title,
    excerpt: entity.original_text.slice(0, KNOWLEDGE_EXCERPT_MAX),
    tags: tagNames,
    // D-5 C 标签双出参：与 tags 同序的标签引用
    tag_refs: tagRefs,
    structure_status: entity.structure_status as KnowledgeEntrySummary['structure_status'],
    ...(entity.outline_status ? { outline_status: entity.outline_status as KnowledgeEntrySummary['outline_status'] } : {}),
    favorite: entity.favorite,
    pinned: entity.pinned,
    // W18 T06 可见性：global 默认；work 为作品私有
    visibility: (entity.visibility ?? (entity.library_scope === 'work' ? 'work' : 'global')) as KnowledgeEntrySummary['visibility'],
    home_work_id: entity.home_work_id ?? null,
    ...(refWorkCount !== undefined && refWorkCount > 0 ? { ref_work_count: refWorkCount } : {}),
    ...(previewEnabled
      ? {
          preview: buildEntryPreview({
            entry_type: entity.entry_type,
            structured: entity.structured,
            original_text: entity.original_text,
            has_outline: hasOutline(entity.outline)
          }),
          flags: buildEntryFlags({
            ...(refWorkCount !== undefined ? { ref_work_count: refWorkCount } : {}),
            tag_count: tagNames.length,
            updated_at: entity.updated_at,
            structure_status: entity.structure_status,
            outline_status: entity.outline_status
          })
        }
      : {}),
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

// 条目 → 详情（含原文 / 结构化 / 大纲 / 版本）
function toDetail(
  entity: KnowledgeEntryEntity,
  tagRefs: KnowledgeTagRef[],
  refWorkCount: number | undefined,
  previewEnabled: boolean
): KnowledgeEntryDetail {
  const base = toSummary(entity, tagRefs, refWorkCount, previewEnabled);
  return {
    ...base,
    original_text: entity.original_text,
    structured: entity.structured as KnowledgeEntryDetail['structured'],
    outline: entity.outline as KnowledgeEntryDetail['outline'],
    version: entity.version,
    content_hash: entity.content_hash,
    ...(entity.source_entry_id ? { source_entry_id: entity.source_entry_id } : {})
  };
}

// ───────────────────────────── 引用计数（M3c-5 T11 / 02 §5.5） ─────────────────────────────
// 批量引用计数：一次 GROUP BY 返回每个 entry_id 被多少个「不同作品」引用（COUNT(DISTINCT work_id)）。
// - 空输入直接返回空 Map，不查库；
// - 无引用的条目不出现在 Map 中（调用方按 0 处理，并按需不输出字段）；
// - 权限：只统计 owner_id = 当前作者的引用行，跨作者数据不可见（复用现有 owner 过滤）。
export async function aggregateReferenceCounts(
  dataSource: DataSource,
  ownerId: string,
  entryIds: string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const ids = [...new Set(entryIds)];
  if (ids.length === 0) return counts;

  const rows = await dataSource
    .getRepository(KnowledgeWorkRefEntity)
    .createQueryBuilder('r')
    .select('r.entry_id', 'entry_id')
    .addSelect('COUNT(DISTINCT r.work_id)', 'ref_work_count')
    .where('r.owner_id = :ownerId', { ownerId })
    .andWhere('r.entry_id = ANY(:ids)', { ids })
    .groupBy('r.entry_id')
    .getRawMany<{ entry_id: string; ref_work_count: string }>();

  for (const row of rows) {
    counts.set(row.entry_id, Number(row.ref_work_count));
  }
  return counts;
}

// 归属校验（§5.1）：global 校验 owner_id；work 校验 works.author_id 且条目 work_id 一致
async function assertOwnedLibrary(
  manager: EntityManager,
  authorId: string,
  scope: 'global' | 'work',
  workId?: string
): Promise<void> {
  if (scope === 'global') return;
  if (!workId) throw new NotFoundException('work_id is required for work scope');
  const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId });
  if (!work || work.author_id !== authorId) {
    throw new NotFoundException('Work not found or not owned by current author');
  }
}

// 在事务内读取归属条目（含软删检查）
async function mustFindOwned(
  manager: EntityManager,
  authorId: string,
  entryId: string,
  scope: 'global' | 'work'
): Promise<KnowledgeEntryEntity> {
  const repo = manager.getRepository(KnowledgeEntryEntity);
  const entity = await repo.findOneBy({ id: entryId });
  if (!entity) throw new NotFoundException('Knowledge entry not found');
  if (entity.library_scope === 'global') {
    if (scope !== 'global') throw new NotFoundException('Knowledge entry not found');
    if (entity.owner_id !== authorId) throw new NotFoundException('Knowledge entry not found');
  } else {
    if (scope !== 'work') throw new NotFoundException('Knowledge entry not found');
    // 作品库条目：校验作品归属 + work_id 一致
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: entity.work_id ?? '' });
    if (!work || work.author_id !== authorId) throw new NotFoundException('Knowledge entry not found');
  }
  return entity;
}

// ───────────────────────── D-5 方案 C：标签双出参 ─────────────────────────
// 标签解析统一复用 tag-domain.slug 规则：slug 为归一化稳定键（与迁移 name_key 一致）。

export function toTagRef(tag: KnowledgeTagEntity): KnowledgeTagRef {
  return {
    slug: tag.slug,
    name: tag.name,
    scope: tag.scope === 'work' ? 'work' : 'author',
    work_id: tag.work_id ?? null
  };
}

// 与旧 `tags` 顺序一致：按 name 升序；同名双域标签再按 slug/scope/work_id 稳定排序
export function compareTagRef(a: KnowledgeTagRef, b: KnowledgeTagRef): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
  if (a.scope !== b.scope) return a.scope < b.scope ? -1 : 1;
  const aw = a.work_id ?? '';
  const bw = b.work_id ?? '';
  return aw < bw ? -1 : aw > bw ? 1 : 0;
}

/**
 * 批量读取条目标签引用（一次 entry_tags + 一次 tags 查询，避免 N+1）。
 * 返回 Map：每个入参 entryId 均有值（无标签为 []）；同一条目内按 tag id 去重后排序。
 */
export async function loadTagRefsForEntries(
  runner: DataSource | EntityManager,
  entryIds: string[]
): Promise<Map<string, KnowledgeTagRef[]>> {
  const refs = new Map<string, KnowledgeTagRef[]>();
  const ids = [...new Set(entryIds)];
  for (const id of ids) refs.set(id, []);
  if (ids.length === 0) return refs;

  const links = await runner
    .getRepository(KnowledgeEntryTagEntity)
    .find({ where: { entry_id: In(ids) } });
  if (links.length === 0) return refs;

  const tagIds = [...new Set(links.map((link) => link.tag_id))];
  const tags = await runner.getRepository(KnowledgeTagEntity).find({ where: { id: In(tagIds) } });
  const tagById = new Map(tags.map((tag) => [tag.id, tag]));

  const byEntry = new Map<string, Map<string, KnowledgeTagEntity>>();
  for (const link of links) {
    const tag = tagById.get(link.tag_id);
    if (!tag) continue;
    let entryTags = byEntry.get(link.entry_id);
    if (!entryTags) {
      entryTags = new Map();
      byEntry.set(link.entry_id, entryTags);
    }
    if (!entryTags.has(tag.id)) entryTags.set(tag.id, tag);
  }
  for (const [entryId, entryTags] of byEntry) {
    refs.set(entryId, [...entryTags.values()].map(toTagRef).sort(compareTagRef));
  }
  return refs;
}

// 解析输入标签 token：展示名与 slug 均按 tagSlug() 归一化后命中既有标签（slug 优先），
// 未命中才以输入值作展示名新建；同一归一化 slug 在一次请求内只解析一次（首次出现优先）。
async function resolveTags(
  manager: EntityManager,
  authorId: string,
  scope: 'global' | 'work',
  workId: string | null,
  tokens: string[]
): Promise<KnowledgeTagEntity[]> {
  const tagRepo = manager.getRepository(KnowledgeTagEntity);
  const result: KnowledgeTagEntity[] = [];
  const seen = new Set<string>();
  for (const rawToken of tokens) {
    const value = rawToken.trim();
    if (!value) continue;
    const slug = tagSlug(value);
    if (!slug) continue;
    const where = scope === 'global'
      ? { owner_id: authorId, scope: 'author' as const, slug }
      : { work_id: workId ?? '', scope: 'work' as const, slug };
    let tag = await tagRepo.findOneBy(where);
    if (!tag) {
      tag = tagRepo.create({
        id: crypto.randomUUID(),
        owner_id: authorId,
        scope: toTagDomainScope(scope),
        work_id: scope === 'work' ? (workId ?? '') : null,
        slug,
        name: value
      });
      tag = await tagRepo.save(tag).catch((err: { code?: string }) => {
        // 并发同名：唯一索引冲突则重查
        if (err?.code === '23505') return tagRepo.findOneByOrFail(where);
        throw err;
      });
    }
    if (seen.has(tag.id)) continue; // name 与 slug 指向同一标签：保留首次解析结果
    seen.add(tag.id);
    result.push(tag);
  }
  return result;
}

// 重置条目标签关联为给定标签集
async function replaceEntryTags(
  manager: EntityManager,
  entryId: string,
  authorId: string,
  scope: 'global' | 'work',
  workId: string | null,
  names: string[]
): Promise<KnowledgeTagRef[]> {
  const linkRepo = manager.getRepository(KnowledgeEntryTagEntity);
  await linkRepo.delete({ entry_id: entryId });
  if (names.length === 0) return [];
  const tags = await resolveTags(manager, authorId, scope, workId, names);
  for (const tag of tags) {
    await linkRepo.insert({ entry_id: entryId, tag_id: tag.id }).catch((err: { code?: string }) => {
      if (err?.code === '23505') return; // 已存在
      throw err;
    });
  }
  return tags.map(toTagRef).sort(compareTagRef);
}

// 接口契约 §5.4：标签可传 slug 或展示名，统一走 tagSlug() 归一（与 D-5 方案 C 同口径）
function normalizeTagSlug(value: string): string {
  return tagSlug(value);
}

/**
 * 增量修改条目标签：只对关联表做差量增删，不重置全部标签；标签主数据同库同名复用。
 * 集合语义 `(当前 ∪ add) \ remove`，同批 add/remove 同名时 remove 生效。
 */
async function applyIncrementalEntryTags(
  manager: EntityManager,
  entryId: string,
  authorId: string,
  scope: 'global' | 'work',
  workId: string | null,
  add: string[],
  remove: string[]
): Promise<{ tags: string[]; changed: boolean }> {
  const tagRepo = manager.getRepository(KnowledgeTagEntity);
  const linkRepo = manager.getRepository(KnowledgeEntryTagEntity);

  const removeSlugs = new Set(remove.map(normalizeTagSlug).filter(Boolean));
  const addTokens = add
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !removeSlugs.has(normalizeTagSlug(token)));
  const added = await resolveTags(manager, authorId, scope, workId, addTokens);

  const links = await linkRepo.find({ where: { entry_id: entryId } });
  const currentTags = links.length
    ? await tagRepo.find({ where: { id: In(links.map((link) => link.tag_id)) } })
    : [];
  const currentSlugs = new Set(currentTags.map((tag) => tag.slug));
  const tagBySlug = new Map<string, KnowledgeTagEntity>();
  for (const tag of [...currentTags, ...added]) tagBySlug.set(tag.slug, tag);

  const desiredSlugs = new Set(currentSlugs);
  for (const tag of added) desiredSlugs.add(tag.slug);
  for (const slug of removeSlugs) desiredSlugs.delete(slug);

  // 标签总数不超过契约上限（列表/详情 tags 数组 max 20，超限会让客户端解析失败）
  if (desiredSlugs.size > KNOWLEDGE_TAG_COUNT_MAX) {
    throw new UnprocessableEntityException({
      code: 'KNOWLEDGE_TAG_TOO_MANY',
      message: `标签数量不能超过 ${KNOWLEDGE_TAG_COUNT_MAX} 个`,
      max: KNOWLEDGE_TAG_COUNT_MAX
    });
  }

  const toRemove = currentTags.filter((tag) => !desiredSlugs.has(tag.slug));
  if (toRemove.length > 0) {
    await linkRepo.delete({ entry_id: entryId, tag_id: In(toRemove.map((tag) => tag.id)) });
  }

  const toInsert = [...desiredSlugs].filter((slug) => !currentSlugs.has(slug));
  for (const slug of toInsert) {
    const tag = tagBySlug.get(slug);
    if (!tag) continue;
    await linkRepo.insert({ entry_id: entryId, tag_id: tag.id }).catch((err: { code?: string }) => {
      if (err?.code === '23505') return;
      throw err;
    });
  }

  const tagRefs = (await loadTagRefsForEntries(manager, [entryId])).get(entryId) ?? [];
  return {
    tags: tagRefs.map((tag) => tag.name),
    changed: toRemove.length > 0 || toInsert.length > 0
  };
}

@Injectable()
export class KnowledgeEntriesService {
  private readonly logger = new Logger(KnowledgeEntriesService.name);

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    /** R06 类型判定端口（可选注入：无凭据/测试缺省时走规则兜底 R07） */
    @Optional() @Inject(KNOWLEDGE_TYPE_DETECTION) private readonly typeDetection?: KnowledgeTypeDetectionPort,
    /** W28：类型识别两段阈值按作者生效值；缺省注入时回落到注册表默认（0.75 / 0.5） */
    @Optional()
    @Inject(FeatureSettingsService)
    private readonly featureSettings: FeatureSettingsService | null = null,
    /** 批次 2：KNOWLEDGE_PREVIEW 运行态开关；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /**
   * KNOWLEDGE_PREVIEW（批次 2 只读开关）：
   * 有 RuntimeFlagsService 时走 `isEnabled('KNOWLEDGE_PREVIEW', { authorId, workId })`（支持按作品灰度）；
   * `RUNTIME_FLAGS_ENABLED=false` 或未注入（单测 `new KnowledgeEntriesService(dataSource)`）时等价 env 直读。
   */
  private async resolvePreviewEnabled(authorId: string, workId?: string | null): Promise<boolean> {
    if (!this.runtimeFlags) return env.KNOWLEDGE_PREVIEW;
    return this.runtimeFlags.isEnabled('KNOWLEDGE_PREVIEW', { authorId, workId: workId ?? undefined });
  }

  /**
   * KNOWLEDGE_WORK_PRIVATE（批次 3 写路径开关）：
   * 有 RuntimeFlagsService 时走 `isEnabled('KNOWLEDGE_WORK_PRIVATE', { authorId, workId })`（按作品灰度）；
   * `RUNTIME_FLAGS_ENABLED=false` 或未注入（单测 `new KnowledgeEntriesService(dataSource)`）时等价 env 直读。
   */
  private async resolveWorkPrivateEnabled(authorId: string, workId?: string | null): Promise<boolean> {
    if (!this.runtimeFlags) return env.KNOWLEDGE_WORK_PRIVATE;
    return this.runtimeFlags.isEnabled('KNOWLEDGE_WORK_PRIVATE', { authorId, workId: workId ?? undefined });
  }

  /**
   * 读取作者级类型识别两段阈值（W28）。
   * 未注入 FeatureSettingsService（单测）或读取失败（DB 异常）→ 注册表默认，不阻断创建。
   */
  private async readConfidenceThresholds(authorId: string): Promise<KnowledgeConfidenceThresholds> {
    if (!this.featureSettings) return DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS;
    try {
      const [auto, confirm] = await Promise.all([
        this.featureSettings.getEffectiveValue(authorId, 'knowledge.confidence_auto_threshold'),
        this.featureSettings.getEffectiveValue(authorId, 'knowledge.confidence_confirm_threshold')
      ]);
      const values: Partial<
        Record<'knowledge.confidence_auto_threshold' | 'knowledge.confidence_confirm_threshold', FeatureSettingValue>
      > = {};
      if (auto !== undefined) values['knowledge.confidence_auto_threshold'] = auto;
      if (confirm !== undefined) values['knowledge.confidence_confirm_threshold'] = confirm;
      return resolveKnowledgeConfidenceThresholds(values);
    } catch (error) {
      this.logger.warn(`读取类型识别阈值失败，回落默认值：${String((error as Error)?.message ?? error)}`);
      return DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS;
    }
  }

  /**
   * 批量引用计数（M3c-5 T11）：给定一批 entry_id，返回每个条目被多少个不同作品引用。
   * 单条聚合查询（GROUP BY），不随条目数产生 N+1；空数组返回空 Map 且不查库。
   */
  async countReferencesByEntryIds(
    ownerId: string,
    entryIds: string[]
  ): Promise<Map<string, number>> {
    return aggregateReferenceCounts(this.dataSource, ownerId, entryIds);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 创建（粘贴录入；同步建条目 + 标签 + 入队结构化由 T12 处理）
  // ═══════════════════════════════════════════════════════════════════

  async createEntry(authorId: string, input: KnowledgeEntryCreateRequest): Promise<KnowledgeEntryDetail> {
    // W28：类型识别两段阈值按作者生效值（未注入/读取失败 → 注册表默认，行为不变）
    const confidenceThresholds = await this.readConfidenceThresholds(authorId);
    // 批次 3：作品私有开关按「作者 + 作品」双约束解析（作品维度取入参 home_work_id/work_id）
    const workPrivateEnabled = await this.resolveWorkPrivateEnabled(
      authorId,
      input.home_work_id ?? input.work_id
    );
    return this.dataSource.transaction(async (manager) => {
      // W18 T06 可见性：开关开启时显式 visibility='work' + home_work_id 可建作品私有条目；
      // 关闭时沿用旧口径（scope='work' 即作品库条目），入参 visibility/home_work_id 被忽略。
      const privateRequested =
        workPrivateEnabled &&
        (input.visibility === 'work' || input.home_work_id !== undefined);
      const effectiveScope: 'global' | 'work' = privateRequested
        ? 'work'
        : input.scope === 'work'
          ? 'work'
          : 'global';
      const homeWorkId =
        effectiveScope === 'work' ? (input.home_work_id ?? input.work_id ?? null) : null;
      if (effectiveScope === 'work' && privateRequested && !homeWorkId) {
        throw new BadRequestException({
          code: 'KNOWLEDGE_VISIBILITY_WORK_REQUIRED',
          message: '作品私有条目必须指定 home_work_id'
        });
      }
      await assertOwnedLibrary(manager, authorId, effectiveScope, homeWorkId ?? input.work_id);
      const workId = effectiveScope === 'work' ? homeWorkId : null;
      const previewEnabled = await this.resolvePreviewEnabled(authorId, workId);

      // 类型识别（R08 判定编排）：用户手选优先；有凭据走 R06 LLM，否则 R07 规则兜底；三段阈值分流。
      // 创建路径无确认框交互，中置信区间默认接受（auto）；改判/弹框交互由 R09/R11 前端负责。
      let typeSource: 'auto' | 'manual' | 'user_override' = 'manual';
      let typeConfidence: number | null = null;

      // ① 用户手选：最高优先级，直接采用（manual）
      if (input.entry_type) {
        // ② 手选来源落 manual（不覆盖用户指定）
      }

      // ③ 编排：手选 / LLM / 规则兜底 + 阈值分流（纯函数，LLM 调用先 await）
      let detection: TypeDetectionResult | undefined;
      if (!input.entry_type && this.typeDetection) {
        try {
          detection = await this.typeDetection.detectType({
            ...(input.title !== undefined ? { title: input.title } : {}),
            rawContent: input.text
          });
        } catch {
          // ⑤ LLM 调用抛错 → 静默回退规则路径（不向客户端报错）
          detection = undefined;
        }
      }
      const resolution = resolveDetection({
        ...(input.entry_type !== undefined ? { manualType: input.entry_type } : {}),
        ...(detection !== undefined ? { detection } : {}),
        thresholds: confidenceThresholds,
        fallbackInput: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          rawContent: input.text
        }
      });
      const entryType = resolution.type;
      typeSource = resolution.type_source;
      typeConfidence = resolution.type_confidence;

      const contentHash = hashContent(input.text);
      const title = (input.title ?? '').trim() || '未命名条目';

      // 去重：库级 / 作品级唯一索引命中 → 409
      const repo = manager.getRepository(KnowledgeEntryEntity);
      const dupWhere = effectiveScope === 'global'
        ? { owner_id: authorId, content_hash: contentHash, library_scope: 'global' as const, deleted_at: IsNull() }
        : { work_id: workId ?? '', content_hash: contentHash, library_scope: 'work' as const, deleted_at: IsNull() };
      const duplicate = await repo.findOneBy(dupWhere);
      if (duplicate) {
        throw new ConflictException({
          code: 'KNOWLEDGE_ENTRY_DUPLICATE',
          message: 'Duplicate knowledge entry',
          details: { content_hash: contentHash, entry_id: duplicate.id }
        });
      }

      const entity = repo.create();
      entity.id = crypto.randomUUID();
      entity.owner_id = authorId;
      entity.library_scope = effectiveScope;
      entity.work_id = workId;
      entity.visibility = effectiveScope === 'work' ? 'work' : 'global';
      entity.home_work_id = workId;
      entity.entry_type = entryType;
      entity.type_source = typeSource;
      // numeric(3,2) 列按实体惯例存 string | null
      entity.type_confidence = typeConfidence !== null ? typeConfidence.toFixed(2) : null;
      entity.title = title;
      entity.title_key = normalizeTitleKey(title);
      entity.original_text = input.text;
      entity.content_hash = contentHash;
      entity.search_text = '';
      entity.structure_status = 'pending';
      entity.outline_status = null;
      entity.favorite = false;
      entity.pinned = false;
      entity.pinned_at = null;
      entity.origin = 'manual';
      entity.source_entry_id = null;
      entity.version = 1;
      entity.deleted_at = null;
      entity.deleted_by = null;

      try {
        await repo.save(entity);
      } catch (err) {
        const e = err as { code?: string };
        if (e?.code === '23505') {
          throw new ConflictException({
            code: 'KNOWLEDGE_ENTRY_DUPLICATE',
            message: 'Duplicate knowledge entry',
            details: { content_hash: contentHash }
          });
        }
        throw err;
      }

      const tagRefs = await replaceEntryTags(
        manager,
        entity.id,
        authorId,
        effectiveScope,
        workId,
        input.tags ?? []
      );

      // 初始 search_text
      entity.search_text = computeSearchText(
        title,
        tagRefs.map((tag) => tag.name),
        entity.structured,
        entity.original_text
      );
      await repo.save(entity);

      return toDetail(entity, tagRefs, undefined, previewEnabled);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 读取（详情按 library_scope 权限）
  // ═══════════════════════════════════════════════════════════════════

  async getEntry(
    authorId: string,
    entryId: string,
    opts: { scope: 'global' | 'work' }
  ): Promise<KnowledgeEntryDetail> {
    return this.dataSource.transaction(async (manager) => {
      const entity = await mustFindOwned(manager, authorId, entryId, opts.scope);
      if (entity.deleted_at) throw new NotFoundException('Knowledge entry not found');
      const previewEnabled = await this.resolvePreviewEnabled(authorId, entity.work_id);
      const tagRefs = (await loadTagRefsForEntries(manager, [entity.id])).get(entity.id) ?? [];
      // T11：详情同样返回引用计数（0 时不输出字段）
      const refCounts = await this.countReferencesByEntryIds(authorId, [entity.id]);
      return toDetail(entity, tagRefs, refCounts.get(entity.id), previewEnabled);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 更新（乐观锁 + search_text 重算 + 标签差异）
  // ═══════════════════════════════════════════════════════════════════

  async updateEntry(
    authorId: string,
    entryId: string,
    patch: KnowledgeEntryPatchRequest
  ): Promise<KnowledgeEntryDetail> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeEntryEntity);
      const entity = await repo.findOneBy({ id: entryId });
      if (!entity || entity.deleted_at) throw new NotFoundException('Knowledge entry not found');
      const previewEnabled = await this.resolvePreviewEnabled(authorId, entity.work_id);

      // 乐观锁（§4.1 / §8.2）：expected_version 与当前版本不符 → 409
      if (patch.expected_version !== undefined && patch.expected_version !== entity.version) {
        throw new ConflictException({
          code: 'KNOWLEDGE_VERSION_CONFLICT',
          message: 'Knowledge entry version conflict',
          details: { current_version: entity.version }
        });
      }

      const scope = entity.library_scope as 'global' | 'work';
      const workId = entity.work_id;

      // 归属校验（作品库再校验作品归属）
      if (scope === 'work') {
        const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId ?? '' });
        if (!work || work.author_id !== authorId) throw new NotFoundException('Knowledge entry not found');
      } else if (entity.owner_id !== authorId) {
        throw new NotFoundException('Knowledge entry not found');
      }

      let dirty = false;
      if (patch.title !== undefined) {
        entity.title = patch.title.trim() || '未命名条目';
        entity.title_key = normalizeTitleKey(entity.title);
        dirty = true;
      }
      if (patch.original_text !== undefined) {
        entity.original_text = patch.original_text;
        entity.content_hash = hashContent(patch.original_text);
        dirty = true;
      }
      if (patch.structured !== undefined) {
        entity.structured = patch.structured as Record<string, unknown>;
        entity.structure_status = 'ready';
        dirty = true;
      }
      if (patch.outline !== undefined) {
        entity.outline = patch.outline as Record<string, unknown>;
        entity.outline_status = 'ready';
        dirty = true;
      }
      if (patch.entry_type !== undefined) {
        // 改判（R08）：用户覆盖类型 → type_source='user_override'；触发重新结构化（structure_status='pending'，
        // 由 job worker 消费重跑 restructure）。成功前保留旧 structured/outline（R05 降级口径：仅失败才降级）。
        entity.entry_type = patch.entry_type;
        entity.type_source = 'user_override';
        entity.type_confidence = null;
        entity.structure_status = 'pending';
        dirty = true;
      }

      let tagRefs = (await loadTagRefsForEntries(manager, [entity.id])).get(entity.id) ?? [];
      if (patch.tags !== undefined) {
        tagRefs = await replaceEntryTags(manager, entity.id, authorId, scope, workId, patch.tags);
        dirty = true;
      }

      if (dirty) {
        entity.version += 1;
        entity.search_text = computeSearchText(
          entity.title,
          tagRefs.map((tag) => tag.name),
          entity.structured,
          entity.original_text
        );
        await repo.save(entity);
      }

      return toDetail(entity, tagRefs, undefined, previewEnabled);
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // 接口契约 §5.4：条目标签增量（避免全量重写 tags）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 单条增量：只增删关联，不覆盖其余标签。
   * 归属校验复用条目级口径（global 校验 owner_id；work 校验作品归属），失败 404。
   */
  async patchTags(
    authorId: string,
    entryId: string,
    input: { add: string[]; remove: string[] }
  ): Promise<KnowledgeEntryTagsPatchResponse> {
    return this.dataSource.transaction(async (manager) => {
      const entity = await this.mustFindActive(manager, authorId, entryId);
      if (entity.deleted_at) throw new NotFoundException('Knowledge entry not found');

      const scope = entity.library_scope as 'global' | 'work';
      const { tags, changed } = await applyIncrementalEntryTags(
        manager,
        entity.id,
        authorId,
        scope,
        entity.work_id,
        input.add,
        input.remove
      );

      if (changed) {
        entity.version += 1;
        entity.search_text = computeSearchText(entity.title, tags, entity.structured, entity.original_text);
        await manager.save(entity);
      }

      return { tags };
    });
  }

  /**
   * 批量增量：逐条成功/拒绝，部分失败不整批回滚（与 batch flags 同口径）。
   */
  async patchTagsBatch(
    authorId: string,
    entryIds: string[],
    input: { add: string[]; remove: string[] }
  ): Promise<KnowledgeBatchTagsResponse> {
    const settled = await Promise.allSettled(
      entryIds.map((entryId) => this.patchTags(authorId, entryId, input))
    );
    const updated: string[] = [];
    const rejected: string[] = [];
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') updated.push(entryIds[index]!);
      else rejected.push(entryIds[index]!);
    });
    return { updated, rejected };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 库摘要（当前全局库与指定作品库的条目、引用、回收站计数）
  // ═══════════════════════════════════════════════════════════════════

  async summary(
    authorId: string,
    opts: { work_id?: string }
  ): Promise<{
    global: { entries: number; trash: number; references: number };
    work: { entries: number; trash: number; references: number } | null;
  }> {
    const entryRepo = this.dataSource.getRepository(KnowledgeEntryEntity);
    const refRepo = this.dataSource.getRepository(KnowledgeWorkRefEntity);

    // 全局库统计：owner_id = authorId（不区分作品；global 条目 work_id 为 NULL，回收站按 deleted_at）
    // W18 T06：只统计 visibility='global'，作品私有条目不计入全局库
    const globalActive = await entryRepo.countBy({
      owner_id: authorId,
      library_scope: 'global',
      visibility: 'global',
      deleted_at: IsNull()
    });
    const globalTrash = await entryRepo.countBy({
      owner_id: authorId,
      library_scope: 'global',
      visibility: 'global',
      deleted_at: Not(IsNull())
    });
    const globalReferences = await refRepo.countBy({ owner_id: authorId });

    const global = { entries: globalActive, trash: globalTrash, references: globalReferences };

    // 指定作品库统计：校验作品归属（不匹配 → 404）
    if (!opts.work_id) return { global, work: null };
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: opts.work_id });
    if (!work || work.author_id !== authorId) throw new NotFoundException('Work not found or not owned');

    const workActive = await entryRepo.countBy({ owner_id: authorId, library_scope: 'work', work_id: opts.work_id, deleted_at: IsNull() });
    const workTrash = await entryRepo.countBy({ owner_id: authorId, library_scope: 'work', work_id: opts.work_id, deleted_at: Not(IsNull()) });
    const workReferences = await refRepo.countBy({ owner_id: authorId, work_id: opts.work_id });

    return { global, work: { entries: workActive, trash: workTrash, references: workReferences } };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 列表（四维过滤 + 游标分页；返回摘要不含原文）
  // ═══════════════════════════════════════════════════════════════════

  async listEntries(authorId: string, query: Partial<KnowledgeSearchQuery>): Promise<KnowledgeSearchResponse> {
    if (!query.scope) throw new NotFoundException('scope is required');
    const scope = query.scope;
    const timeField = query.time_field ?? 'created_at';
    const limit = query.limit ?? 50;
    const previewEnabled = await this.resolvePreviewEnabled(
      authorId,
      scope === 'work' ? query.work_id : undefined
    );

    const repo = this.dataSource.getRepository(KnowledgeEntryEntity);
    const qb = repo.createQueryBuilder('k');
    qb.where('k.library_scope = :scope', { scope });

    if (scope === 'global') {
      qb.andWhere('k.owner_id = :authorId', { authorId });
      // W18 T06：全局库列表默认过滤作品私有条目（visibility='work' 只在作品库出现）
      qb.andWhere('k.visibility = :visibility', { visibility: 'global' });
    } else {
      if (!query.work_id) throw new NotFoundException('work_id is required for work scope');
      // 作品归属校验
      const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: query.work_id });
      if (!work || work.author_id !== authorId) throw new NotFoundException('Work not found');
      qb.andWhere('k.work_id = :workId', { workId: query.work_id });
    }

    if (query.deleted === true) {
      qb.andWhere('k.deleted_at IS NOT NULL');
    } else {
      qb.andWhere('k.deleted_at IS NULL');
    }

    if (query.keyword) {
      qb.andWhere('k.search_text ILIKE :kw', { kw: `%${query.keyword}%` });
    }
    if (query.types && query.types.length > 0) {
      qb.andWhere('k.entry_type = ANY(:types)', { types: query.types });
    }
    if (query.favorite !== undefined) {
      qb.andWhere('k.favorite = :fav', { fav: query.favorite });
    }
    if (query.pinned !== undefined) {
      qb.andWhere('k.pinned = :pin', { pin: query.pinned });
    }
    if (query.time_from) {
      const field = timeField === 'updated_at' ? 'k.updated_at' : 'k.created_at';
      qb.andWhere(`${field} >= :from`, { from: query.time_from });
    }
    if (query.time_to) {
      const field = timeField === 'updated_at' ? 'k.updated_at' : 'k.created_at';
      qb.andWhere(`${field} < :to`, { to: query.time_to });
    }
    // 标签过滤：EXISTS 子查询
    if (query.tag_ids && query.tag_ids.length > 0) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM knowledge_entry_tags ket WHERE ket.entry_id = k.id AND ket.tag_id = ANY(:tagIds))`,
        { tagIds: query.tag_ids }
      );
    }
    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      if (decoded) {
        qb.andWhere(
          `(k.pinned DESC, COALESCE(k.pinned_at, k.updated_at) DESC, k.id ASC) < (:pin, :cursorAt, :cursorId)`,
          { pin: false, cursorAt: new Date(decoded.updatedAt), cursorId: decoded.id }
        );
      }
    }

    // 排序：pinned DESC, COALESCE(pinned_at, updated_at) DESC, id ASC
    qb.orderBy('k.pinned', 'DESC')
      .addOrderBy('COALESCE(k.pinned_at, k.updated_at)', 'DESC')
      .addOrderBy('k.id', 'ASC')
      .limit(limit + 1);

    const entities = await qb.getMany();
    const hasMore = entities.length > limit;
    const page = hasMore ? entities.slice(0, limit) : entities;

    // T11：当前页一次批量聚合引用计数，避免逐条查询（无 N+1）。
    const refCounts = page.length > 0
      ? await this.countReferencesByEntryIds(authorId, page.map((entity) => entity.id))
      : new Map<string, number>();

    // D-5 C：当前页标签一次批量读取（两次查询），生成 tags + tag_refs，避免 N+1。
    const tagRefsByEntry = await loadTagRefsForEntries(this.dataSource, page.map((entity) => entity.id));

    const summaries: KnowledgeEntrySummary[] = [];
    for (const entity of page) {
      const tagRefs = tagRefsByEntry.get(entity.id) ?? [];
      summaries.push(toSummary(entity, tagRefs, refCounts.get(entity.id), previewEnabled));
    }

    const nextCursor = hasMore && page.length > 0
      ? encodeCursor(page[page.length - 1]!.updated_at.toISOString(), page[page.length - 1]!.id)
      : null;

    return { items: summaries, total: summaries.length, next_cursor: nextCursor };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 软删 / 恢复 / 收藏 / 置顶
  // ═══════════════════════════════════════════════════════════════════

  async softDelete(
    authorId: string,
    entryId: string
  ): Promise<{
    id: string;
    deleted_at: string;
    referenced_by: Array<{ work_id: string; work_title: string; ref_count: number }>;
    citation_count: number;
  }> {
    return this.dataSource.transaction(async (manager) => {
      const entity = await this.mustFindActive(manager, authorId, entryId);
      entity.deleted_at = new Date();
      entity.deleted_by = authorId;
      await manager.save(entity);

      // RA-4 T05：软删全局角色档案 → 清空 novel 快照 linked_character_id（回到未建档）
      if (entity.entry_type === 'character') {
        await clearNovelCharacterLinks(manager, authorId, entryId);
      }

      // 统计引用作品（T21 软删响应要求返回引用作品列表）
      const refs = await manager.getRepository(KnowledgeWorkRefEntity).find({ where: { entry_id: entryId } });
      const workIds = [...new Set(refs.map((r) => r.work_id))];
      const workTitles: Record<string, string> = {};
      if (workIds.length) {
        const works = await manager.getRepository(WorkEntity).find({ where: { id: In(workIds) } });
        for (const w of works) workTitles[w.id] = w.title;
      }
      const referenced_by = workIds.map((wid) => ({
        work_id: wid,
        work_title: workTitles[wid] ?? '',
        ref_count: refs.filter((r) => r.work_id === wid).length
      }));

      // M-Ed-6 T05：正文引用计数（未解除），供删除确认框提示；不依赖 referenced_by
      const citationRows: Array<{ count: string }> = await manager.query(
        `SELECT count(*)::text AS count FROM knowledge_text_citations
          WHERE entry_id = $1 AND detached_at IS NULL`,
        [entryId]
      );

      return {
        id: entryId,
        deleted_at: entity.deleted_at.toISOString(),
        referenced_by,
        citation_count: Number(citationRows[0]?.count ?? 0)
      };
    });
  }

  async restore(authorId: string, entryId: string): Promise<{ ok: true }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeEntryEntity);
      const entity = await repo.findOneBy({ id: entryId });
      if (!entity) throw new NotFoundException('Knowledge entry not found');
      if (entity.owner_id !== authorId && entity.library_scope !== 'global') {
        // 作品条目校验作品归属
        const work = await manager.getRepository(WorkEntity).findOneBy({ id: entity.work_id ?? '' });
        if (!work || work.author_id !== authorId) throw new NotFoundException('Knowledge entry not found');
      }
      if (!entity.deleted_at) {
        throw new ConflictException({
          code: 'KNOWLEDGE_ENTRY_NOT_DELETED',
          message: 'Entry is not in recycle bin',
          details: { entry_id: entryId }
        });
      }
      entity.deleted_at = null;
      entity.deleted_by = null;
      await manager.save(entity);
      return { ok: true };
    });
  }

  async setFlags(
    authorId: string,
    entryId: string,
    flags: { favorite?: boolean; pinned?: boolean }
  ): Promise<{ favorite: boolean; pinned: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const entity = await this.mustFindActive(manager, authorId, entryId);
      if (flags.favorite !== undefined) entity.favorite = flags.favorite;
      if (flags.pinned !== undefined) {
        entity.pinned = flags.pinned;
        entity.pinned_at = flags.pinned ? new Date() : null;
      }
      await manager.save(entity);
      return { favorite: entity.favorite, pinned: entity.pinned };
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // W18 T06 切换可见性（全局 ↔ 作品私有；确认 + 审计）
  // ═══════════════════════════════════════════════════════════════════
  // 口径（知识库强化设计-P1P2 §四）：
  //   - 私有必须显式指定 home_work_id（且作品归属校验）；
  //   - 全局 → 私有：条目仍被其他作品引用时 409，必须先移除引用（私有不可跨作品引用）；
  //   - 迁移标签域（作者域 ↔ 作品域按名称重建），库位与 visibility/home_work_id 同步；
  //   - 每次真实切换写 audit_logs（action=knowledge_visibility_change）。
  async setVisibility(
    authorId: string,
    entryId: string,
    input: KnowledgeEntryVisibilityRequest
  ): Promise<KnowledgeEntryVisibilityResponse> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeEntryEntity);
      const entity = await this.mustFindActive(manager, authorId, entryId);
      const currentVisibility =
        entity.visibility ?? (entity.library_scope === 'work' ? 'work' : 'global');
      const currentWorkId = entity.library_scope === 'work' ? entity.work_id : null;
      // 批次 3：运行态开关按「作者 + 作品」双约束解析（作品维度取目标 home_work_id 或条目当前所属作品）；
      // 关闭态沿用既有 404 错误码与响应形状（需载入条目后才能拿到作品维度，故门禁下沉到 service）。
      const workPrivateEnabled = await this.resolveWorkPrivateEnabled(
        authorId,
        input.home_work_id ?? currentWorkId
      );
      if (!workPrivateEnabled) {
        throw new NotFoundException({
          code: KNOWLEDGE_WORK_PRIVATE_DISABLED,
          message: '作品私有条目功能未开启'
        });
      }

      let targetWorkId: string | null = null;
      if (input.visibility === 'work') {
        targetWorkId = input.home_work_id ?? currentWorkId;
        if (!targetWorkId) {
          throw new BadRequestException({
            code: 'KNOWLEDGE_VISIBILITY_WORK_REQUIRED',
            message: '作品私有条目必须指定 home_work_id'
          });
        }
        const work = await manager.getRepository(WorkEntity).findOneBy({ id: targetWorkId });
        if (!work || work.author_id !== authorId) throw new NotFoundException('Work not found');
      }

      // 幂等：可见性与所属作品都未变化时直接返回
      if (currentVisibility === input.visibility && currentWorkId === targetWorkId) {
        return {
          id: entity.id,
          visibility: input.visibility,
          home_work_id: targetWorkId,
          library_scope: entity.library_scope as 'global' | 'work',
          work_id: entity.work_id
        };
      }

      // 全局 → 私有：必须先解除所有作品引用
      if (input.visibility === 'work') {
        const refCount = await manager.getRepository(KnowledgeWorkRefEntity).countBy({ entry_id: entity.id });
        if (refCount > 0) {
          throw new ConflictException({
            code: 'KNOWLEDGE_ENTRY_REFERENCED',
            message: '条目仍被作品引用，请先移除引用再设为私有',
            details: { ref_count: refCount }
          });
        }
      }

      // 标签按目标域重建（作者域 ↔ 作品域），名称保持不变
      const currentRefs = (await loadTagRefsForEntries(manager, [entity.id])).get(entity.id) ?? [];
      const tagNames = currentRefs.map((tag) => tag.name);
      const nextScope: 'global' | 'work' = input.visibility === 'work' ? 'work' : 'global';
      await replaceEntryTags(manager, entity.id, authorId, nextScope, targetWorkId, tagNames);

      entity.library_scope = nextScope;
      entity.work_id = nextScope === 'work' ? targetWorkId : null;
      entity.visibility = input.visibility;
      entity.home_work_id = nextScope === 'work' ? targetWorkId : null;
      entity.version += 1;
      try {
        await repo.save(entity);
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ConflictException({
            code: 'KNOWLEDGE_ENTRY_DUPLICATE',
            message: '目标库已存在同内容条目',
            details: { content_hash: entity.content_hash }
          });
        }
        throw err;
      }

      const auditRepo = manager.getRepository(AuditLogEntity);
      const auditLog = auditRepo.create({
        id: crypto.randomUUID(),
        actor_id: authorId,
        action: 'knowledge_visibility_change',
        target_type: 'knowledge_entry',
        target_id: entity.id,
        detail: {
          from: currentVisibility,
          to: input.visibility,
          from_work_id: currentWorkId,
          to_work_id: targetWorkId
        }
      });
      await auditRepo.save(auditLog);

      return {
        id: entity.id,
        visibility: input.visibility,
        home_work_id: entity.home_work_id,
        library_scope: nextScope,
        work_id: entity.work_id
      };
    });
  }

  // ═══════════════════════════════════════════════════════════════════
  // R10 批量操作（方案 C 多选：导出 / 软删 / 收藏置顶）
  // ═══════════════════════════════════════════════════════════════════
  // 口径（任务规划 §R10 完成标准）：
  //   - 上限由契约 KNOWLEDGE_BATCH_MAX=200 保证；
  //   - 跨作者/跨作品条目计入 rejected（复用条目级权限校验，不新增授权面）；
  //   - 部分失败不整批回滚：逐条调用单条方法，Promise.allSettled 聚合，不抛中间异常。

  /** 批量导出：逐条 getEntry，跨作者/跨作品（NotFound）→ rejected */
  async batchExport(
    authorId: string,
    entryIds: string[],
    scope: 'global' | 'work'
  ): Promise<{ items: KnowledgeEntryDetail[]; rejected: string[] }> {
    const settled = await Promise.allSettled(
      entryIds.map((entryId) => this.getEntry(authorId, entryId, { scope }))
    );
    const items: KnowledgeEntryDetail[] = [];
    const rejected: string[] = [];
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') items.push(s.value);
      else rejected.push(entryIds[i]!);
    });
    return { items, rejected };
  }

  /** 批量软删除：逐条 softDelete，跨作者/跨作品（NotFound）→ rejected */
  async batchDelete(
    authorId: string,
    entryIds: string[]
  ): Promise<{ deleted: string[]; rejected: string[] }> {
    const settled = await Promise.allSettled(
      entryIds.map((entryId) => this.softDelete(authorId, entryId))
    );
    const deleted: string[] = [];
    const rejected: string[] = [];
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') deleted.push(entryIds[i]!);
      else rejected.push(entryIds[i]!);
    });
    return { deleted, rejected };
  }

  /** 批量收藏/置顶：逐条 setFlags，跨作者/跨作品（NotFound）→ rejected */
  async batchFlags(
    authorId: string,
    entryIds: string[],
    flags: { favorite?: boolean; pinned?: boolean }
  ): Promise<{ updated: string[]; rejected: string[] }> {
    const settled = await Promise.allSettled(
      entryIds.map((entryId) => this.setFlags(authorId, entryId, flags))
    );
    const updated: string[] = [];
    const rejected: string[] = [];
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') updated.push(entryIds[i]!);
      else rejected.push(entryIds[i]!);
    });
    return { updated, rejected };
  }

  // ═══════════════════════════════════════════════════════════════════
  // search_text 重算（结构化完成 / 标签变更后调用）
  // ═══════════════════════════════════════════════════════════════════

  async refreshSearchText(authorId: string, entryId: string): Promise<{ ok: true }> {
    return this.dataSource.transaction(async (manager) => {
      const entity = await this.mustFindActive(manager, authorId, entryId);
      const tagRefs = (await loadTagRefsForEntries(manager, [entity.id])).get(entity.id) ?? [];
      entity.search_text = computeSearchText(
        entity.title,
        tagRefs.map((tag) => tag.name),
        entity.structured,
        entity.original_text
      );
      await manager.save(entity);
      return { ok: true };
    });
  }

  private async mustFindActive(
    manager: EntityManager,
    authorId: string,
    entryId: string
  ): Promise<KnowledgeEntryEntity> {
    const entity = await mustFindOwned(manager, authorId, entryId, 'global').catch(() => null);
    if (entity) return entity;
    // 作品条目路径
    const repo = manager.getRepository(KnowledgeEntryEntity);
    const workEntry = await repo.findOneBy({ id: entryId });
    if (!workEntry) throw new NotFoundException('Knowledge entry not found');
    if (workEntry.library_scope === 'work') {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: workEntry.work_id ?? '' });
      if (!work || work.author_id !== authorId) throw new NotFoundException('Knowledge entry not found');
      return workEntry;
    }
    throw new NotFoundException('Knowledge entry not found');
  }
}


