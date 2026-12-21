// ============================================================================
// 接口契约 §5.7.4 / §5.7.5 库务 Job 视图层（纯函数，不依赖 React）
//
// 职责：
//   - kind / status / apply 字段的中文文案与可用字段（按 kind 冻结）
//   - `result` 归一化（单条平铺 / 批量 result.items）与 `result.meta` 侧车
//   - 进度归一化（progress.percent 优先，缺省按 processed/total）
//   - 错误子码 → 可读提示（409 ALREADY_CONSUMED、422 KNOWLEDGE_JOB_NOT_APPLICABLE /
//     BATCH_LIMIT_EXCEEDED、400 KNOWLEDGE_JOB_INVALID_FIELDS、409 TOOL_DISABLED 等）
//
// 边界：这里只做展示与文案映射，不发请求、不写库；apply 是否可点由组件结合状态判断。
// ============================================================================

import { ApiError } from '../api/client';
import type {
  KnowledgeAgentJobKind,
  KnowledgeAgentJobResultMeta,
  KnowledgeAutoApplyMeta,
  KnowledgeJob,
  KnowledgeJobApplyField,
  KnowledgeJobEvent,
  KnowledgeJobStatus,
  KnowledgeJobTagMode
} from '@storyforge/contracts';

/** 展示顺序：与挂载设计 §3.3 工具表一致 */
export const KNOWLEDGE_AGENT_JOB_KINDS: readonly KnowledgeAgentJobKind[] = [
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
];

export const KNOWLEDGE_AGENT_KIND_LABEL: Record<KnowledgeAgentJobKind, string> = {
  'kb.type_detect': '类型判定',
  'kb.structure': '结构化拆分',
  'kb.auto_tag': '自动打标',
  'kb.link_suggest': '关联建议',
  'kb.consistency_check': '一致性巡检'
};

export const KNOWLEDGE_AGENT_KIND_HINT: Record<KnowledgeAgentJobKind, string> = {
  'kb.type_detect': '判定条目类型（入库前），仅建议不写库',
  'kb.structure': '产出结构化草案，应用后写入条目',
  'kb.auto_tag': '产出标签建议，应用时才写入标签',
  'kb.link_suggest': '产出关联建议，应用时才建边',
  'kb.consistency_check': '只读巡检报告，不可应用'
};

export type JobStatusBadgeVariant = 'default' | 'success' | 'warning' | 'danger';

export const KNOWLEDGE_JOB_STATUS_LABEL: Record<KnowledgeJobStatus, string> = {
  queued: '排队中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消'
};

export const KNOWLEDGE_JOB_STATUS_BADGE: Record<KnowledgeJobStatus, JobStatusBadgeVariant> = {
  queued: 'default',
  running: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'default'
};

/** §5.7.5：按 kind 的全量可应用字段；一致性巡视为只读报告（空数组 = 不可应用） */
export const KNOWLEDGE_JOB_APPLICABLE_FIELDS: Record<KnowledgeAgentJobKind, readonly KnowledgeJobApplyField[]> = {
  'kb.type_detect': ['type'],
  'kb.structure': ['type', 'structured'],
  'kb.auto_tag': ['tags'],
  'kb.link_suggest': ['links'],
  'kb.consistency_check': []
};

export const APPLY_FIELD_LABEL: Record<KnowledgeJobApplyField, string> = {
  type: '类型',
  structured: '结构化',
  tags: '标签',
  links: '关联'
};

export const TAG_MODE_OPTIONS: ReadonlyArray<{ value: KnowledgeJobTagMode; label: string; hint: string }> = [
  { value: 'merge_empty_only', label: '仅填空', hint: '条目不覆盖已有人工标签（默认，推荐）' },
  { value: 'merge_add', label: '追加', hint: '在已有标签后追加建议标签' },
  { value: 'replace', label: '覆盖', hint: '用建议标签替换条目标签（谨慎）' }
];

export function isKnowledgeAgentJobKind(kind: string): kind is KnowledgeAgentJobKind {
  return (KNOWLEDGE_AGENT_JOB_KINDS as readonly string[]).includes(kind);
}

export function kindLabelOf(kind: string): string {
  return isKnowledgeAgentJobKind(kind) ? KNOWLEDGE_AGENT_KIND_LABEL[kind] : kind;
}

export function applicableFieldsOf(kind: string): KnowledgeJobApplyField[] {
  return isKnowledgeAgentJobKind(kind) ? [...KNOWLEDGE_JOB_APPLICABLE_FIELDS[kind]] : [];
}

/** 作业是否仍在推进（用于进度条与 SSE 订阅） */
export function isJobActive(job: Pick<KnowledgeJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running';
}

/**
 * SSE 事件推进作业视图（接口契约 §5.7.2：queued → running → progress → 终态）。
 * 只推进状态与进度；`result` / `error` / 消费态以终态回拉的 GET 详情为准。
 * 非本作业事件、非进度事件缺 `progress` 时保持原进度。
 */
export function jobAfterEvent(job: KnowledgeJob, event: KnowledgeJobEvent): KnowledgeJob {
  if (event.job_id !== job.id) return job;
  const progress = event.progress ?? job.progress;
  switch (event.type) {
    case 'queued':
      return { ...job, status: 'queued', progress };
    case 'running':
      return { ...job, status: 'running', progress };
    case 'progress':
      return { ...job, status: job.status === 'queued' ? 'running' : job.status, progress };
    case 'succeeded':
    case 'failed':
    case 'cancelled':
      return { ...job, status: event.type, progress };
    default:
      return job;
  }
}

