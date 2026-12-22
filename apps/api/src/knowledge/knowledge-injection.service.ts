// M3c-5 T09 生成前知识注入：解析校验 + Prompt 块渲染 + 预算降级
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §3.3、§5.4、§7
//       docs/01-产品与设计/知识库强化设计.md §5.2–§5.4
//
// 边界（L2 服务层）：
// - 只读知识库条目，不修改条目或正文。
// - 严格解析用于生成前确认条（跨作者/不存在 → 404；开关关闭 → 503）。
// - 生成链路使用 resolveForGeneration（fail-open）：预算不足、条目被删、开关关闭均返回空注入，
//   不抛错导致生成失败；渲染为纯函数，永不抛错。

import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException
} from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import type {
  KnowledgeInjection,
  KnowledgeInjectionRef,
  KnowledgePack
} from '@storyforge/contracts';
import {
  KNOWLEDGE_INJECTION_MAX_CHARS,
  KNOWLEDGE_INJECTION_MAX_ENTRIES,
  knowledgeTypeLabel
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';

/** 开关关闭时新端点的错误码（02 §7） */
export const KNOWLEDGE_INJECTION_DISABLED = 'KNOWLEDGE_INJECTION_DISABLED';

/** 单条摘要硬上限（02 §3.3 excerpt ≤400） */
const EXCERPT_MAX_CHARS = 400;

/** 超预算时为手动条目保留的最小摘要长度；不足则整条丢弃（降级而非抛错） */
const MIN_TRUNCATED_EXCERPT = 20;

/**
 * 解析候选：服务层从 DB 读出的最小字段集。
 * 纯函数 planKnowledgeInjection 只依赖该结构，便于单测覆盖预算与优先级。
 */
export interface KnowledgeInjectionCandidate {
  entry_id: string;
  title: string;
  entry_type: string;
  original_text: string;
  updated_at: Date;
  source?: 'manual' | 'recommend';
  reason?: string;
  /** 同源内排序权重（分层软召回 A–E 的分数）；缺省 0，旧路径行为不变 */
  priority?: number;
  /** 已软删：不插入 Prompt，只进 dropped_entry_ids */
  deleted?: boolean;
}

/** 空注入（开关关闭 / 生成链路 fail-open / 空输入共用） */
export function emptyKnowledgeInjection(): KnowledgeInjection {
  return { refs: [], total_chars: 0, dropped_entry_ids: [] };
}

/** 摘要归一化：去换行与连续空白，截断到 400 字（02 §5.4） */
export function normalizeInjectionExcerpt(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_MAX_CHARS);
}

function sourceRank(source: 'manual' | 'recommend' | undefined): number {
  return source === 'recommend' ? 1 : 0;
}

/**
 * 规划注入包（纯函数）：
 * 1. 手动来源优先，其次按 priority（分层召回分数）倒序，再按 updated_at 倒序。
 * 2. 最多 8 条；超出进 dropped_entry_ids。
 * 3. 正文预算 4000 字（标题 + 摘要）；手动条目可在预算内截断摘要，推荐条目放不下即丢。
 * 4. 已删除条目直接进 dropped；任何情况都不抛错。
 */
