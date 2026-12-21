// 接口契约 §5.7.5 库务 Job 消费（步 4 · K-Agent-2/3）：apply / dismiss
//
// 职责：作者显式确认后把 `result` 选定部分写入 L0（apply），或标记驳回（dismiss）。
// - 写库边界：apply 是唯一把库务建议写入条目的路径（D29：角色 Agent 不执行、不写库）。
// - 状态机：不新增状态值；消费态由 `consumed_at` / `consume_action` 表达（accept / dismiss）。
// - 幂等：行锁 + 已消费短路。已 accept 再 apply → 200 回放；已 dismiss 再 apply、
//   已 accept 再 dismiss → 409 ALREADY_CONSUMED。
// - 标签：默认 merge_empty_only（不覆盖人工 tags），支持 merge_add / replace（显式请求）。
// - 审计：apply 记 entryIds / jobId / operator / 变更字段摘要；dismiss 记驳回。
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  knowledgeEntryTypeSchema,
  KNOWLEDGE_TRUST_AUTO_TAG_APPLY_OPERATOR,
  KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE,
  type KnowledgeAgentJobKind,
  type KnowledgeJobApplyField,
  type KnowledgeJobApplyRequest,
  type KnowledgeJobConsumeAction,
  type KnowledgeJobConsumeResponse,
  type KnowledgeJobTagMode
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { AuditService } from '../revision/audit.service';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';

/** §5.7.5：按 kind 的全量可应用字段（`fields` 省略时的默认值） */
const APPLICABLE_FIELDS: Partial<Record<KnowledgeAgentJobKind, KnowledgeJobApplyField[]>> = {
  'kb.type_detect': ['type'],
  'kb.structure': ['type', 'structured'],
  'kb.auto_tag': ['tags'],
  'kb.link_suggest': ['links'],
  // 一致性检查为只读报告，不提供 apply
  'kb.consistency_check': []
};

export const KNOWLEDGE_JOB_CONSUME_NOT_APPLICABLE = 'KNOWLEDGE_JOB_NOT_APPLICABLE';
export const KNOWLEDGE_JOB_ALREADY_CONSUMED = 'ALREADY_CONSUMED';
export const KNOWLEDGE_JOB_INVALID_FIELDS = 'KNOWLEDGE_JOB_INVALID_FIELDS';

interface ResultItem {
  entry_id: string;
  payload: Record<string, unknown>;
}

/** apply 触发来源（D-6：作者人工 apply / 信任自动标自动 apply） */
export interface KnowledgeJobApplyOptions {
  trigger?: 'author' | 'trust_auto_tag';
}

/** 单条 apply 结果：响应字段清单 + 实际新增标签数（审计「应用条数」用） */
interface ApplyItemOutcome {
  fields: KnowledgeJobApplyField[];
  tagsAdded: number;
}

