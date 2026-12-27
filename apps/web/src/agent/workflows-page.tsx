import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import type { WorkflowListItem, WorkflowStatus, WorkflowPlatform, WorkflowVersionSummary, AiTask } from '@storyforge/contracts';
import { useSyncExternalStore } from 'react';
import {
  listWorkflows,
  createWorkflow,
  updateWorkflow,
  archiveWorkflow,
  restoreWorkflow,
  deleteWorkflow,
  listWorkflowVersions,
  rollbackWorkflow,
  runWorkflow,
  getWorkflowRunStatus
} from './workflow-client';
import { getRuntimeFlagsState, subscribeRuntimeFlags, readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { ModelBindingSelect } from './model-binding-select';
import './workflows-page.css';

const PLATFORM_LABEL: Record<WorkflowPlatform, string> = {
  coze: 'Coze',
  flowise: 'Flowise',
  n8n: 'n8n'
};

const STATUS_LABEL: Record<WorkflowStatus, string> = {
  active: '启用',
  disabled: '停用',
  archived: '已归档'
};

/** 运行任务状态中文标签（F-10） */
const RUN_STATUS_LABEL: Record<AiTask['status'], string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消'
};

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 新建/编辑工作流的表单状态 */
interface WorkflowForm {
  id: string | null;
  name: string;
  description: string;
  model: string;
  workflow_id: string;
  workspace_id: string;
}

const EMPTY_FORM: WorkflowForm = {
  id: null, name: '', description: '', model: '', workflow_id: '', workspace_id: ''
};

/** 单次工作流运行的前端状态（F-10 / T3.3） */
interface WorkflowRunState {
  aiTaskId: string;
  status: AiTask['status'] | null;
  error: string | null;
  updatedAt: string | null;
  submitting: boolean;
}

/** 运行状态轮询间隔（ms）与终态集合 */
const RUN_POLL_INTERVAL_MS = 3000;
const RUN_TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

/** 从任务 error record 提取可读摘要（契约 error 为 record，常见 message 字段） */
function extractRunError(error: Record<string, unknown>): string {
  if (typeof error.message === 'string' && error.message) return error.message;
  if (typeof error.code === 'string' && error.code) return error.code;
  return '运行失败';
}

/**
 * 工作流管理页（/workflows）。
 * 列表 + 搜索（keyword/status 过滤）+ 创建/编辑（内联表单）+ 启用/停用 + 归档/恢复 + 版本历史回滚。
 * 数据来自 /ai-workflows 全套接口，视觉交互对齐智能体管理模块。
 */
