// W18 T01 合并建议服务（知识库强化设计-P1P2 §2.2）
// 职责：
//   - 相似度扫描：同作者同类型条目两两比较，落 knowledge_merge_suggestions（pending，30 天过期）；
//   - dry_run 只算不写，供迁移/灰度预检；
//   - 列表读取（只读，含两端条目标题）。
// 边界：接受/忽略/撤销合并在 T02；本服务不合并任何条目，也不删除任何条目。
import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull } from 'typeorm';
import {
  KNOWLEDGE_MERGE_EXPIRES_DAYS,
  KNOWLEDGE_MERGE_THRESHOLD,
  type KnowledgeEntryType,
  type KnowledgeMergeSuggestion,
  type KnowledgeMergeSuggestionListQuery,
  type KnowledgeMergeSuggestionListResponse,
  type KnowledgeMergeSuggestionStatus
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeMergeSuggestionEntity } from '../database/knowledge-merge-suggestion.entity';
import { KnowledgeJobService } from './jobs.processor';
import { buildMergeSuggestions, type MergeEntryInput } from './merge-similarity';

export const KNOWLEDGE_MERGE_DISABLED = 'KNOWLEDGE_MERGE_DISABLED';

const SCAN_ENTRY_LIMIT = 1000;
const INSERT_CHUNK = 200;

export interface MergeScanOptions {
  dry_run?: boolean;
  threshold?: number;
}

export interface MergeScanResult {
  scanned: number;
  created: number;
  skipped: number;
  dry_run: boolean;
  threshold: number;
  samples: Array<{ source_entry_id: string; target_entry_id: string; score: number }>;
}

@Injectable()
export class KnowledgeMergeSuggestionsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeJobService) private readonly jobs: KnowledgeJobService
  ) {}

  /** 投递相似度任务（kind=merge_scan），返回作业 id；worker 执行后写建议表 */
  async enqueueScan(authorId: string, dryRun = false): Promise<string> {
    const job = await this.jobs.createJob({
      ownerId: authorId,
      scope: 'global',
      kind: 'merge_scan',
      input: { dry_run: Boolean(dryRun) }
    });
    return job.id;
  }

  /** 执行扫描（worker 调用；dry_run 时不写库） */
  async scan(authorId: string, options: MergeScanOptions = {}): Promise<MergeScanResult> {
    const threshold = options.threshold ?? KNOWLEDGE_MERGE_THRESHOLD;
    const dryRun = Boolean(options.dry_run);

    // 过期建议先置 expired（不删除，保留决策留痕）
    await this.expireOverdue(authorId);

    const entries = await this.dataSource.getRepository(KnowledgeEntryEntity).find({
      where: { owner_id: authorId, deleted_at: IsNull() },
      order: { created_at: 'ASC', id: 'ASC' },
      take: SCAN_ENTRY_LIMIT
    });
    const candidates = buildMergeSuggestions(
      entries.map<MergeEntryInput>((entry) => ({
        id: entry.id,
        title: entry.title,
        entry_type: entry.entry_type,
        structured: entry.structured,
        original_text: entry.original_text,
        created_at: entry.created_at
      })),
      { threshold }
    );

    const existing = await this.dataSource.getRepository(KnowledgeMergeSuggestionEntity).find({
      where: { author_id: authorId, status: 'pending' },
      select: { source_entry_id: true, target_entry_id: true }
    });
    const existingPairs = new Set(existing.map((row) => `${row.source_entry_id}|${row.target_entry_id}`));
    const toCreate = candidates.filter(
      (candidate) => !existingPairs.has(`${candidate.source_entry_id}|${candidate.target_entry_id}`)
    );

    if (!dryRun && toCreate.length > 0) {
      const expiresAt = new Date(Date.now() + KNOWLEDGE_MERGE_EXPIRES_DAYS * 24 * 60 * 60 * 1000);
      const repo = this.dataSource.getRepository(KnowledgeMergeSuggestionEntity);
      const rows = toCreate.map((candidate) => ({
        id: randomUUID(),
        author_id: authorId,
        source_entry_id: candidate.source_entry_id,
        target_entry_id: candidate.target_entry_id,
        score: candidate.score.toFixed(4),
        status: 'pending',
        expires_at: expiresAt,
        created_at: new Date(),
        updated_at: new Date()
      }));
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        // 并发扫描时部分唯一索引兜底：冲突行直接跳过（幂等）
        await repo
          .createQueryBuilder()
          .insert()
          .into(KnowledgeMergeSuggestionEntity)
          .values(rows.slice(i, i + INSERT_CHUNK))
          .orIgnore()
          .execute();
      }
    }

    return {
      scanned: entries.length,
      created: toCreate.length,
      skipped: candidates.length - toCreate.length,
      dry_run: dryRun,
      threshold,
      samples: toCreate.slice(0, 10)
    };
  }

  /** 列出建议（按作者隔离；两端条目已删除的建议不展示） */
  async list(
    authorId: string,
    query: KnowledgeMergeSuggestionListQuery = {}
  ): Promise<KnowledgeMergeSuggestionListResponse> {
    await this.expireOverdue(authorId);
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);

    const base = this.dataSource
      .getRepository(KnowledgeMergeSuggestionEntity)
      .createQueryBuilder('s')
      .innerJoin(KnowledgeEntryEntity, 'src', 'src.id = s.source_entry_id')
      .innerJoin(KnowledgeEntryEntity, 'tgt', 'tgt.id = s.target_entry_id')
      .where('s.author_id = :authorId', { authorId })
      .andWhere('src.deleted_at IS NULL')
      .andWhere('tgt.deleted_at IS NULL');
    // 默认只列待处理建议（作者视角）；显式传 status 时可查已接受/忽略/过期留痕
    base.andWhere('s.status = :status', { status: query.status ?? 'pending' });

    const total = await base.getCount();
    const rows = await base
      .select([
        's.id AS id',
        's.score AS score',
        's.status AS status',
        's.expires_at AS expires_at',
        's.created_at AS created_at',
        'src.id AS source_id',
        'src.title AS source_title',
        'src.entry_type AS source_type',
        'tgt.id AS target_id',
        'tgt.title AS target_title',
        'tgt.entry_type AS target_type'
      ])
      .orderBy('s.created_at', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .limit(limit)
      .getRawMany<{
        id: string;
        score: string;
        status: string;
        expires_at: Date;
        created_at: Date;
        source_id: string;
        source_title: string;
        source_type: string;
        target_id: string;
        target_title: string;
        target_type: string;
      }>();

    const items: KnowledgeMergeSuggestion[] = rows.map((row) => ({
      id: row.id,
      source: {
        id: row.source_id,
        title: row.source_title,
        entry_type: row.source_type as KnowledgeEntryType
      },
      target: {
        id: row.target_id,
        title: row.target_title,
        entry_type: row.target_type as KnowledgeEntryType
      },
      score: Number(row.score),
      status: row.status as KnowledgeMergeSuggestionStatus,
      expires_at: new Date(row.expires_at).toISOString(),
      created_at: new Date(row.created_at).toISOString()
    }));

    return { items, total };
  }

  private async expireOverdue(authorId: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE knowledge_merge_suggestions
          SET status = 'expired', updated_at = now()
        WHERE author_id = $1 AND status = 'pending' AND expires_at < now()`,
      [authorId]
    );
  }
}