@Injectable()
export class KnowledgeAgentJobConsumeService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KnowledgeTagSuggestionService)
    private readonly tagSuggestions: KnowledgeTagSuggestionService,
    @Inject(KnowledgeEntriesService) private readonly entries: KnowledgeEntriesService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** POST /api/knowledge/jobs/:jobId/apply */
  async apply(
    authorId: string,
    jobId: string,
    request: KnowledgeJobApplyRequest,
    options: KnowledgeJobApplyOptions = {}
  ): Promise<KnowledgeJobConsumeResponse> {
    const touched: string[] = [];
    // 实际写入成功的条目（标签按「新增成功」计，避免 merge_empty_only 跳过时误记为已应用）
    const written: string[] = [];
    const tagMode: KnowledgeJobTagMode = request.tag_mode ?? 'merge_empty_only';
    const trigger = options.trigger ?? 'author';

    const response = await this.dataSource.transaction(async (manager) => {
      const job = await this.lockJob(manager, jobId, authorId);
      if (job.status !== 'succeeded') {
        throw this.notApplicable('作业未成功，不能应用');
      }
      if (job.consumed_at) {
        if (job.consume_action === 'accept') {
          // 200 回放（§5.7.5 推荐）：不再写库（D-6 自动 apply 后的人工重复 apply 同走此路径）
          return this.buildResponse(job, 'accept', this.applicableFields(job, request));
        }
        throw this.alreadyConsumed('作业已被驳回，不能再次应用');
      }

      const fields = this.applicableFields(job, request);
      const items = this.resultItems(job);
      if (items.length === 0) throw this.notApplicable('作业结果为空，不能应用');

      for (const item of items) {
        const outcome = await this.applyItem(manager, job, item, fields, tagMode, authorId);
        if (outcome.fields.length > 0 && !touched.includes(item.entry_id)) touched.push(item.entry_id);
        const wrote = outcome.tagsAdded > 0 || outcome.fields.some((field) => field !== 'tags');
        if (wrote && !written.includes(item.entry_id)) written.push(item.entry_id);
      }

      job.consumed_at = new Date();
      job.consume_action = 'accept';
      if (trigger === 'trust_auto_tag') {
        // D-6：把自动 apply 结果写入 result.meta.auto_apply（与消费态同事务，前端只读展示）
        const result = { ...((job.result ?? {}) as Record<string, unknown>) };
        const meta = { ...((result.meta as Record<string, unknown> | undefined) ?? {}) };
        meta.auto_apply = {
          status: 'applied',
          tag_mode: KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE,
          applied_count: written.length,
          entry_ids: written
        };
        job.result = { ...result, meta };
      }
      await manager.getRepository(KnowledgeJobEntity).save(job);
      await this.audit.record(
        authorId,
        'knowledge_job_apply',
        'knowledge_job',
        job.id,
        {
          kind: job.kind,
          entry_ids: items.map((item) => item.entry_id),
          fields,
          tag_mode: tagMode,
          // D-6：审计口径固定「谁触发、应用了几条」
          operator: trigger === 'trust_auto_tag' ? KNOWLEDGE_TRUST_AUTO_TAG_APPLY_OPERATOR : 'author',
          applied_count: written.length,
          applied_entry_ids: written,
          ...(trigger === 'trust_auto_tag' ? { trust_auto_tag: true } : {})
        },
        job.work_id ?? undefined,
        manager
      );
      return this.buildResponse(job, 'accept', fields);
    });

    // 事务提交后刷新检索文本（标签 / 结构化可能变化；失败不影响消费结果）
    for (const entryId of touched) {
      await this.entries.refreshSearchText(authorId, entryId).catch(() => undefined);
    }
    return response;
  }

  /** POST /api/knowledge/jobs/:jobId/dismiss */
  async dismiss(authorId: string, jobId: string): Promise<KnowledgeJobConsumeResponse> {
    return this.dataSource.transaction(async (manager) => {
      const job = await this.lockJob(manager, jobId, authorId);
      if (job.status !== 'succeeded') {
        throw this.notApplicable('作业未成功，不能驳回');
      }
      if (job.consumed_at) {
        if (job.consume_action === 'dismiss') {
          // 重复 dismiss → 200 回放（§5.7.5）
          return this.buildResponse(job, 'dismiss', []);
        }
        throw this.alreadyConsumed('作业已应用，不能驳回');
      }

      job.consumed_at = new Date();
      job.consume_action = 'dismiss';
      await manager.getRepository(KnowledgeJobEntity).save(job);
      await this.audit.record(
        authorId,
        'knowledge_job_dismiss',
        'knowledge_job',
        job.id,
        { kind: job.kind, entry_ids: this.resultItems(job).map((item) => item.entry_id) },
        job.work_id ?? undefined,
        manager
      );
      return this.buildResponse(job, 'dismiss', []);
    });
  }

  // ───────────────────────────── 内部 ─────────────────────────────

  /** 行锁读取 + 归属校验（非本人统一 404，不泄露存在性） */
  private async lockJob(
    manager: EntityManager,
    jobId: string,
    authorId: string
  ): Promise<KnowledgeJobEntity> {
    const job = await manager
      .getRepository(KnowledgeJobEntity)
      .createQueryBuilder('job')
      .setLock('pessimistic_write')
      .where('job.id = :jobId', { jobId })
      .getOne();
    if (!job || job.owner_id !== authorId) {
      throw new NotFoundException({ code: 'KNOWLEDGE_JOB_NOT_FOUND', message: '作业不存在' });
    }
    return job;
  }

  private applicableFields(
    job: KnowledgeJobEntity,
    request: KnowledgeJobApplyRequest
  ): KnowledgeJobApplyField[] {
    const allowed = APPLICABLE_FIELDS[job.kind as KnowledgeAgentJobKind];
    if (!allowed || allowed.length === 0) {
      throw this.notApplicable(`作业类型 ${job.kind} 不支持应用`);
    }
    if (!request.fields || request.fields.length === 0) return allowed;
    const invalid = request.fields.filter((field) => !allowed.includes(field));
    if (invalid.length > 0) {
      throw new BadRequestException({
        message: '请求包含该作业不可应用的字段',
        details: { subcode: KNOWLEDGE_JOB_INVALID_FIELDS, fields: invalid, allowed }
      });
    }
    return [...new Set(request.fields)];
  }

  /** result → 条目列表（单条平铺 / 批量 items，§5.7.4） */
  private resultItems(job: KnowledgeJobEntity): ResultItem[] {
    const result = (job.result ?? {}) as Record<string, unknown>;
    if (Array.isArray(result.items)) {
      return (result.items as Array<Record<string, unknown>>)
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map((item) => ({ entry_id: String(item.entry_id ?? ''), payload: item }))
        .filter((item) => item.entry_id.length > 0);
    }
    const single =
      job.entry_id ??
      (Array.isArray(job.input?.entry_ids)
        ? (job.input.entry_ids as unknown[]).find((v): v is string => typeof v === 'string')
        : undefined);
    if (!single) return [];
    return [{ entry_id: single, payload: result }];
  }

  private async applyItem(
    manager: EntityManager,
    job: KnowledgeJobEntity,
    item: ResultItem,
    fields: KnowledgeJobApplyField[],
    tagMode: KnowledgeJobTagMode,
    authorId: string
  ): Promise<ApplyItemOutcome> {
    const entryRepo = manager.getRepository(KnowledgeEntryEntity);
    const entry = await entryRepo.findOneBy({ id: item.entry_id });
    // 归属复核：全局库须本人；作品库须同一作品（创建时已校验作品归属）
    const owned = entry
      ? job.library_scope === 'work'
        ? entry.library_scope === 'work' && entry.work_id === job.work_id
        : entry.owner_id === authorId && entry.library_scope === 'global'
      : false;
    if (!entry || entry.deleted_at || !owned) {
      throw new NotFoundException({
        code: 'KNOWLEDGE_ENTRY_NOT_FOUND',
        message: '知识条目不存在',
        details: { entry_id: item.entry_id }
      });
    }
    const applied: KnowledgeJobApplyField[] = [];
    let dirty = false;
    let tagsAdded = 0;

    if (fields.includes('type')) {
      const parsed = knowledgeEntryTypeSchema.safeParse(item.payload.type);
      if (parsed.success) {
        entry.entry_type = parsed.data;
        entry.type_source = 'auto';
        const confidence = item.payload.confidence;
        if (typeof confidence === 'number' && Number.isFinite(confidence)) {
          entry.type_confidence = Math.min(1, Math.max(0, confidence)).toFixed(2);
        }
        dirty = true;
        applied.push('type');
      }
    }

    if (fields.includes('structured') && isPlainObject(item.payload.structured)) {
      entry.structured = item.payload.structured;
      entry.structure_status = 'ready';
      entry.structure_error = null;
      dirty = true;
      applied.push('structured');
    }

    if (dirty) await entryRepo.save(entry);

    if (fields.includes('tags')) {
      const names = this.suggestionNames(item.payload);
      if (names.length > 0) {
        const outcome = await this.tagSuggestions.applyTagsByName(
          manager,
          authorId,
          entry.id,
          names,
          tagMode
        );
        if (outcome.added.length > 0 || tagMode === 'merge_empty_only') applied.push('tags');
        tagsAdded = outcome.added.length;
      }
    }

    if (fields.includes('links')) {
      const added = await this.applyLinks(manager, entry, item.payload, authorId);
      if (added > 0) applied.push('links');
    }

    return { fields: applied, tagsAdded };
  }

  private suggestionNames(payload: Record<string, unknown>): string[] {
    if (!Array.isArray(payload.suggestions)) return [];
    return (payload.suggestions as Array<Record<string, unknown>>)
      .map((suggestion) => (typeof suggestion.name === 'string' ? suggestion.name.trim() : ''))
      .filter((name) => name.length > 0);
  }

  /** 关联建议落库：不自动建边，apply 时按 result.links 建 manual 关联（幂等） */
  private async applyLinks(
    manager: EntityManager,
    entry: KnowledgeEntryEntity,
    payload: Record<string, unknown>,
    authorId: string
  ): Promise<number> {
    if (!Array.isArray(payload.links)) return 0;
    const candidates = (payload.links as Array<Record<string, unknown>>)
      .map((link) => ({
        target: typeof link.target_entry_id === 'string' ? link.target_entry_id : '',
        score: typeof link.score === 'number' && Number.isFinite(link.score) ? link.score : null
      }))
      .filter((link) => link.target.length > 0 && link.target !== entry.id);
    if (candidates.length === 0) return 0;

    // 目标条目必须同域可见（作者全局库 / 同作品库），否则静默跳过，不泄露存在性
    const targets = await manager.getRepository(KnowledgeEntryEntity).find({
      where: { id: In(candidates.map((candidate) => candidate.target)) }
    });
    const visible = new Map(
      targets
        .filter((target) => {
          if (target.deleted_at) return false;
          return entry.library_scope === 'work'
            ? target.library_scope === 'work' && target.work_id === entry.work_id
            : target.library_scope === 'global' && target.owner_id === entry.owner_id;
        })
        .map((target) => [target.id, target])
    );

    let added = 0;
    for (const candidate of candidates) {
      if (!visible.has(candidate.target)) continue;
      try {
        await manager.getRepository(KnowledgeEntryLinkEntity).insert({
          id: randomUUID(),
          owner_id: entry.owner_id,
          library_scope: entry.library_scope,
          work_id: entry.library_scope === 'work' ? entry.work_id : null,
          source_entry_id: entry.id,
          target_entry_id: candidate.target,
          kind: 'manual',
          score: candidate.score === null ? null : candidate.score.toFixed(4),
          created_by: authorId
        });
        added += 1;
      } catch (err) {
        // UNIQUE(source, target, kind)：已建边则幂等跳过
        if ((err as { code?: string })?.code !== '23505') throw err;
      }
    }
    return added;
  }

  private buildResponse(
    job: KnowledgeJobEntity,
    action: KnowledgeJobConsumeAction,
    appliedFields: KnowledgeJobApplyField[]
  ): KnowledgeJobConsumeResponse {
    const applied = action === 'dismiss'
      ? []
      : this.resultItems(job).map((item) => ({
          entry_id: item.entry_id,
          fields: appliedFields.filter((field) => this.payloadHasField(item.payload, field))
        }));
    return {
      job_id: job.id,
      consume_action: action,
      consumed_at: (job.consumed_at ?? new Date()).toISOString(),
      applied
    };
  }

  private payloadHasField(payload: Record<string, unknown>, field: KnowledgeJobApplyField): boolean {
    switch (field) {
      case 'type':
        return knowledgeEntryTypeSchema.safeParse(payload.type).success;
      case 'structured':
        return isPlainObject(payload.structured);
      case 'tags':
        return Array.isArray(payload.suggestions) && payload.suggestions.length > 0;
      case 'links':
        return Array.isArray(payload.links) && payload.links.length > 0;
    }
  }

  private notApplicable(message: string): HttpException {
    return new UnprocessableEntityException({
      message,
      details: { subcode: KNOWLEDGE_JOB_CONSUME_NOT_APPLICABLE }
    });
  }

  private alreadyConsumed(message: string): HttpException {
    return new ConflictException({
      message,
      details: { subcode: KNOWLEDGE_JOB_ALREADY_CONSUMED }
    });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