export function planKnowledgeInjection(
  candidates: KnowledgeInjectionCandidate[],
  options: { maxEntries?: number; maxChars?: number } = {}
): KnowledgeInjection {
  const maxEntries = options.maxEntries ?? KNOWLEDGE_INJECTION_MAX_ENTRIES;
  const maxChars = options.maxChars ?? KNOWLEDGE_INJECTION_MAX_CHARS;

  const ordered = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((left, right) => {
      const rank = sourceRank(left.candidate.source) - sourceRank(right.candidate.source);
      if (rank !== 0) return rank;
      const priority = (right.candidate.priority ?? 0) - (left.candidate.priority ?? 0);
      if (priority !== 0) return priority;
      const time = right.candidate.updated_at.getTime() - left.candidate.updated_at.getTime();
      if (time !== 0) return time;
      return left.index - right.index;
    });

  const refs: KnowledgeInjectionRef[] = [];
  const dropped: string[] = [];

  // 已删除条目不占 8 条名额，直接进 dropped
  const alive = ordered.filter(({ candidate }) => {
    if (candidate.deleted) {
      dropped.push(candidate.entry_id);
      return false;
    }
    return true;
  });

  // 数量上限：手动优先 + updated_at 倒序后保留前 8 条
  const selected = alive.slice(0, maxEntries);
  for (const { candidate } of alive.slice(maxEntries)) dropped.push(candidate.entry_id);

  const items = selected.map(({ candidate }) => {
    const source = candidate.source ?? 'manual';
    const title = candidate.title.slice(0, 200);
    const excerpt = normalizeInjectionExcerpt(candidate.original_text);
    return {
      source,
      ref: {
        entry_id: candidate.entry_id,
        title,
        entry_type: candidate.entry_type.slice(0, 32),
        excerpt,
        source,
        ...(candidate.reason ? { reason: candidate.reason } : {})
      } satisfies KnowledgeInjectionRef
    };
  });

  const costOf = (ref: KnowledgeInjectionRef): number => ref.title.length + ref.excerpt.length;
  let totalChars = items.reduce((sum, item) => sum + costOf(item.ref), 0);

  // 预算降级：先丢 recommend 中最长的；仍超再截断/丢弃最长的 manual。
  // 任何一步都不抛错，只减少条目或截断摘要。
  while (totalChars > maxChars) {
    const recommendIndex = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.source === 'recommend')
      .sort((left, right) => costOf(right.item.ref) - costOf(left.item.ref))[0];

    if (recommendIndex) {
      dropped.push(recommendIndex.item.ref.entry_id);
      totalChars -= costOf(recommendIndex.item.ref);
      items.splice(recommendIndex.index, 1);
      continue;
    }

    const manualIndex = items
      .map((item, index) => ({ item, index }))
      .sort((left, right) => costOf(right.item.ref) - costOf(left.item.ref))[0];
    if (!manualIndex) break;

    const excess = totalChars - maxChars;
    const truncatedLength = manualIndex.item.ref.excerpt.length - excess;
    if (truncatedLength >= MIN_TRUNCATED_EXCERPT) {
      manualIndex.item.ref.excerpt = manualIndex.item.ref.excerpt.slice(0, truncatedLength);
      totalChars = maxChars;
      break;
    }

    dropped.push(manualIndex.item.ref.entry_id);
    totalChars -= costOf(manualIndex.item.ref);
    items.splice(manualIndex.index, 1);
  }

  refs.push(...items.map((item) => item.ref));
  return { refs, total_chars: totalChars, dropped_entry_ids: dropped };
}

/**
 * 渲染【参考素材】块（纯函数，永不抛错）。
 * 位置约定：关系块之后、硬禁止之前；空注入返回空字符串。
 */
export function renderKnowledgePromptBlock(injection: KnowledgeInjection): string {
  if (injection.refs.length === 0) return '';
  const lines = injection.refs.map(
    (ref) => `- 《${ref.title}》（${knowledgeTypeLabel(ref.entry_type)}）：${ref.excerpt}`
  );
  return ['【参考素材】（作者点选，请合理参考，勿逐字照抄）', ...lines].join('\n');
}

/** input_summary 快照：knowledge_injection（02 契约）+ knowledgePack（审计/重放） */
export interface KnowledgeInputSummaryPatch {
  knowledge_injection: KnowledgeInjection;
  knowledgePack: KnowledgePack;
}

export function buildKnowledgeInputSummary(injection: KnowledgeInjection): KnowledgeInputSummaryPatch {
  const labels: Record<string, string> = {};
  for (const ref of injection.refs) labels[ref.entry_id] = ref.title;
  return {
    knowledge_injection: injection,
    knowledgePack: {
      entry_ids: injection.refs.map((ref) => ref.entry_id),
      labels,
      total_chars: injection.total_chars,
      dropped_entry_ids: injection.dropped_entry_ids
    }
  };
}

