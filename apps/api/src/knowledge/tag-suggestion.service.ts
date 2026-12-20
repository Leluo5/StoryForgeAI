// M3c-5 知识库增强 · 标签建议服务（T05 骨架 + T07 服务与端点）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2、§3.2、§4、§5.3
//
// 职责：
//  T05：
//   1. enqueueBatchSuggest：校验条目归属与上限 → 建 tag_suggest 作业并入队。
//   2. persistSuggestions：把一个条目的一批建议写入建议表（替换其 pending 建议）。
//   3. listSuggestions：按条目 + 状态读取建议（默认 pending，created_at DESC）。
//  T07：
//   4. suggestForEntry：手动建议（限流 429 → provider → 阈值 0.6 → 持久化；
//      apply_prefill=true 时 ≥0.8 受控词写入条目标签 + 建议标 accepted）。
//   5. decideSuggestions：采纳/忽略（同一 (id, action) 幂等，反向操作 409）。
//   6. runSuggestionForEntry：worker 作业辅助（provider → 持久化 → 返回计数）。
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeTagSuggestionEntity } from '../database/knowledge-tag-suggestion.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import type {
  TagSuggestionSource,
  TagSuggestionStatus
} from '@storyforge/contracts';
import { KNOWLEDGE_BATCH_MAX } from '@storyforge/contracts';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeJobService, computeRequestFingerprint } from './jobs.processor';
import { classifyTagCategory, tagSlug } from './tag-domain';
import { KNOWLEDGE_TAG_SUGGESTION_PROVIDER } from './tag-suggestion/tag-suggestion.port';
import type { KnowledgeTagSuggestionProvider } from './tag-suggestion/tag-suggestion.provider';
import {
  pickPrefillSlugs,
  type MergedTagSuggestion
} from './tag-suggestion/tag-suggestion-parse';
import type { TagCategory, TagSuggestionItem } from './tag-suggestion/tag-suggestion';

const TAG_SUGGEST_ERROR = {
  EMPTY: 'KNOWLEDGE_TAG_SUGGEST_EMPTY',
  TOO_MANY: 'KNOWLEDGE_TAG_SUGGEST_TOO_MANY',
  ENTRY_NOT_FOUND: 'KNOWLEDGE_ENTRY_NOT_FOUND',
  RATE_LIMITED: 'KNOWLEDGE_TAG_SUGGEST_RATE_LIMITED',
  ALREADY_DECIDED: 'KNOWLEDGE_TAG_SUGGEST_ALREADY_DECIDED',
  SUGGESTION_NOT_FOUND: 'KNOWLEDGE_TAG_SUGGESTION_NOT_FOUND'
} as const;

// ── T07 双阈值（02 §5.3） ──
const DISPLAY_THRESHOLD = 0.6;
const PREFILL_THRESHOLD = 0.8;

// ── T07 限流常量 ──
const SUGGEST_RATE_LIMIT_MAX = 10;
const SUGGEST_RATE_LIMIT_WINDOW_MS = 60_000;

/** 限流计数窗口 */
interface RateWindow {
  count: number;
  resetAt: number;
}

/** 手动 / 作业建议的返回形状（契约 knowledgeTagSuggestResponseSchema） */
export interface TagSuggestOutcome {
  items: TagSuggestionView[];
  candidates: Array<{
    name: string;
    category: string;
    confidence: number;
    reason: string;
  }>;
  llm_dropped: boolean;
  prefilled: TagSuggestionView[];
}

/** 接口契约 §5.7.4 kb.auto_tag 的 result 建议体 */
export interface TagSuggestionRunOutcome {
  suggestions: TagSuggestionView[];
  new_tag_candidates: Array<{
    name: string;
    category: string;
    confidence: number;
    reason: string;
  }>;
  prefilled: TagSuggestionView[];
  llm_dropped: boolean;
}

/** 建议视图（契约 knowledgeTagSuggestionSchema 的形状，不含 owner_id） */
export interface TagSuggestionView {
  id: string;
  entry_id: string;
  name: string;
  slug: string;
  category: string;
  confidence: number;
  source: TagSuggestionSource;
  reason: string | null;
  status: TagSuggestionStatus;
  created_at: string;
  decided_at: string | null;
}

/** 写入建议表的单条输入（T06/T07 产出后调用） */
export interface TagSuggestionDraft {
  name: string;
  slug: string;
  category: string;
  confidence: number;
  source: TagSuggestionSource;
  reason?: string | null;
}

