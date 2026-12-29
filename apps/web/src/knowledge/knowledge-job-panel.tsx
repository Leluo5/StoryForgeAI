// ============================================================================
// 接口契约 §5.7.2 / §5.7.4 / §5.7.5 库务 Job 结果查看与 apply / dismiss
//
// 职责（步 4 前端）：
//   - 创建库务任务：选工具（kind）+ 范围（全局库 / 当前作品库），条目来自页面选中或勾选
//   - 运行中展示进度（progress + SSE 事件；成功/失败事件后回拉完整 job）
//   - 成功后按 kind 渲染 result（单条平铺 / 批量 items），展示 result.meta 执行 Agent 与 Context 注入痕迹
//   - apply：按字段勾选 + 标签合并方式（tag_mode）；dismiss：二次确认
//   - 已消费任务只读（显示 accept / dismiss 与时间）；失败显示 error；一致性巡检 apply 置灰
//   - 409 / 422 业务子码转可读提示
//
// 边界：本组件只调用 knowledgeClient，不直写 L0；apply 落库由后端完成（D29：角色 Agent 不执行）。
// ============================================================================

import { useCallback, useEffect, useState, type JSX } from 'react';
import { Badge, Button, Spinner } from '@storyforge/ui';
import {
  KNOWLEDGE_AGENT_JOB_BATCH_LIMITS,
  knowledgeTypeLabel,
  type KnowledgeAgentJobKind,
  type KnowledgeAgentJobResultMeta,
  type KnowledgeJob,
  type KnowledgeJobApplyField,
  type KnowledgeJobConsumeResponse,
  type KnowledgeJobTagMode,
  type KnowledgeScope
} from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import {
  AGENT_SOURCE_LABEL,
  APPLY_FIELD_LABEL,
  KNOWLEDGE_AGENT_JOB_KINDS,
  KNOWLEDGE_AGENT_KIND_HINT,
  KNOWLEDGE_AGENT_KIND_LABEL,
  KNOWLEDGE_JOB_STATUS_BADGE,
  KNOWLEDGE_JOB_STATUS_LABEL,
  TAG_MODE_OPTIONS,
  applicableFieldsOf,
  isJobActive,
  isKnowledgeAgentJobKind,
  jobAfterEvent,
  jobAutoApplyMeta,
  jobAutoApplyText,
  jobProgressPercent,
  jobProgressText,
  jobResultMeta,
  jobResultRows,
  jobSubcode,
  kindLabelOf,
  knowledgeJobErrorMessage
} from './knowledge-job-view';
import { TrustAutoTagSwitch } from './trust-auto-tag-switch';
import { ModelBindingSelect } from '../agent/model-binding-select';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { describeEntryLaunchFailure, launchAgentTaskEntry } from '../agent-task/agent-task-entry-adapter';
import './knowledge-job-panel.css';

export interface KnowledgeJobPanelProps {
  /** 当前库范围：全局库不带 work_id，当前作品库带 work_id（§5.7.2 范围由 work_id 推导） */
  scope: KnowledgeScope;
  workId?: string;
  /** 页面带入的条目：详情=单条，勾选=批量 */
  entryIds: string[];
  /** 条目标题（可选，用于结果行显示；缺失时显示 id） */
  entryTitles?: Record<string, string>;
  /** apply 落库后通知父级刷新列表/详情 */
  onChanged?: () => void;
}

type View = 'list' | 'detail';

/** 时间显示：固定 `YYYY-MM-DD HH:mm`，避免依赖运行环境 locale */
function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function shortId(value: string): string {
  return value.length > 8 ? `${value.slice(0, 8)}…` : value;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asRecordArray(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null);
}

function confidenceText(value: number | undefined): string | null {
  return value === undefined ? null : `${Math.round(value * 100)}%`;
}

/** 应用结果摘要：`条目 x（类型、标签）` */
function appliedSummary(response: KnowledgeJobConsumeResponse, entryTitles?: Record<string, string>): string {
  if (response.applied.length === 0) return '应用完成：本次没有可写入的字段变化。';
  const parts = response.applied.map((item) => {
    const title = entryTitles?.[item.entry_id] ?? shortId(item.entry_id);
    const fields = item.fields.map((field) => APPLY_FIELD_LABEL[field]).join('、');
    return `${title}（${fields || '无变化'}）`;
  });
  return `已应用：${parts.join('；')}`;
}