export function WorkflowsPage(): JSX.Element {
  // 门控：AI_WORKFLOW_RUN（service-only 键）关闭时运行入口不渲染、零请求（出口判据 2）
  useSyncExternalStore(subscribeRuntimeFlags, getRuntimeFlagsState);
  const workflowRunEnabled = readServiceOnlyFlag('AI_WORKFLOW_RUN');
  // 模型配置中心 P2：实例级工作流模型绑定入口（service-only 键 MODEL_CONFIG_CENTER，默认关）
  const modelConfigEnabled = readServiceOnlyFlag('MODEL_CONFIG_CENTER');

  const [workflows, setWorkflows] = useState<WorkflowListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // 筛选/分页
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<WorkflowStatus | ''>('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  // 表单
  const [form, setForm] = useState<WorkflowForm | null>(null);

  // 版本历史面板（key=workflowId）
  const [versionsOpen, setVersionsOpen] = useState<string | null>(null);
  const [versions, setVersions] = useState<WorkflowVersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  // 运行状态（F-10 / T3.3，key=workflowId）
  const [runs, setRuns] = useState<Record<string, WorkflowRunState>>({});
  const pollTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // T4.4：运行请求期复用同一幂等键（成功/失败后清 null），服务端同键重复提交返回既有任务
  const runKeyRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listWorkflows({
        ...(keyword ? { keyword } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        page,
        page_size: pageSize
      });
      setWorkflows(res.workflows);
      setTotal(res.total);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '工作流加载失败');
      setWorkflows([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [keyword, statusFilter, page]);

  useEffect(() => { void load(); }, [load]);

  const totalPages = useMemo(() => Math.max(1, Math.ceil(total / pageSize)), [total, pageSize]);

  /** 打开新建表单 */
  function startCreate(): void {
    if (busy) return;
    setForm({ ...EMPTY_FORM, model: 'gpt-4o-mini' });
    setError('');
  }

  /** 打开编辑表单 */
  function startEdit(wf: WorkflowListItem): void {
    if (busy) return;
    setForm({
      id: wf.id,
      name: wf.name,
      description: wf.description ?? '',
      model: wf.llm_config?.model ?? '',
      workflow_id: wf.platform_config?.workflow_id ?? '',
      workspace_id: wf.platform_config?.workspace_id ?? ''
    });
    setError('');
  }

  function cancelForm(): void {
    setForm(null);
  }

  /** 保存（创建或更新） */
  async function saveForm(): Promise<void> {
    if (!form || busy) return;
    setBusy(form.id ? 'save:edit' : 'save:create');
    setError('');
    try {
      const platform_config = {
        ...(form.workflow_id ? { workflow_id: form.workflow_id } : {}),
        ...(form.workspace_id ? { workspace_id: form.workspace_id } : {})
      };
      if (form.id) {
        await updateWorkflow(form.id, {
          name: form.name,
          description: form.description,
          llm_config: { model: form.model },
          ...(Object.keys(platform_config).length ? { platform_config } : {})
        });
      } else {
        await createWorkflow({
          name: form.name,
          description: form.description,
          llm_config: { model: form.model },
          platform_config
        });
      }
      setForm(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setBusy(null);
    }
  }

  /** 切换启用/停用 */
  async function toggleStatus(wf: WorkflowListItem): Promise<void> {
    if (busy) return;
    setBusy(`status:${wf.id}`);
    setError('');
    try {
      await updateWorkflow(wf.id, { status: wf.status === 'active' ? 'disabled' : 'active' });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '状态切换失败');
    } finally {
      setBusy(null);
    }
  }

  /** 归档 */
  async function handleArchive(wf: WorkflowListItem): Promise<void> {
    if (busy) return;
    if (!window.confirm(`确定归档「${wf.name}」吗？归档后可恢复，也可删除。`)) return;
    setBusy(`archive:${wf.id}`);
    setError('');
    try {
      await archiveWorkflow(wf.id, { note: '手动归档' });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '归档失败');
    } finally {
      setBusy(null);
    }
  }

  /** 恢复 */
  async function handleRestore(wf: WorkflowListItem): Promise<void> {
    if (busy) return;
    setBusy(`restore:${wf.id}`);
    setError('');
    try {
      await restoreWorkflow(wf.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复失败');
    } finally {
      setBusy(null);
    }
  }

  /** 删除（已归档直接删；未归档弹确认后强制删） */
  async function handleDelete(wf: WorkflowListItem): Promise<void> {
    if (busy) return;
    const msg = wf.status === 'archived'
      ? `确定删除「${wf.name}」吗？删除后不可恢复。`
      : `「${wf.name}」尚未归档，删除需强制。确定删除吗？`;
    if (!window.confirm(msg)) return;
    setBusy(`delete:${wf.id}`);
    setError('');
    try {
      await deleteWorkflow(wf.id, true);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除失败');
    } finally {
      setBusy(null);
    }
  }

  /** 打开/关闭版本历史 */
  async function toggleVersions(wf: WorkflowListItem): Promise<void> {
    if (versionsOpen === wf.id) { setVersionsOpen(null); return; }
    setVersionsOpen(wf.id);
    setVersionsLoading(true);
    setVersions([]);
    try {
      const res = await listWorkflowVersions(wf.id);
      setVersions(res.versions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '版本加载失败');
    } finally {
      setVersionsLoading(false);
    }
  }

  /** 回滚到指定版本 */
  async function handleRollback(wf: WorkflowListItem, versionNo: number): Promise<void> {
    if (busy) return;
    if (!window.confirm(`确定回滚「${wf.name}」到 v${versionNo} 吗？当前内容将被该版本快照覆盖。`)) return;
    setBusy(`rollback:${wf.id}:${versionNo}`);
    setError('');
    try {
      await rollbackWorkflow(wf.id, versionNo, { note: `回滚至 v${versionNo}` });
      setVersionsOpen(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '回滚失败');
    } finally {
      setBusy(null);
    }
  }

  /** 清理某工作流的运行轮询定时器 */
  function clearRunPoll(workflowId: string): void {
    const timer = pollTimers.current[workflowId];
    if (timer !== undefined) {
      clearTimeout(timer);
      delete pollTimers.current[workflowId];
    }
  }

  /** 轮询一次运行状态；终态停止轮询 */
  async function pollRunOnce(workflowId: string, aiTaskId: string): Promise<void> {
    try {
      const task = await getWorkflowRunStatus(workflowId, aiTaskId);
      setRuns((prev) => ({
        ...prev,
        [workflowId]: {
          aiTaskId,
          status: task.status,
          error: task.error ? extractRunError(task.error) : null,
          updatedAt: task.updated_at,
          submitting: false
        }
      }));
      if (!RUN_TERMINAL_STATUSES.has(task.status)) {
        pollTimers.current[workflowId] = setTimeout(() => { void pollRunOnce(workflowId, aiTaskId); }, RUN_POLL_INTERVAL_MS);
      }
    } catch (cause) {
      setRuns((prev) => ({
        ...prev,
        [workflowId]: {
          aiTaskId,
          status: 'failed',
          error: cause instanceof Error ? cause.message : '运行状态查询失败',
          updatedAt: null,
          submitting: false
        }
      }));
    }
  }

  /** 发起运行（202 入队后开始轮询）；幂等：已运行中不可重复点击。
   *  T4.4：请求期复用同一 idempotency_key（runKeyRef），成功后清键；
   *  服务端同键重复提交返回既有任务（created=false → HTTP 200）而非新建。 */
  async function handleRun(wf: WorkflowListItem): Promise<void> {
    if (busy) return;
    const current = runs[wf.id];
    if (current?.submitting || (current?.status && !RUN_TERMINAL_STATUSES.has(current.status))) return;
    clearRunPoll(wf.id);
    setBusy(`run:${wf.id}`);
    setError('');
    setRuns((prev) => ({ ...prev, [wf.id]: { aiTaskId: '', status: null, error: null, updatedAt: null, submitting: true } }));
    const idempotencyKey = runKeyRef.current ?? crypto.randomUUID();
    runKeyRef.current = idempotencyKey;
    try {
      const res = await runWorkflow(wf.id, { idempotencyKey });
      runKeyRef.current = null;
      setRuns((prev) => {
        const existing = prev[wf.id];
        return {
          ...prev,
          [wf.id]: {
            aiTaskId: res.aiTaskId,
            status: existing?.status ?? null,
            error: existing?.error ?? null,
            updatedAt: existing?.updatedAt ?? null,
            submitting: false
          }
        };
      });
      pollTimers.current[wf.id] = setTimeout(() => { void pollRunOnce(wf.id, res.aiTaskId); }, RUN_POLL_INTERVAL_MS);
    } catch (cause) {
      runKeyRef.current = null;
      setRuns((prev) => ({
        ...prev,
        [wf.id]: { aiTaskId: '', status: 'failed', error: cause instanceof Error ? cause.message : '运行失败', updatedAt: null, submitting: false }
      }));
      setError(cause instanceof Error ? cause.message : '运行失败');
    } finally {
      setBusy(null);
    }
  }

  // 卸载时清理所有轮询定时器
  useEffect(() => {
    const timers = pollTimers.current;
    return () => {
      for (const workflowId of Object.keys(timers)) clearRunPoll(workflowId);
    };
  }, []);

  return (
    <main className="workflows-page">
      <div className="workflows-page__header">
        <div>
          <h1 className="workflows-page__title">工作流管理</h1>
          <p className="workflows-page__subtitle">编排创作工作流：自动化流程与规则配置</p>
        </div>
        <button type="button" className="workflows-page__create" disabled={busy !== null} onClick={startCreate}>
          + 新建工作流
        </button>
      </div>

      {/* 筛选工具栏 */}
      <div className="workflows-page__toolbar">
        <input
          type="search"
          className="workflows-page__search"
          placeholder="搜索工作流名称 / 描述"
          value={keyword}
          onChange={(event) => { setKeyword(event.target.value); setPage(1); }}
          aria-label="搜索工作流"
        />
        <select
          className="workflows-page__filter"
          value={statusFilter}
          onChange={(event) => { setStatusFilter(event.target.value as WorkflowStatus | ''); setPage(1); }}
          aria-label="按状态过滤"
        >
          <option value="">全部状态</option>
          <option value="active">启用</option>
          <option value="disabled">停用</option>
          <option value="archived">已归档</option>
        </select>
      </div>

      {error && <p className="workflows-page__error" role="alert">{error}</p>}

      {/* 新建/编辑表单 */}
      {form && (
        <section className="workflows-page__form" aria-label={form.id ? '编辑工作流' : '新建工作流'}>
          <h2 className="workflows-page__form-title">{form.id ? '编辑工作流' : '新建工作流'}</h2>
          <div className="workflows-page__form-grid">
            <label className="workflows-page__form-field">
              <span>名称</span>
              <input type="text" value={form.name} maxLength={80} required
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="workflows-page__form-field">
              <span>描述</span>
              <textarea rows={2} value={form.description} maxLength={500}
                onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            <label className="workflows-page__form-field">
              <span>模型（llm_config.model）</span>
              <input type="text" value={form.model} placeholder="gpt-4o-mini" required
                onChange={(e) => setForm({ ...form, model: e.target.value })} />
            </label>
            <label className="workflows-page__form-field">
              <span>平台工作流 ID（可选）</span>
              <input type="text" value={form.workflow_id} placeholder="workflow_id"
                onChange={(e) => setForm({ ...form, workflow_id: e.target.value })} />
            </label>
            <label className="workflows-page__form-field">
              <span>工作空间 ID（可选）</span>
              <input type="text" value={form.workspace_id} placeholder="workspace_id"
                onChange={(e) => setForm({ ...form, workspace_id: e.target.value })} />
            </label>
          </div>
          <div className="workflows-page__form-actions">
            <button type="button" className="workflows-page__primary" disabled={busy !== null} onClick={() => void saveForm()}>
              {busy === 'save:create' || busy === 'save:edit' ? '保存中…' : '保存'}
            </button>
            <button type="button" className="workflows-page__secondary" disabled={busy !== null} onClick={cancelForm}>
              取消
            </button>
          </div>
        </section>
      )}

      {/* 列表 */}
      {loading && <p className="workflows-page__loading" role="status">正在加载工作流</p>}

      {!loading && workflows.length === 0 && (
        <p className="workflows-page__empty">暂无工作流，点击「新建工作流」创建第一个。</p>
      )}

      {!loading && workflows.length > 0 && (
        <div className="workflows-page__list">
          {workflows.map((wf) => {
            const run = runs[wf.id];
            return (
            <article key={wf.id} className="workflow-card">
              <div className="workflow-card__head">
                <div className="workflow-card__title-row">
                  <span className="workflow-card__name">{wf.name}</span>
                  <span className={`workflow-card__badge workflow-card__badge--${wf.status}`} data-status={wf.status}>
                    {STATUS_LABEL[wf.status]}
                  </span>
                </div>
                <div className="workflow-card__actions">
                  {wf.status === 'archived' ? (
                    <>
                      <button type="button" className="workflow-card__action" disabled={busy !== null}
                        onClick={() => void handleRestore(wf)}>恢复</button>
                      <button type="button" className="workflow-card__action workflow-card__action--danger" disabled={busy !== null}
                        onClick={() => void handleDelete(wf)}>删除</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="workflow-card__action" disabled={busy !== null}
                        onClick={() => void toggleStatus(wf)}>{wf.status === 'active' ? '停用' : '启用'}</button>
                      <button type="button" className="workflow-card__action" disabled={busy !== null}
                        onClick={() => startEdit(wf)}>编辑</button>
                      <button type="button" className="workflow-card__action" disabled={busy !== null}
                        onClick={() => void handleArchive(wf)}>归档</button>
                      <button type="button" className="workflow-card__action workflow-card__action--danger" disabled={busy !== null}
                        onClick={() => void handleDelete(wf)}>删除</button>
                      {/* 运行（F-10 / T3.3）：门控 AI_WORKFLOW_RUN；未配置远端 workflow_id 或已停用禁用 */}
                      {workflowRunEnabled && (
                        <button type="button" className="workflow-card__action workflow-card__action--run"
                          disabled={busy !== null || wf.status === 'disabled' || !wf.platform_config?.workflow_id}
                          title={wf.status === 'disabled' ? '停用状态不可运行' : (!wf.platform_config?.workflow_id ? '未配置远端 workflow_id' : undefined)}
                          onClick={() => void handleRun(wf)}>运行</button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {wf.description && <p className="workflow-card__desc">{wf.description}</p>}

              {/* 运行状态（F-10 / T3.3：轮询到终态停止，失败显示错误摘要） */}
              {workflowRunEnabled && run && (
                <div className={`workflow-card__run workflow-card__run--${run.status ?? 'submitting'}`} data-status={run.status ?? 'submitting'}>
                  <span className="workflow-card__run-label">
                    {run.submitting
                      ? '已提交，等待入队…'
                      : run.status ? `运行状态：${RUN_STATUS_LABEL[run.status]}` : '—'}
                  </span>
                  {run.error && <span className="workflow-card__run-error">{run.error}</span>}
                  {run.aiTaskId && (
                    <span className="workflow-card__run-task">任务 {run.aiTaskId.slice(0, 8)}…</span>
                  )}
                  {run.updatedAt && <span className="workflow-card__run-time">更新 {formatDate(run.updatedAt)}</span>}
                </div>
              )}

              <div className="workflow-card__meta">
                <span className="workflow-card__meta-item">{PLATFORM_LABEL[wf.platform]}</span>
                <span className="workflow-card__meta-item">模型：{wf.llm_config?.model ?? '—'}</span>
                <span className="workflow-card__meta-item">v{wf.version_no}</span>
                <span className="workflow-card__meta-item">更新 {formatDate(wf.updated_at)}</span>
              </div>

              {/* 模型配置中心 P2：工作流实例级绑定（门控 MODEL_CONFIG_CENTER） */}
              {modelConfigEnabled ? (
                <ModelBindingSelect
                  key={wf.id}
                  scope="function"
                  function_key="workflow"
                  target_id={wf.id}
                  label="模型绑定"
                  description="为该工作流单独指定模型；选「继承」则按作品级 → 全局级解析"
                  effectiveQuery={{ workflow_id: wf.id }}
                />
              ) : null}

              {/* 版本历史（可折叠） */}
              <button type="button" className="workflow-card__versions-toggle"
                onClick={() => void toggleVersions(wf)}>
                {versionsOpen === wf.id ? '收起版本历史' : '查看版本历史'}
              </button>
              {versionsOpen === wf.id && (
                <div className="workflow-card__versions">
                  {versionsLoading && <p className="workflow-card__versions-empty">正在加载版本…</p>}
                  {!versionsLoading && versions.length === 0 && (
                    <p className="workflow-card__versions-empty">暂无版本记录</p>
                  )}
                  {!versionsLoading && versions.map((v) => (
                    <div key={v.version_no} className="workflow-card__version">
                      <span className="workflow-card__version-no" data-version-no={v.version_no}>v{v.version_no}</span>
                      <span className="workflow-card__version-type">{v.change_type}</span>
                      <span className="workflow-card__version-note">{v.note || '—'}</span>
                      <span className="workflow-card__version-time">{formatDate(v.created_at)}</span>
                      {v.version_no !== wf.version_no && (
                        <button type="button" className="workflow-card__action workflow-card__action--rollback"
                          disabled={busy !== null}
                          onClick={() => void handleRollback(wf, v.version_no)}>回滚到此版本</button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </article>
            );
          })}
        </div>
      )}

      {/* 分页 */}
      {!loading && totalPages > 1 && (
        <div className="workflows-page__pagination">
          <button type="button" disabled={page <= 1 || busy !== null}
            onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
          <span>第 {page} / {totalPages} 页（共 {total} 条）</span>
          <button type="button" disabled={page >= totalPages || busy !== null}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>下一页</button>
        </div>
      )}
    </main>
  );
}