function toSuggestionView(entity: KnowledgeTagSuggestionEntity): TagSuggestionView {
  return {
    id: entity.id,
    entry_id: entity.entry_id,
    name: entity.name,
    slug: entity.slug,
    category: entity.category,
    // numeric 列由 pg 驱动返回 string，契约要求 number
    confidence: Number(entity.confidence),
    source: entity.source as TagSuggestionSource,
    reason: entity.reason,
    status: entity.status as TagSuggestionStatus,
    created_at: entity.created_at.toISOString(),
    decided_at: entity.decided_at ? entity.decided_at.toISOString() : null
  };
}

@Injectable()
export class KnowledgeTagSuggestionService {
  /** 同一作者每分钟 suggest 计数（进程内，无 Redis 依赖） */
  private readonly rateWindows = new Map<string, RateWindow>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeJobService) private readonly jobService: KnowledgeJobService,
    /** T07：建议 provider（T06 装配；测试可缺省注入，缺省时返回空建议） */
    @Optional() @Inject(KNOWLEDGE_TAG_SUGGESTION_PROVIDER)
    private readonly provider?: KnowledgeTagSuggestionProvider,
    /** 预填 / 采纳后刷新 search_text 复用条目服务 */
    @Optional() private readonly entriesService?: KnowledgeEntriesService
  ) {}

  // ───────────────────────────── 手动建议（T07） ─────────────────────────────

  /**
   * 手动建议（POST /entries/:entryId/tags/suggest）。
   * 默认只返回不写库（DoD D6）；applyPrefill=true 时把 ≥0.8 的受控词写入条目标签
   * （追加，不覆盖已有标签）并把这些建议标为已采纳。
   * 同一作者每分钟最多 10 次，超出 429。
   */
  async suggestForEntry(
    authorId: string,
    entryId: string,
    opts: { applyPrefill?: boolean } = {}
  ): Promise<TagSuggestOutcome> {
    this.checkRateLimit(authorId);
    const entry = await this.assertEntryOwned(authorId, entryId);
    const outcome = await this.generateForEntry(entry);
    if (opts.applyPrefill) {
      outcome.prefilled = await this.applyPrefill(authorId, entryId, entry, outcome);
    }
    return outcome;
  }

  /**
   * 作业辅助：为单个条目生成建议并写建议表（只写建议表，不写条目标签）。
   * 返回 { suggested, written }；provider 缺失或双通道都失败 → 0 / 0。
   */
  async runSuggestionForEntry(
    authorId: string,
    entryId: string
  ): Promise<{ suggested: number; written: number }> {
    const entry = await this.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneBy({ id: entryId });
    if (!entry || entry.owner_id !== authorId || entry.deleted_at !== null) {
      return { suggested: 0, written: 0 };
    }
    const merged = await this.runProvider(entry);
    if (!merged || merged.suggestions.length === 0) {
      return { suggested: 0, written: 0 };
    }
    const drafts = this.toDrafts(merged);
    await this.persistSuggestions(authorId, entryId, drafts);
    return { suggested: drafts.length, written: drafts.length };
  }

  /**
   * 接口契约 §5.7.4 kb.auto_tag：为单个条目生成建议、写建议表并返回完整建议体（供 Job result）。
   * 与 `runSuggestionForEntry` 同口径（只写建议、不改条目标签）；条目不可见时返回 null。
   */
  async runSuggestionForEntryDetailed(
    authorId: string,
    entryId: string
  ): Promise<TagSuggestionRunOutcome | null> {
    const entry = await this.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneBy({ id: entryId });
    if (!entry || entry.owner_id !== authorId || entry.deleted_at !== null) {
      return null;
    }
    const merged = await this.runProvider(entry);
    if (!merged) {
      return { suggestions: [], new_tag_candidates: [], prefilled: [], llm_dropped: true };
    }
    const drafts = this.toDrafts(merged);
    const suggestions = drafts.length > 0
      ? await this.persistSuggestions(authorId, entryId, drafts)
      : [];
    return {
      suggestions,
      new_tag_candidates: merged.new_tag_candidates.slice(0, 3).map((candidate) => ({
        name: candidate.name,
        category: candidate.category,
        confidence: candidate.confidence,
        reason: candidate.reason
      })),
      prefilled: [],
      llm_dropped: merged.llm_dropped
    };
  }

  /**
   * 接口契约 §5.7.5 apply(fields=tags)：按名ensure 标签并写关联（事务内调用）。
   * - merge_empty_only（默认）：条目已有标签时整体跳过，不覆盖人工 tags；
   * - merge_add：只补缺失；
   * - replace：先清空再写入（仅显式请求时使用）。
   */
  async applyTagsByName(
    manager: EntityManager,
    authorId: string,
    entryId: string,
    names: string[],
    mode: 'merge_empty_only' | 'merge_add' | 'replace' = 'merge_empty_only'
  ): Promise<{ added: string[]; skipped: string[] }> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    if (!entry) {
      throw new NotFoundException({
        code: TAG_SUGGEST_ERROR.ENTRY_NOT_FOUND,
        message: '知识条目不存在'
      });
    }
    const uniqueNames = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
    const linkRepo = manager.getRepository(KnowledgeEntryTagEntity);
    const existing = await linkRepo.find({ where: { entry_id: entryId } });
    if (mode === 'merge_empty_only' && existing.length > 0) {
      return { added: [], skipped: uniqueNames };
    }
    if (mode === 'replace') {
      await linkRepo.delete({ entry_id: entryId });
    }
    const tags = await this.ensureTags(
      manager,
      authorId,
      entry.library_scope === 'work' ? 'work' : 'global',
      entry.work_id,
      uniqueNames
    );
    const added: string[] = [];
    for (const tag of tags) {
      try {
        await linkRepo.insert({ entry_id: entryId, tag_id: tag.id });
        added.push(tag.name);
      } catch (err) {
        // 已有关联：merge_add 下视为跳过，幂等
        if ((err as { code?: string })?.code !== '23505') throw err;
      }
    }
    return { added, skipped: uniqueNames.filter((name) => !added.includes(name)) };
  }

  // ───────────────────────────── 入队（T05） ─────────────────────────────

  /**
   * 批量标签建议作业入队。
   * 返回作业实体（status='queued'）；同一批条目只建一个作业，input.entry_ids 去重。
   */
  async enqueueBatchSuggest(authorId: string, entryIds: string[]): Promise<KnowledgeJobEntity> {
    const unique = Array.from(new Set(entryIds));
    if (unique.length === 0) {
      throw new BadRequestException({
        code: TAG_SUGGEST_ERROR.EMPTY,
        message: '至少需要一个条目'
      });
    }
    if (unique.length > KNOWLEDGE_BATCH_MAX) {
      throw new BadRequestException({
        code: TAG_SUGGEST_ERROR.TOO_MANY,
        message: `批量建议最多 ${KNOWLEDGE_BATCH_MAX} 条`
      });
    }

    const entries = await this.dataSource.getRepository(KnowledgeEntryEntity).find({
      where: { id: In(unique) }
    });
    // 任一缺失 / 越权 / 已软删 → 统一 404，不泄露存在性
    if (
      entries.length !== unique.length ||
      entries.some((entry) => entry.owner_id !== authorId || entry.deleted_at !== null)
    ) {
      throw new NotFoundException({
        code: TAG_SUGGEST_ERROR.ENTRY_NOT_FOUND,
        message: '知识条目不存在'
      });
    }

    const input = { entry_ids: unique };
    // 作业归属：全部条目同属一个作品时落作品域，否则落全局域（跨库批次）
    const workIds = new Set(entries.map((entry) => entry.work_id ?? null));
    const uniformWorkId: string | null =
      workIds.size === 1 ? (Array.from(workIds)[0] ?? null) : null;
    const scope = uniformWorkId ? 'work' : 'global';

    return this.jobService.createJob({
      ownerId: authorId,
      scope,
      workId: uniformWorkId,
      entryId: null,
      kind: 'tag_suggest',
      input,
      requestFingerprint: computeRequestFingerprint({
        kind: 'tag_suggest',
        scope,
        workId: uniformWorkId,
        entryId: null,
        input
      })
    });
  }

  // ───────────────────────────── 持久化（T05 骨架） ─────────────────────────────

  /**
   * 写入一个条目的一批建议：清空其 pending 建议后插入新建议。
   * 返回写入后的视图列表。T06/T07 生成建议后调用。
   */
  async persistSuggestions(
    authorId: string,
    entryId: string,
    drafts: TagSuggestionDraft[]
  ): Promise<TagSuggestionView[]> {
    await this.assertEntryOwned(authorId, entryId);

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(KnowledgeTagSuggestionEntity);
      await repo.delete({ entry_id: entryId, status: 'pending' });

      const saved: KnowledgeTagSuggestionEntity[] = [];
      for (const draft of drafts) {
        saved.push(
          await repo.save(
            repo.create({
              id: randomUUID(),
              entry_id: entryId,
              owner_id: authorId,
              name: draft.name,
              slug: draft.slug,
              category: draft.category,
              confidence: draft.confidence.toFixed(2),
              source: draft.source,
              reason: draft.reason ?? null,
              status: 'pending',
              decided_at: null
            })
          )
        );
      }
      return saved.map(toSuggestionView);
    });
  }

  // ───────────────────────────── 查询（T05） ─────────────────────────────

  /** 读取条目建议；默认 pending。跨作者 / 条目不存在 → 404。 */
  async listSuggestions(
    authorId: string,
    entryId: string,
    status: TagSuggestionStatus = 'pending'
  ): Promise<TagSuggestionView[]> {
    await this.assertEntryOwned(authorId, entryId);
    const rows = await this.dataSource.getRepository(KnowledgeTagSuggestionEntity).find({
      where: { entry_id: entryId, status },
      order: { created_at: 'DESC', id: 'DESC' }
    });
    return rows.map(toSuggestionView);
  }

  // ───────────────────────────── 采纳与忽略（T07） ─────────────────────────────

  /**
   * 采纳 / 忽略建议（POST /entries/:entryId/tags/suggestions/decide）。
   * 同一 (id, action) 重复调用幂等（记 already_decided）；反向操作 409。
   * 采纳时按建议名建标签并写关联（ON CONFLICT DO NOTHING → 不重复建关联）。
   */
  async decideSuggestions(
    authorId: string,
    entryId: string,
    payload: { ids: string[]; action: 'accept' | 'ignore' }
  ): Promise<{ accepted: number; ignored: number; already_decided: string[] }> {
    await this.assertEntryOwned(authorId, entryId);
    const { ids, action } = payload;
    // 契约动作 accept/ignore → 建议表状态 accepted/ignored
    const targetStatus: TagSuggestionStatus = action === 'accept' ? 'accepted' : 'ignored';
    const uniqueIds = Array.from(new Set(ids));

    const rows = await this.dataSource
      .getRepository(KnowledgeTagSuggestionEntity)
      .find({ where: { entry_id: entryId, id: In(uniqueIds) } });
    if (rows.length !== uniqueIds.length) {
      throw new NotFoundException({
        code: TAG_SUGGEST_ERROR.SUGGESTION_NOT_FOUND,
        message: '建议不存在'
      });
    }

    // 反向操作：已 accepted 再 ignore、已 ignored 再 accept → 409
    const conflict = rows.find(
      (row) => row.status !== 'pending' && row.status !== targetStatus
    );
    if (conflict) {
      throw new ConflictException({
        code: TAG_SUGGEST_ERROR.ALREADY_DECIDED,
        message: '建议已处理，不能反向操作'
      });
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const now = new Date();
      let accepted = 0;
      let ignored = 0;
      const alreadyDecided: string[] = [];

      for (const row of rows) {
        if (row.status === targetStatus) {
          alreadyDecided.push(row.id);
          continue;
        }
        if (action === 'accept') {
          await this.linkAcceptedTag(manager, authorId, entryId, row);
          accepted += 1;
        } else {
          ignored += 1;
        }
        row.status = targetStatus;
        row.decided_at = now;
        await manager.getRepository(KnowledgeTagSuggestionEntity).save(row);
      }

      return { accepted, ignored, already_decided: alreadyDecided };
    });

    // 事务提交后再刷 search_text（refreshSearchText 自建事务，事务内调用看不到未提交关联）
    if (result.accepted > 0) {
      await this.entriesService
        ?.refreshSearchText(authorId, entryId)
        .catch(() => undefined);
    }
    return result;
  }

  // ───────────────────────────── 内部 ─────────────────────────────

  private async assertEntryOwned(authorId: string, entryId: string): Promise<KnowledgeEntryEntity> {
    const entry = await this.dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    if (!entry || entry.owner_id !== authorId || entry.deleted_at !== null) {
      throw new NotFoundException({
        code: TAG_SUGGEST_ERROR.ENTRY_NOT_FOUND,
        message: '知识条目不存在'
      });
    }
    return entry;
  }

  /** 限流：同一作者每分钟最多 10 次 suggest，超出 429 */
  private checkRateLimit(authorId: string): void {
    const now = Date.now();
    const window = this.rateWindows.get(authorId);
    if (!window || now >= window.resetAt) {
      this.rateWindows.set(authorId, { count: 1, resetAt: now + SUGGEST_RATE_LIMIT_WINDOW_MS });
      return;
    }
    window.count += 1;
    if (window.count > SUGGEST_RATE_LIMIT_MAX) {
      throw new HttpException(
        { code: TAG_SUGGEST_ERROR.RATE_LIMITED, message: '建议请求过于频繁，请稍后再试' },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
  }

  /** provider 缺失（测试缺省注入）→ 视为双通道都失败的空结果 */
  private async runProvider(
    entry: KnowledgeEntryEntity
  ): Promise<MergedTagSuggestion | null> {
    if (!this.provider) return null;
    const existingTagNames = await this.loadEntryTagNames(entry.id);
    const allowedTagNames = await this.loadAllowedTagNames(
      entry.owner_id,
      entry.library_scope,
      entry.work_id
    );
    try {
      return await this.provider.suggest({
        type: entry.entry_type,
        ...(entry.title ? { title: entry.title } : {}),
        rawContent: entry.original_text,
        existingTagNames,
        allowedTagNames
      });
    } catch {
      // fail-open：provider 抛错不中断调用方，按双通道都失败处理
      return null;
    }
  }

  /** 条目已有标签名（建议中剔除，避免重复建议） */
  private async loadEntryTagNames(entryId: string): Promise<string[]> {
    const links = await this.dataSource
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: entryId } });
    if (links.length === 0) return [];
    const tags = await this.dataSource
      .getRepository(KnowledgeTagEntity)
      .find({ where: { id: In(links.map((link) => link.tag_id)) } });
    return tags.map((tag) => tag.name);
  }

  /** 受控词表：本条目所在域的 active 标签名（全局条目额外含作者域系统词） */
  private async loadAllowedTagNames(
    authorId: string,
    scope: string,
    workId: string | null
  ): Promise<string[]> {
    const domain = scope === 'work' ? 'work' : 'author';
    const where: Record<string, string> =
      domain === 'work'
        ? { work_id: workId ?? '', status: 'active' }
        : { owner_id: authorId, scope: 'author', status: 'active' };
    const tags = await this.dataSource.getRepository(KnowledgeTagEntity).find({ where });
    return tags.map((tag) => tag.name);
  }

  /** provider 结果 → 建议表草稿（只保留置信度 ≥ 0.6 的展示建议） */
  private toDrafts(merged: MergedTagSuggestion): TagSuggestionDraft[] {
    return merged.suggestions
      .filter((item) => item.confidence >= DISPLAY_THRESHOLD)
      .map((item) => ({
        name: item.name,
        slug: item.slug_hint || tagSlug(item.name),
        category: item.category,
        confidence: item.confidence,
        source: item.source,
        reason: item.reason || null
      }));
  }

  /**
   * apply_prefill：把 ≥0.8 的受控词追加到条目标签（不覆盖已有标签），
   * 返回建议表中的对应视图。
   */
  private async applyPrefill(
    authorId: string,
    entryId: string,
    entry: KnowledgeEntryEntity,
    outcome: TagSuggestOutcome
  ): Promise<TagSuggestionView[]> {
    const slugs = pickPrefillSlugs(
      {
        suggestions: outcome.items.map(
          (item): TagSuggestionItem & { source: TagSuggestionSource } => ({
            name: item.name,
            slug_hint: item.slug,
            category: item.category as TagCategory,
            confidence: item.confidence,
            reason: item.reason ?? '',
            source: item.source
          })
        ),
        new_tag_candidates: [],
        llm_dropped: outcome.llm_dropped
      },
      { threshold: PREFILL_THRESHOLD }
    );
    if (slugs.length === 0) return [];

    // slug_hint 回映射到建议项，按建议名建标签（标签 slug 由 ensureTags 统一归一）
    const bySlug = new Map(outcome.items.map((item) => [tagSlug(item.name), item]));
    const prefillItems = slugs
      .map((slug) => bySlug.get(tagSlug(slug)))
      .filter((item): item is TagSuggestionView => item !== undefined);
    const names = prefillItems.map((item) => item.name);

    await this.dataSource.transaction(async (manager) => {
      const tags = await this.ensureTags(
        manager,
        authorId,
        entry.library_scope === 'work' ? 'work' : 'global',
        entry.work_id,
        names
      );
      const linkRepo = manager.getRepository(KnowledgeEntryTagEntity);
      for (const tag of tags) {
        await linkRepo
          .insert({ entry_id: entryId, tag_id: tag.id })
          .catch((err: { code?: string }) => {
            if (err?.code === '23505') return; // 已有关联，幂等
            throw err;
          });
      }
    });

    await this.entriesService
      ?.refreshSearchText(authorId, entryId)
      .catch(() => undefined);

    if (prefillItems.length === 0) return [];
    // 已写入条目标签的建议直接标 accepted，避免在待处理列表中重复出现
    const repo = this.dataSource.getRepository(KnowledgeTagSuggestionEntity);
    const ids = prefillItems.map((item) => item.id);
    const rows = await repo.find({ where: { id: In(ids) } });
    const now = new Date();
    const saved: KnowledgeTagSuggestionEntity[] = [];
    for (const row of rows) {
      row.status = 'accepted';
      row.decided_at = now;
      saved.push(await repo.save(row));
    }
    return saved.map(toSuggestionView);
  }

  /** 采纳：按建议名建标签（复用同名标签）并写关联，重复采纳不重复建关联 */
  private async linkAcceptedTag(
    manager: EntityManager,
    authorId: string,
    entryId: string,
    row: KnowledgeTagSuggestionEntity
  ): Promise<void> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    if (!entry) return;
    const tags = await this.ensureTags(
      manager,
      authorId,
      entry.library_scope === 'work' ? 'work' : 'global',
      entry.work_id,
      [row.name]
    );
    for (const tag of tags) {
      await manager
        .getRepository(KnowledgeEntryTagEntity)
        .insert({ entry_id: entryId, tag_id: tag.id })
        .catch((err: { code?: string }) => {
          if (err?.code === '23505') return; // 已有关联，幂等
          throw err;
        });
    }
  }

  /** 确保标签存在并按名返回实体（与 entries.service 的 ensureTags 同口径） */
  private async ensureTags(
    manager: EntityManager,
    authorId: string,
    scope: 'global' | 'work',
    workId: string | null,
    names: string[]
  ): Promise<KnowledgeTagEntity[]> {
    const tagRepo = manager.getRepository(KnowledgeTagEntity);
    const result: KnowledgeTagEntity[] = [];
    const domain = scope === 'work' ? 'work' : 'author';
    for (const rawName of names) {
      const name = rawName.trim();
      if (!name) continue;
      const slug = tagSlug(name);
      const where =
        domain === 'author'
          ? { owner_id: authorId, scope: 'author', slug }
          : { work_id: workId ?? '', scope: 'work', slug };
      let tag = await tagRepo.findOneBy(where);
      if (!tag) {
        tag = tagRepo.create({
          id: randomUUID(),
          owner_id: authorId,
          scope: domain,
          work_id: domain === 'work' ? (workId ?? '') : null,
          slug,
          name,
          category: classifyTagCategory(name)
        });
        try {
          await tagRepo.save(tag);
        } catch (err) {
          // 并发同名：唯一索引冲突则重查
          if ((err as { code?: string })?.code !== '23505') throw err;
          tag = await tagRepo.findOneBy(where);
          if (!tag) throw new Error('标签并发创建后仍未找到');
        }
      }
      result.push(tag);
    }
    return result;
  }

  /** 手动建议：生成 → 持久化（替换 pending）→ 组装响应 */
  private async generateForEntry(
    entry: KnowledgeEntryEntity
  ): Promise<TagSuggestOutcome> {
    const merged = await this.runProvider(entry);
    if (!merged) {
      return { items: [], candidates: [], llm_dropped: true, prefilled: [] };
    }
    const drafts = this.toDrafts(merged);
    const items =
      drafts.length > 0
        ? await this.persistSuggestions(entry.owner_id, entry.id, drafts)
        : [];
    const candidates = merged.new_tag_candidates.slice(0, 3).map((candidate) => ({
      name: candidate.name,
      category: candidate.category,
      confidence: candidate.confidence,
      reason: candidate.reason
    }));
    return { items, candidates, llm_dropped: merged.llm_dropped, prefilled: [] };
  }
}