/** 进度百分比：优先服务端 percent，缺省按 processed/total，钳制 0–100 */
export function jobProgressPercent(job: Pick<KnowledgeJob, 'progress'>): number {
  const { percent, processed, total } = job.progress;
  const raw = Number.isFinite(percent) && percent > 0
    ? percent
    : total > 0
      ? Math.round((processed / total) * 100)
      : 0;
  return Math.min(100, Math.max(0, raw));
}

/** 进度文案：`已处理/总数 · 百分比` */
export function jobProgressText(job: Pick<KnowledgeJob, 'progress'>): string {
  const { processed, total } = job.progress;
  return `${processed}/${total} · ${jobProgressPercent(job)}%`;
}

// ───────────────────────────── result 归一化（§5.7.4） ─────────────────────────────

export interface JobResultRow {
  entryId: string | null;
  payload: Record<string, unknown>;
}

/** 批量 `result.items = [{ entry_id, ...payload }]`；单条字段平铺在 `result` */
export function jobResultRows(job: KnowledgeJob): JobResultRow[] {
  const result = job.result ?? {};
  const items = Array.isArray(result.items) ? result.items : null;
  if (items) {
    return items
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        entryId: typeof item.entry_id === 'string' ? item.entry_id : null,
        payload: item
      }));
  }
  return [{ entryId: job.entry_id ?? null, payload: result }];
}

/** `result.meta` 侧车（执行 Agent / ContextPort 注入痕迹；apply 忽略） */
export function jobResultMeta(job: KnowledgeJob): KnowledgeAgentJobResultMeta | null {
  const meta = (job.result ?? {}).meta;
  return typeof meta === 'object' && meta !== null && !Array.isArray(meta)
    ? (meta as KnowledgeAgentJobResultMeta)
    : null;
}

/** meta.agent_source → 文案 */
export const AGENT_SOURCE_LABEL: Record<'request' | 'tool' | 'fallback', string> = {
  request: '本次指定',
  tool: '工具绑定',
  fallback: '系统兜底'
};

/**
 * D-6 信任自动标侧车（`result.meta.auto_apply`）：仅作者开关 on 的 `kb.auto_tag` 成功后出现。
 * 形状不合法（未知 status / 缺字段）时按不存在处理，不阻断结果展示。
 */
export function jobAutoApplyMeta(job: KnowledgeJob): KnowledgeAutoApplyMeta | null {
  const meta = jobResultMeta(job);
  const autoApply = meta?.auto_apply;
  if (autoApply === undefined) return null;
  if (autoApply.status !== 'applied' && autoApply.status !== 'failed') return null;
  return autoApply;
}

/** 自动应用结论文案：applied 说明条数（只补空），failed 带原因 */
export function jobAutoApplyText(autoApply: KnowledgeAutoApplyMeta): string {
  if (autoApply.status === 'applied') {
    return `已自动应用标签建议：本次为 ${autoApply.applied_count} 个条目补齐空标签（只补空，不覆盖已有）。`;
  }
  return `自动应用标签失败：${autoApply.error ?? '未知原因'}。任务结果仍可人工应用。`;
}

// ───────────────────────────── 错误文案 ─────────────────────────────

/** 业务子码（服务端放 details.subcode；兼容旧实现的 details.code 与顶层 code） */
export function jobSubcode(cause: unknown): string | undefined {
  if (!(cause instanceof ApiError)) return undefined;
  const details = cause.details as { subcode?: unknown; code?: unknown; max?: unknown } | undefined;
  if (details && typeof details.subcode === 'string') return details.subcode;
  if (details && typeof details.code === 'string') return details.code;
  return cause.code;
}

export const KNOWLEDGE_JOB_ERROR_MESSAGE: Record<string, string> = {
  // §5.7.5 消费
  KNOWLEDGE_JOB_NOT_APPLICABLE: '该任务当前不可应用（未成功、结果为空，或类型不提供应用）。',
  ALREADY_CONSUMED: '该任务已被处理（已应用或已驳回），已刷新为只读状态。',
  KNOWLEDGE_JOB_INVALID_FIELDS: '所选字段中包含该任务不支持的项，请重新勾选。',
  // §5.7.2 创建
  TOOL_DISABLED: '该库务工具已停用，请先在「Agent 管理 · 知识库工具」中启用。',
  JOB_IN_FLIGHT: '该条目已有同类库务任务在执行，请等待完成后再试。',
  BATCH_LIMIT_EXCEEDED: '所选条目数超过该工具的单次上限，请减少条目或拆批创建。',
  RATE_LIMITED: '操作过于频繁或并发任务过多，请稍后再试。',
  AGENT_NOT_BINDABLE: '角色 Agent 不能执行知识库任务，请改选可绑定的执行 Agent。',
  KNOWLEDGE_ENTRY_NOT_FOUND: '知识条目不存在或已被删除，请刷新列表。',
  KNOWLEDGE_JOB_NOT_FOUND: '库务任务不存在或无权查看。'
};

/** create / apply / dismiss 失败提示：已知子码给可读文案，其余沿用服务端 message */
export function knowledgeJobErrorMessage(cause: unknown, fallback = '库务任务操作失败，请稍后重试。'): string {
  const subcode = jobSubcode(cause);
  if (subcode !== undefined && KNOWLEDGE_JOB_ERROR_MESSAGE[subcode]) {
    return KNOWLEDGE_JOB_ERROR_MESSAGE[subcode] as string;
  }
  if (cause instanceof ApiError) {
    if (cause.status === 409) return '任务状态已变化，请刷新后重试。';
    if (cause.status === 422) return '该任务当前不可应用。';
    if (cause.status === 429) return KNOWLEDGE_JOB_ERROR_MESSAGE.RATE_LIMITED as string;
    if (cause.message) return cause.message;
  }
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback;
}
