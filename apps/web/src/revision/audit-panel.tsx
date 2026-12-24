import { useCallback, useEffect, useState, type JSX } from 'react';
import type { AuditLog, ListAuditLogsQuery } from '@storyforge/contracts';
import { listAuditLogs } from './revision-client';
import './audit-panel.css';

interface Props { workId: string }

const PAGE_SIZE = 20;

// 已知动作的中文说明；未登记的 action 直接显示原始事件名（不隐藏、不漏展示）
const ACTION_LABEL: Record<string, string> = {
  revision_create: '创建修订集',
  revision_accept: '接受修订',
  revision_reject: '拒绝修订',
  version_rollback: '回滚预检',
  version_rollback_confirm: '回滚落正文',
  comment_create: '创建评论',
  comment_resolve: '解决评论',
  comment_reopen: '重开评论',
  comment_reanchor: '评论重挂',
  todo_create: '创建待办',
  todo_status: '待办状态变更'
};

interface Filters {
  action: string;
  targetType: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = { action: '', targetType: '', from: '', to: '' };

function timeOf(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

/** datetime-local 的值（无时区）转成契约要求的 ISO 时间；空值返回 undefined */
function toIso(local: string): string | undefined {
  if (!local) return undefined;
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function queryOf(filters: Filters, page: number): ListAuditLogsQuery {
  const from = toIso(filters.from);
  const to = toIso(filters.to);
  return {
    ...(filters.action.trim() ? { action: filters.action.trim() } : {}),
    ...(filters.targetType.trim() ? { target_type: filters.targetType.trim() } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    page,
    page_size: PAGE_SIZE
  };
}

function renderDetail(log: AuditLog): string {
  const entries = Object.entries(log.detail).filter(([key]) => key !== 'work_id');
  if (entries.length === 0) return '—';
  return entries
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' · ');
}

/**
 * 作品内只读审计面板（批次 2 T2.4 / D-4=B）。
 * 仅调用 `GET /works/:workId/audit-logs`，不提供任何写入口：审计由服务层写路径产生。
 */
export function AuditPanel({ workId }: Props): JSX.Element {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // 表单草稿与已生效筛选分离：点「筛选」才请求，翻页沿用已生效条件
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async (): Promise<void> => {
    try {
      setLoading(true);
      const result = await listAuditLogs(workId, queryOf(applied, page));
      setLogs(result.audit_logs);
      setTotal(result.total);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '审计加载失败');
    } finally {
      setLoading(false);
    }
  }, [workId, applied, page, nonce]);

  useEffect(() => { void load(); }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function applyFilters(): void {
    setPage(1);
    setApplied(draft);
    // 条件与页码都没变时（例如重复点筛选）也要重试一次
    setNonce((value) => value + 1);
  }

  function resetFilters(): void {
    setDraft(EMPTY_FILTERS);
    setPage(1);
    setApplied(EMPTY_FILTERS);
    setNonce((value) => value + 1);
  }

  return <section aria-label="审计面板" className="audit-panel">
    <h2>审计</h2>
    <p className="audit-hint">只读留痕：谁在什么时候改了什么。审计由写路径自动产生，这里没有写入口。</p>
    <div className="audit-filters">
      <label htmlFor="audit-action">动作</label>
      <input id="audit-action" value={draft.action} maxLength={80} placeholder="如 todo_create"
        onChange={(event) => setDraft({ ...draft, action: event.target.value })} />
      <label htmlFor="audit-target">对象类型</label>
      <input id="audit-target" value={draft.targetType} maxLength={40} placeholder="如 revision_set"
        onChange={(event) => setDraft({ ...draft, targetType: event.target.value })} />
      <label htmlFor="audit-from">开始时间</label>
      <input id="audit-from" type="datetime-local" value={draft.from}
        onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
      <label htmlFor="audit-to">结束时间</label>
      <input id="audit-to" type="datetime-local" value={draft.to}
        onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
      <div className="audit-filter-actions">
        <button type="button" onClick={applyFilters}>筛选</button>
        <button type="button" onClick={resetFilters}>重置</button>
      </div>
    </div>
    {error && <p role="alert" className="audit-error">
      {error}
      <button type="button" onClick={() => setNonce((value) => value + 1)}>重试</button>
    </p>}
    {loading
      ? <p role="status" className="audit-empty">正在加载审计</p>
      : <ol className="audit-list">
          {logs.length === 0 && <p className="audit-empty">暂无审计记录</p>}
          {logs.map((log) => (
            <li key={log.id} className="audit-item">
              <header className="audit-head">
                <span className="audit-action" data-action={log.action}>{ACTION_LABEL[log.action] ?? log.action}</span>
                <time>{timeOf(log.created_at)}</time>
              </header>
              <p className="audit-actor">
                操作人：{log.actor_id ? `本人（${log.actor_id.slice(0, 8)}）` : '系统'}
              </p>
              <p className="audit-target">
                对象：{log.target_type}{log.target_id ? `#${log.target_id.slice(0, 8)}` : ''}
              </p>
              <p className="audit-detail">{renderDetail(log)}</p>
            </li>
          ))}
        </ol>}
    <footer className="audit-pager">
      <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>上一页</button>
      <span>第 {page} / {totalPages} 页 · 共 {total} 条</span>
      <button type="button" disabled={page >= totalPages || loading} onClick={() => setPage((value) => value + 1)}>下一页</button>
    </footer>
  </section>;
}