// ───────────────────────────── 结果渲染 ─────────────────────────────

function ResultMeta({ meta }: { meta: KnowledgeAgentJobResultMeta }): JSX.Element {
  return (
    <p className="kb-job__meta" data-testid="job-result-meta">
      {meta.agent_id !== undefined && <span>执行 Agent：{shortId(meta.agent_id)}</span>}
      {meta.agent_source !== undefined && (
        <span>
          来源：{AGENT_SOURCE_LABEL[meta.agent_source]}
          {meta.agent_fallback ? '（已回落兜底）' : ''}
        </span>
      )}
      {meta.context_entry_ids !== undefined && <span>注入参考 {meta.context_entry_ids.length} 条</span>}
      {meta.context_truncated === true && <span>已截断</span>}
      {meta.context_error !== undefined && <span>Context 注入失败（不影响结果）</span>}
    </p>
  );
}

/** 单个条目在结果中的 payload 渲染（按 kind） */
function KindPayload({
  kind,
  payload,
  entryTitles
}: {
  kind: string;
  payload: Record<string, unknown>;
  entryTitles?: Record<string, string>;
}): JSX.Element {
  if (kind === 'kb.type_detect') {
    const type = asString(payload.type);
    const confidence = confidenceText(asNumber(payload.confidence));
    const reason = asString(payload.reason);
    const alternatives = asRecordArray(payload.alternatives);
    return (
      <div className="kb-job__payload">
        <p className="kb-job__payload-main">
          判定类型：<strong>{type ? knowledgeTypeLabel(type) : '—'}</strong>
          {confidence !== null && <span className="kb-job__metric">置信度 {confidence}</span>}
        </p>
        {reason !== undefined && <p className="kb-job__muted">{reason}</p>}
        {alternatives.length > 0 && (
          <p className="kb-job__muted">
            备选：
            {alternatives
              .map((item) => `${knowledgeTypeLabel(asString(item.type) ?? '')} ${confidenceText(asNumber(item.score)) ?? ''}`.trim())
              .join('、')}
          </p>
        )}
      </div>
    );
  }

  if (kind === 'kb.structure') {
    const type = asString(payload.type);
    const structured = payload.structured;
    const warnings = Array.isArray(payload.warnings)
      ? payload.warnings.filter((item): item is string => typeof item === 'string')
      : [];
    return (
      <div className="kb-job__payload">
        <p className="kb-job__payload-main">
          结构化类型：<strong>{type ? knowledgeTypeLabel(type) : '—'}</strong>
        </p>
        {typeof structured === 'object' && structured !== null && (
          <pre className="kb-job__json">{JSON.stringify(structured, null, 2)}</pre>
        )}
        {warnings.length > 0 && (
          <ul className="kb-job__list">
            {warnings.map((warning, index) => (
              <li key={`${index}-${warning}`} className="kb-job__muted">⚠ {warning}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (kind === 'kb.auto_tag') {
    const suggestions = asRecordArray(payload.suggestions);
    const candidates = asRecordArray(payload.new_tag_candidates);
    const prefilled = asRecordArray(payload.prefilled);
    return (
      <div className="kb-job__payload">
        {suggestions.length === 0 ? (
          <p className="kb-job__muted">没有标签建议。</p>
        ) : (
          <ul className="kb-job__chips">
            {suggestions.map((item, index) => {
              const name = asString(item.name) ?? '未命名';
              const confidence = confidenceText(asNumber(item.confidence));
              return (
                <li key={`${name}-${index}`} className="kb-job__chip">
                  <span className="kb-job__chip-name">{name}</span>
                  {confidence !== null && <span className="kb-job__metric">{confidence}</span>}
                  {asString(item.reason) !== undefined && (
                    <span className="kb-job__muted" title={asString(item.reason)}>{asString(item.reason)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {candidates.length > 0 && (
          <p className="kb-job__muted">新标签候选：{candidates.map((item) => asString(item.name) ?? '').filter(Boolean).join('、')}</p>
        )}
        {prefilled.length > 0 && (
          <p className="kb-job__muted">已预填：{prefilled.map((item) => asString(item.name) ?? '').filter(Boolean).join('、')}</p>
        )}
        {payload.llm_dropped === true && <p className="kb-job__muted">模型建议已被规则丢弃。</p>}
      </div>
    );
  }

  if (kind === 'kb.link_suggest') {
    const links = asRecordArray(payload.links);
    if (links.length === 0) return <p className="kb-job__muted">没有发现可关联条目。</p>;
    return (
      <ul className="kb-job__list">
        {links.map((link, index) => {
          const target = asString(link.target_entry_id) ?? '';
          const score = asNumber(link.score);
          return (
            <li key={`${target}-${index}`} className="kb-job__payload">
              <span className="kb-job__payload-main">
                → {entryTitles?.[target] ?? shortId(target)}
                {asString(link.relation) !== undefined && <span className="kb-job__muted"> · {asString(link.relation)}</span>}
                {score !== undefined && <span className="kb-job__metric">相似度 {Math.round(score * 100)}%</span>}
              </span>
              {asString(link.reason) !== undefined && <span className="kb-job__muted">{asString(link.reason)}</span>}
            </li>
          );
        })}
      </ul>
    );
  }

  if (kind === 'kb.consistency_check') {
    const findings = asRecordArray(payload.findings);
    if (findings.length === 0) return <p className="kb-job__muted">未发现一致性问题。</p>;
    return (
      <ul className="kb-job__list">
        {findings.map((finding, index) => {
          const level = asString(finding.level) ?? 'P2';
          const entryId = asString(finding.entry_id);
          return (
            <li key={`${level}-${index}`} className="kb-job__finding">
              <Badge variant={level === 'P0' ? 'danger' : level === 'P1' ? 'warning' : 'default'}>{level}</Badge>
              <span className="kb-job__payload-main">{asString(finding.message) ?? ''}</span>
              {entryId !== undefined && (
                <span className="kb-job__muted">{entryTitles?.[entryId] ?? shortId(entryId)}</span>
              )}
              {asString(finding.evidence) !== undefined && (
                <span className="kb-job__muted">{asString(finding.evidence)}</span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return <pre className="kb-job__json">{JSON.stringify(payload, null, 2)}</pre>;
}

function JobResult({
  job,
  entryTitles
}: {
  job: KnowledgeJob;
  entryTitles?: Record<string, string>;
}): JSX.Element {
  const rows = jobResultRows(job);
  const meta = jobResultMeta(job);
  return (
    <section className="kb-job__result" aria-label="任务结果" data-testid="job-result">
      {meta !== null && <ResultMeta meta={meta} />}
      <ul className="kb-job__list">
        {rows.map((row, index) => (
          <li key={row.entryId ?? `row-${index}`} className="kb-job__result-item">
            {row.entryId !== null && (
              <p className="kb-job__result-entry">条目：{entryTitles?.[row.entryId] ?? row.entryId}</p>
            )}
            <KindPayload kind={job.kind} payload={row.payload} {...(entryTitles ? { entryTitles } : {})} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// ───────────────────────────── 面板 ─────────────────────────────

/**
 * 库务任务面板（知识库管理中心弹窗内容）。
 * 列表 + 创建 + 详情三段在同一面板内切换，不新开独立页面。
 */
export function KnowledgeJobPanel({
  scope,
  workId,
  entryIds,
  entryTitles,
  onChanged
}: KnowledgeJobPanelProps): JSX.Element {
  // 模型配置中心 P2：库务 Agent 模型绑定入口（service-only 键 MODEL_CONFIG_CENTER，默认关）
  const modelConfigEnabled = readServiceOnlyFlag('MODEL_CONFIG_CENTER');
  const [view, setView] = useState<View>('list');
  const [jobs, setJobs] = useState<KnowledgeJob[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selected, setSelected] = useState<KnowledgeJob | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [kind, setKind] = useState<KnowledgeAgentJobKind>('kb.auto_tag');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [fields, setFields] = useState<KnowledgeJobApplyField[]>([]);
  const [tagMode, setTagMode] = useState<KnowledgeJobTagMode>('merge_empty_only');
  const [applying, setApplying] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const scopeText = scope === 'work' ? '当前作品库' : '全局库';
  const limit = KNOWLEDGE_AGENT_JOB_BATCH_LIMITS[kind];
  const overLimit = entryIds.length > limit;

  // ── 列表 ──
  const loadJobs = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const response = await knowledgeClient.listJobs({
        scope,
        ...(scope === 'work' && workId !== undefined ? { work_id: workId } : {})
      });
      setJobs(response.items.filter((item) => isKnowledgeAgentJobKind(item.kind)));
    } catch (cause) {
      setListError(knowledgeJobErrorMessage(cause, '库务任务列表加载失败，请重试。'));
    } finally {
      setListLoading(false);
    }
  }, [scope, workId]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // ── 详情回拉（成功/失败事件后取 result / error / 消费态） ──
  const refreshJob = useCallback(async (jobId: string, silent = false) => {
    if (!silent) setDetailLoading(true);
    try {
      const job = await knowledgeClient.getJob(jobId);
      setSelected(job);
      setJobs((prev) => prev.map((item) => (item.id === job.id ? job : item)));
      setDetailError(null);
    } catch (cause) {
      setDetailError(knowledgeJobErrorMessage(cause, '任务详情加载失败，请重试。'));
    } finally {
      if (!silent) setDetailLoading(false);
    }
  }, []);

  const openJob = useCallback(
    async (job: KnowledgeJob) => {
      setView('detail');
      setActionError(null);
      setActionNotice(null);
      setConfirmDismiss(false);
      setFields(applicableFieldsOf(job.kind));
      setTagMode('merge_empty_only');
      setSelected(job);
      await refreshJob(job.id);
    },
    [refreshJob]
  );

  // ── 进度：运行中订阅 SSE，按事件推进状态/进度，终态事件回拉完整 job（§5.7.2 / §5.7.3） ──
  const activeJobId = selected !== null && view === 'detail' && isJobActive(selected) ? selected.id : null;
  useEffect(() => {
    if (activeJobId === null) return;
    const stream = knowledgeClient.subscribeJobEvents(activeJobId, {
      onEvent: (event) => {
        // queued → running → progress → succeeded/failed：状态与进度即时推进，无需退出重进
        setSelected((prev) => (prev === null ? prev : jobAfterEvent(prev, event)));
        setJobs((prev) => prev.map((item) => jobAfterEvent(item, event)));
        // 终态：回拉 result / error / 消费态
        if (event.type === 'succeeded' || event.type === 'failed' || event.type === 'cancelled') {
          void refreshJob(activeJobId, true);
        }
      },
      onError: () => undefined
    });
    return () => stream.close();
  }, [activeJobId, refreshJob]);

  // ── 创建 ──
  const handleCreate = useCallback(async () => {
    if (entryIds.length === 0 || overLimit) return;
    setCreating(true);
    setCreateError(null);
    try {
      // P3-4：开关开启时库务任务打开浮窗（专用任务草案走既有库务 Job 执行器），不调用旧 createAgentJob
      const launch = await launchAgentTaskEntry({
        scope: 'knowledge_job',
        entry: 'knowledge',
        title: '知识库库务 · 知识库',
        workId: workId ?? null,
        context: {
          kind,
          library_scope: scope,
          entry_ids: entryIds,
          ...(scope === 'work' && workId !== undefined ? { work_id: workId } : {})
        },
        prefillMessage: '请为所选知识库条目执行库务任务。'
      });
      if (launch.opened) return;
      if (launch.reason !== 'disabled') {
        setCreateError(describeEntryLaunchFailure(launch));
        return;
      }
      const response = await knowledgeClient.createAgentJob({
        kind,
        ...(entryIds.length === 1 ? { entry_id: entryIds[0] as string } : { entry_ids: entryIds }),
        ...(scope === 'work' && workId !== undefined ? { work_id: workId } : {})
      });
      await loadJobs();
      const created = await knowledgeClient.getJob(response.job_id).catch(() => null);
      if (created !== null) {
        setSelected(created);
        setFields(applicableFieldsOf(created.kind));
        setTagMode('merge_empty_only');
      }
      setView('detail');
    } catch (cause) {
      setCreateError(knowledgeJobErrorMessage(cause, '创建库务任务失败，请稍后重试。'));
    } finally {
      setCreating(false);
    }
  }, [kind, entryIds, scope, workId, overLimit, loadJobs]);

  // ── 应用 ──
  /** 统一消费入口：人工勾选与「自动应用失败 → 人工应用标签」共用（字段与 tag_mode 由调用方给定） */
  const consumeWith = useCallback(async (applyFields: KnowledgeJobApplyField[], mode: KnowledgeJobTagMode) => {
    if (selected === null || applyFields.length === 0) return;
    setApplying(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const response = await knowledgeClient.applyAgentJob(selected.id, {
        fields: applyFields,
        ...(applyFields.includes('tags') ? { tag_mode: mode } : {})
      });
      const next: KnowledgeJob = {
        ...selected,
        consumed_at: response.consumed_at,
        consume_action: response.consume_action
      };
      setSelected(next);
      setJobs((prev) => prev.map((item) => (item.id === next.id ? next : item)));
      setActionNotice(appliedSummary(response, entryTitles));
      onChanged?.();
    } catch (cause) {
      setActionError(knowledgeJobErrorMessage(cause));
      if (jobSubcode(cause) === 'ALREADY_CONSUMED') void refreshJob(selected.id, true);
    } finally {
      setApplying(false);
    }
  }, [selected, entryTitles, onChanged, refreshJob]);

  const handleApply = useCallback(() => {
    if (fields.length === 0) return;
    return consumeWith(fields, tagMode);
  }, [consumeWith, fields, tagMode]);

  /** D-6 自动应用失败：与后端自动 apply 同口径（仅 tags、merge_empty_only），由作者显式触发 */
  const handleManualApplyTags = useCallback(() => consumeWith(['tags'], 'merge_empty_only'), [consumeWith]);

  // ── 驳回（二次确认后执行） ──
  const handleDismiss = useCallback(async () => {
    if (selected === null) return;
    setDismissing(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const response = await knowledgeClient.dismissAgentJob(selected.id);
      const next: KnowledgeJob = {
        ...selected,
        consumed_at: response.consumed_at,
        consume_action: response.consume_action
      };
      setSelected(next);
      setJobs((prev) => prev.map((item) => (item.id === next.id ? next : item)));
      setActionNotice('已驳回：该建议不会写入知识库。');
      setConfirmDismiss(false);
    } catch (cause) {
      setActionError(knowledgeJobErrorMessage(cause));
      setConfirmDismiss(false);
      if (jobSubcode(cause) === 'ALREADY_CONSUMED') void refreshJob(selected.id, true);
    } finally {
      setDismissing(false);
    }
  }, [selected, refreshJob]);

  const toggleField = useCallback((field: KnowledgeJobApplyField) => {
    setFields((prev) => (prev.includes(field) ? prev.filter((item) => item !== field) : [...prev, field]));
  }, []);

  // ───────────────────────── 列表视图 ─────────────────────────

  if (view === 'list') {
    return (
      <section className="kb-job" aria-label="库务任务">
        {/* D-6 作者级「信任自动标」设置：放在库务任务面板顶部（不新开页面 / 路由） */}
        <TrustAutoTagSwitch />
        {/* 模型配置中心 P2：库务 Agent 模型绑定（门控 MODEL_CONFIG_CENTER；不继承作品级与功能级） */}
        {modelConfigEnabled ? (
          <ModelBindingSelect
            scope="knowledge_agent"
            label="库务 Agent 模型"
            description="库务任务专用；不继承作品级与功能级配置"
            effectiveQuery={{ knowledge_agent: true }}
          />
        ) : null}
        <section className="kb-job__create" aria-label="创建库务任务">
          <div className="kb-job__create-row">
            <label className="kb-job__field">
              库务工具
              <select
                className="kb-job__select"
                aria-label="库务工具"
                value={kind}
                onChange={(event) => setKind(event.target.value as KnowledgeAgentJobKind)}
                disabled={creating}
              >
                {KNOWLEDGE_AGENT_JOB_KINDS.map((item) => (
                  <option key={item} value={item}>{KNOWLEDGE_AGENT_KIND_LABEL[item]}</option>
                ))}
              </select>
            </label>
            <Button
              variant="primary"
              size="sm"
              onClick={() => { void handleCreate(); }}
              loading={creating}
              disabled={entryIds.length === 0 || overLimit}
            >
              创建任务
            </Button>
          </div>
          <p className="kb-job__muted">{KNOWLEDGE_AGENT_KIND_HINT[kind]}</p>
          <p className="kb-job__muted" data-testid="kb-job-create-scope">
            范围：{scopeText} · 条目 {entryIds.length} 条（该工具上限 {limit} 条）
          </p>
          {entryIds.length === 0 && (
            <p className="kb-job__muted">先在列表选中条目或勾选条目，再创建库务任务。</p>
          )}
          {overLimit && (
            <p className="kb-job__error" role="alert">
              已选 {entryIds.length} 条，超过该工具单次上限 {limit} 条，请减少条目或改用批量上限更大的工具。
            </p>
          )}
          {createError !== null && <p className="kb-job__error" role="alert">{createError}</p>}
        </section>

        <section className="kb-job__list-section" aria-label="库务任务列表">
          <div className="kb-job__list-head">
            <span className="kb-job__list-title">最近库务任务</span>
            <Button variant="ghost" size="sm" onClick={() => { void loadJobs(); }} disabled={listLoading}>
              刷新
            </Button>
          </div>
          {listError !== null && <p className="kb-job__error" role="alert">{listError}</p>}
          {listLoading ? (
            <div className="kb-job__state" role="status"><Spinner size="sm" label="正在加载库务任务…" /></div>
          ) : jobs.length === 0 ? (
            <p className="kb-job__muted" role="status">还没有库务任务。</p>
          ) : (
            <ul className="kb-job__rows">
              {jobs.map((job) => (
                <li key={job.id}>
                  <button
                    type="button"
                    className="kb-job__row"
                    onClick={() => { void openJob(job); }}
                    aria-label={`查看任务 ${kindLabelOf(job.kind)}`}
                  >
                    <span className="kb-job__row-kind">{kindLabelOf(job.kind)}</span>
                    <Badge variant={KNOWLEDGE_JOB_STATUS_BADGE[job.status]}>
                      {KNOWLEDGE_JOB_STATUS_LABEL[job.status]}
                    </Badge>
                    <span className="kb-job__muted">{formatDateTime(job.created_at)}</span>
                    {job.consumed_at !== null && (
                      <span className="kb-job__row-consumed">
                        {job.consume_action === 'accept' ? '已应用' : '已驳回'}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>
    );
  }

  // ───────────────────────── 详情视图 ─────────────────────────

  const job = selected;
  const canConsume = job !== null && job.status === 'succeeded' && job.consumed_at === null;
  const consistencyOnly = job !== null && job.kind === 'kb.consistency_check';
  /** D-6：`result.meta.auto_apply` 存在时展示自动应用结论（applied 条数 / failed 原因） */
  const autoApply = job !== null ? jobAutoApplyMeta(job) : null;

  return (
    <section className="kb-job" aria-label="库务任务详情">
      <div className="kb-job__detail-head">
        <Button variant="ghost" size="sm" onClick={() => setView('list')}>返回任务列表</Button>
        {job !== null && (
          <span className="kb-job__detail-title">
            {kindLabelOf(job.kind)}
            <Badge variant={KNOWLEDGE_JOB_STATUS_BADGE[job.status]}>
              {KNOWLEDGE_JOB_STATUS_LABEL[job.status]}
            </Badge>
          </span>
        )}
      </div>

      {detailLoading && job === null ? (
        <div className="kb-job__state" role="status"><Spinner label="正在加载任务详情…" /></div>
      ) : job === null ? (
        <p className="kb-job__error" role="alert">{detailError ?? '任务详情不可用。'}</p>
      ) : (
        <>
          <p className="kb-job__muted">
            创建 {formatDateTime(job.created_at)} · 范围 {scopeText}
            {job.agent_id !== null && job.agent_id !== undefined && ` · 执行 Agent ${shortId(job.agent_id)}`}
          </p>

          {/* 运行中：进度条 + 进度文案（progress 与 SSE 事件同源） */}
          {isJobActive(job) && (
            <div className="kb-job__progress" role="status">
              <div
                className="kb-job__progress-bar"
                role="progressbar"
                aria-label="任务进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={jobProgressPercent(job)}
              >
                <span className="kb-job__progress-fill" style={{ transform: `scaleX(${jobProgressPercent(job) / 100})` }} />
              </div>
              <p className="kb-job__muted">
                {jobProgressText(job)} · {job.progress.stage}
              </p>
            </div>
          )}

          {/* 失败：展示 error（code / message） */}
          {job.status === 'failed' && (
            <div className="kb-job__error" role="alert" data-testid="kb-job-error">
              <p>执行失败：{job.error?.message ?? '未知原因'}</p>
              {job.error?.code !== undefined && <p className="kb-job__muted">错误码：{job.error.code}</p>}
            </div>
          )}

          {/* 成功：结果（按 kind） */}
          {job.status === 'succeeded' && <JobResult job={job} {...(entryTitles ? { entryTitles } : {})} />}

          {/* D-6 信任自动标：applied 显示补齐条数；failed 显示原因并提供人工 apply 入口 */}
          {job.status === 'succeeded' && autoApply !== null && (
            <div
              className={`kb-job__auto-apply${autoApply.status === 'failed' ? ' kb-job__auto-apply--failed' : ''}`}
              role={autoApply.status === 'failed' ? 'alert' : 'status'}
              data-testid="kb-job-auto-apply"
            >
              <p>{jobAutoApplyText(autoApply)}</p>
              {autoApply.status === 'failed' && canConsume && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => { void handleManualApplyTags(); }}
                  loading={applying}
                  disabled={dismissing}
                >
                  人工应用标签
                </Button>
              )}
            </div>
          )}

          {/* 已消费：只读，展示 accept / dismiss 与时间 */}
          {job.consumed_at !== null && job.consumed_at !== undefined && (
            <p className="kb-job__consumed" role="status" data-testid="kb-job-consumed">
              {`已${
                job.consume_action === 'dismiss'
                  ? '驳回'
                  : autoApply?.status === 'applied'
                    ? '采纳（已自动应用）'
                    : '采纳（已应用）'
              } · ${formatDateTime(job.consumed_at)}`}
            </p>
          )}

          {actionNotice !== null && <p className="kb-job__notice" role="status">{actionNotice}</p>}
          {actionError !== null && <p className="kb-job__error" role="alert">{actionError}</p>}

          {/* 可消费：字段勾选 + 标签合并方式 + apply / dismiss */}
          {canConsume && (
            <div className="kb-job__actions">
              {consistencyOnly ? (
                <p className="kb-job__muted" data-testid="kb-job-not-applicable">
                  一致性巡检只产出只读报告，不支持应用；如无需保留可驳回。
                </p>
              ) : (
                <>
                  <fieldset className="kb-job__fields">
                    <legend className="kb-job__legend">选择要应用的字段</legend>
                    {applicableFieldsOf(job.kind).map((field) => (
                      <label key={field} className="kb-job__check">
                        <input
                          type="checkbox"
                          checked={fields.includes(field)}
                          onChange={() => toggleField(field)}
                          aria-label={`应用字段 ${APPLY_FIELD_LABEL[field]}`}
                          disabled={applying || dismissing}
                        />
                        {APPLY_FIELD_LABEL[field]}
                      </label>
                    ))}
                  </fieldset>
                  {fields.includes('tags') && (
                    <label className="kb-job__field">
                      标签合并方式
                      <select
                        className="kb-job__select"
                        aria-label="标签合并方式"
                        value={tagMode}
                        onChange={(event) => setTagMode(event.target.value as KnowledgeJobTagMode)}
                        disabled={applying || dismissing}
                      >
                        {TAG_MODE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {fields.includes('tags') && (
                    <p className="kb-job__muted">
                      {TAG_MODE_OPTIONS.find((option) => option.value === tagMode)?.hint}
                    </p>
                  )}
                </>
              )}

              <div className="kb-job__buttons">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => { void handleApply(); }}
                  loading={applying}
                  disabled={consistencyOnly || fields.length === 0 || dismissing}
                  title={consistencyOnly ? '一致性巡检为只读报告，不支持应用' : undefined}
                >
                  应用选中字段
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmDismiss(true)}
                  disabled={applying || dismissing}
                >
                  驳回建议
                </Button>
              </div>

              {confirmDismiss && (
                <div className="kb-job__confirm" role="alertdialog" aria-label="确认驳回建议">
                  <p>驳回后该建议不会写入知识库，且不能再次应用。确定驳回？</p>
                  <div className="kb-job__buttons">
                    <Button variant="ghost" size="sm" onClick={() => setConfirmDismiss(false)} disabled={dismissing}>
                      取消
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => { void handleDismiss(); }} loading={dismissing}>
                      确认驳回
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 未成功且非运行中（取消）：说明不可消费 */}
          {!canConsume && job.status !== 'succeeded' && !isJobActive(job) && job.status !== 'failed' && (
            <p className="kb-job__muted">任务已取消，没有可消费的建议。</p>
          )}
        </>
      )}
    </section>
  );
}