/**
 * 知识注入服务。
 * - resolveInjection：生成前确认条用；严格 404 / 503。
 * - resolveForGeneration：生成链路用；fail-open，任何异常返回空注入。
 * - resolveInputSummary：把解析结果转成 input_summary 补丁（T10 / 生成链路调用）。
 */
@Injectable()
export class KnowledgeInjectionService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** 生成前解析（严格）：开关关闭 503；作品/条目越权或不存在 404。 */
  async resolveInjection(
    authorId: string,
    workId: string,
    entryIds: string[]
  ): Promise<KnowledgeInjection> {
    if (!env.KNOWLEDGE_INJECTION) {
      throw new ServiceUnavailableException({
        code: KNOWLEDGE_INJECTION_DISABLED,
        message: '知识注入未启用'
      });
    }
    return this.resolveInternal(authorId, workId, entryIds);
  }

  /** 生成链路解析（fail-open）：关闭、越权、条目被删或 DB 异常均返回空注入。 */
  async resolveForGeneration(
    authorId: string,
    workId: string,
    entryIds: string[]
  ): Promise<KnowledgeInjection> {
    if (!env.KNOWLEDGE_INJECTION) return emptyKnowledgeInjection();
    try {
      return await this.resolveInternal(authorId, workId, entryIds);
    } catch {
      return emptyKnowledgeInjection();
    }
  }

  /** 生成侧快照：解析后写入 ai_tasks.input_summary。 */
  async resolveInputSummary(
    authorId: string,
    workId: string,
    entryIds: string[]
  ): Promise<KnowledgeInputSummaryPatch> {
    return buildKnowledgeInputSummary(await this.resolveInjection(authorId, workId, entryIds));
  }

  private async resolveInternal(
    authorId: string,
    workId: string,
    entryIds: string[]
  ): Promise<KnowledgeInjection> {
    const uniqueIds = [...new Set(entryIds)];
    if (uniqueIds.length === 0) return emptyKnowledgeInjection();

    return this.dataSource.transaction(async (manager) => {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId });
      if (!work || work.author_id !== authorId) {
        throw new NotFoundException('Work not found or not owned');
      }

      // 该作品已引用的全局条目也允许注入（02 §5.4 第 2 条）
      const refs = await manager.getRepository(KnowledgeWorkRefEntity).find({ where: { work_id: workId } });
      const referencedEntryIds = new Set(
        refs.map((ref) => ref.entry_id).filter((entryId): entryId is string => Boolean(entryId))
      );

      const entries = await manager.getRepository(KnowledgeEntryEntity).find({
        where: { id: In(uniqueIds) }
      });
      const byId = new Map(entries.map((entry) => [entry.id, entry]));

      const candidates: KnowledgeInjectionCandidate[] = uniqueIds.map((entryId) => {
        const entry = byId.get(entryId);
        if (!entry) throw new NotFoundException('Knowledge entry not found');
        this.assertEntryVisible(entry, authorId, workId, referencedEntryIds);
        return {
          entry_id: entry.id,
          title: entry.title,
          entry_type: entry.entry_type,
          original_text: entry.original_text,
          updated_at: entry.updated_at,
          source: 'manual',
          deleted: entry.deleted_at !== null
        };
      });

      return planKnowledgeInjection(candidates);
    });
  }

  /**
   * 可见性：本人全局条目、本人当前作品的作品域条目，或该作品已引用的条目。
   * 其余（跨作者、其他作品私有、不存在）统一 404，不泄露存在性。
   */
  private assertEntryVisible(
    entry: KnowledgeEntryEntity,
    authorId: string,
    workId: string,
    referencedEntryIds: Set<string>
  ): void {
    const owned = entry.owner_id === authorId;
    // W18 T06：全局条目必须 visibility='global' 才可注入（作品私有只在所属作品内可见）
    const ownGlobal =
      owned && entry.library_scope === 'global' && (entry.visibility ?? 'global') === 'global';
    const ownWork = owned && entry.library_scope === 'work' && entry.work_id === workId;
    if (ownGlobal || ownWork || referencedEntryIds.has(entry.id)) return;
    throw new NotFoundException('Knowledge entry not found');
  }
}
