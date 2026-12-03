// M3c-5 知识库增强 · T05 标签建议服务（骨架）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2、§3.2、§5.3
//
// 边界（T05）：只做「tag_suggest 作业入队 + 建议表持久化/查询」骨架，
//   不调用 LLM、不做阈值与合并（T06 provider / T07 服务与端点负责）。
//
// 职责：
//  1. enqueueBatchSuggest：校验条目归属与上限 → 建 tag_suggest 作业并入队。
//  2. persistSuggestions：把一个条目的一批建议写入建议表（替换其 pending 建议）。
//  3. listSuggestions：按条目 + 状态读取建议（默认 pending，created_at DESC）。
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeTagSuggestionEntity } from '../database/knowledge-tag-suggestion.entity';
import type {
  TagSuggestionSource,
  TagSuggestionStatus
} from '@storyforge/contracts';
import { KNOWLEDGE_BATCH_MAX } from '@storyforge/contracts';
import { KnowledgeJobService, computeRequestFingerprint } from './jobs.processor';

const TAG_SUGGEST_ERROR = {
  EMPTY: 'KNOWLEDGE_TAG_SUGGEST_EMPTY',
  TOO_MANY: 'KNOWLEDGE_TAG_SUGGEST_TOO_MANY',
  ENTRY_NOT_FOUND: 'KNOWLEDGE_ENTRY_NOT_FOUND'
} as const;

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
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeJobService) private readonly jobService: KnowledgeJobService
  ) {}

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
}
