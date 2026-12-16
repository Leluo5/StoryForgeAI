// W18 T03 旧 structured 分批迁移服务（知识库强化设计-P1P2 §2.1 / §2.3）
// 职责：按 4 类（article / paper / novel / inspiration）分批扫描旧结构化，
// dry_run 只统计不改库；真实迁移写回新结构并重算 search_text；
// 转换失败只标记 structure_status='failed' + structure_error，保留原结构化与原文（回退原文展示）。
// 边界（L2 服务层）：不写路由、不写前端；不改变原文 original_text 与 content_hash。
import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type Repository } from 'typeorm';
import {
  KNOWLEDGE_STRUCTURED_MIGRATION_TYPES,
  type KnowledgeStructuredMigrationRequest,
  type KnowledgeStructuredMigrationResponse,
  type KnowledgeStructuredMigrationSample,
  type KnowledgeStructuredMigrationType,
  type KnowledgeStructuredMigrationTypeResult
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { computeSearchText } from './entries.service';
import { convertLegacyStructured } from './structured-migration';

const CHUNK_SIZE = 200; // 单次取库上限
const MAX_CHUNKS = 20; // 单次调用最多扫描 4000 条，避免维护请求长时间占用连接

@Injectable()
export class KnowledgeStructuredMigrationService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async migrate(
    authorId: string,
    input: KnowledgeStructuredMigrationRequest = {}
  ): Promise<KnowledgeStructuredMigrationResponse> {
    const dryRun = input.dry_run ?? true;
    const limit = input.limit ?? 100;
    const types = (input.entry_types ?? [...KNOWLEDGE_STRUCTURED_MIGRATION_TYPES]) as KnowledgeStructuredMigrationType[];

    const items: KnowledgeStructuredMigrationTypeResult[] = [];
    for (const type of types) {
      items.push(await this.migrateType(authorId, type, limit, dryRun));
    }

    const totals = items.reduce(
      (acc, item) => ({
        scanned: acc.scanned + item.scanned,
        migrated: acc.migrated + item.migrated,
        failed: acc.failed + item.failed,
        skipped: acc.skipped + item.skipped
      }),
      { scanned: 0, migrated: 0, failed: 0, skipped: 0 }
    );

    return { dry_run: dryRun, items, totals };
  }

  private async migrateType(
    authorId: string,
    type: KnowledgeStructuredMigrationType,
    limit: number,
    dryRun: boolean
  ): Promise<KnowledgeStructuredMigrationTypeResult> {
    const repo = this.dataSource.getRepository(KnowledgeEntryEntity);
    const samples: KnowledgeStructuredMigrationSample[] = [];
    let scanned = 0;
    let migrated = 0;
    let failed = 0;
    let skipped = 0;
    let lastId: string | null = null;

    for (let chunk = 0; chunk < MAX_CHUNKS; chunk += 1) {
      const qb = repo
        .createQueryBuilder('k')
        .where('k.owner_id = :authorId', { authorId })
        .andWhere('k.entry_type = :type', { type })
        .andWhere('k.deleted_at IS NULL')
        .andWhere('k.structured IS NOT NULL')
        .orderBy('k.id', 'ASC')
        .limit(CHUNK_SIZE);
      if (lastId) qb.andWhere('k.id > :lastId', { lastId });

      const rows = await qb.getMany();
      if (rows.length === 0) break;

      let reachedLimit = false;
      for (const entry of rows) {
        lastId = entry.id;
        scanned += 1;
        const result = convertLegacyStructured({
          entry_type: entry.entry_type,
          structured: entry.structured,
          original_text: entry.original_text
        });

        if (result.status === 'skipped') {
          skipped += 1;
          continue;
        }

        if (result.status === 'failed') {
          failed += 1;
          if (samples.length < 5) {
            samples.push({
              entry_id: entry.id,
              title: entry.title,
              status: 'failed',
              ...(result.reason ? { reason: result.reason } : {})
            });
          }
          if (!dryRun) await this.markFailed(repo, entry, result.reason ?? '结构校验失败');
        } else {
          migrated += 1;
          if (samples.length < 5) {
            samples.push({ entry_id: entry.id, title: entry.title, status: 'migrated' });
          }
          if (!dryRun && result.structured) {
            await this.applyMigration(repo, entry, result.structured);
          }
        }

        if (migrated + failed >= limit) {
          reachedLimit = true;
          break;
        }
      }
      if (reachedLimit) break;
    }

    return { entry_type: type, scanned, migrated, failed, skipped, samples };
  }

  // 写回新结构并重算 search_text；不推进 version（维护性回填，避免让已打开的编辑端乐观锁失效）
  private async applyMigration(
    repo: Repository<KnowledgeEntryEntity>,
    entry: KnowledgeEntryEntity,
    structured: Record<string, unknown>
  ): Promise<void> {
    const tagNames = await this.loadTagNames(entry.id);
    entry.structured = structured;
    entry.structure_status = 'ready';
    entry.structure_error = null;
    entry.search_text = computeSearchText(entry.title, tagNames, structured, entry.original_text);
    await repo.save(entry);
  }

  // 失败只标记，不改 structured 与原文：前端按 needs_review 提示并回退原文展示
  private async markFailed(
    repo: Repository<KnowledgeEntryEntity>,
    entry: KnowledgeEntryEntity,
    reason: string
  ): Promise<void> {
    entry.structure_status = 'failed';
    entry.structure_error = {
      code: 'KNOWLEDGE_STRUCTURED_MIGRATION_FAILED',
      message: reason.slice(0, 200),
      migrated_at: new Date().toISOString()
    };
    await repo.save(entry);
  }

  private async loadTagNames(entryId: string): Promise<string[]> {
    const rows = await this.dataSource.query<Array<{ name: string }>>(
      `SELECT t.name FROM knowledge_entry_tags et
         JOIN knowledge_tags t ON t.id = et.tag_id
        WHERE et.entry_id = $1
        ORDER BY t.name ASC`,
      [entryId]
    );
    return rows.map((row) => row.name);
  }
}
