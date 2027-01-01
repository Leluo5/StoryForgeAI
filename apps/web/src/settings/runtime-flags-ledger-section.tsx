import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type JSX } from 'react';
import {
  RUNTIME_FLAG_REASON_MAX,
  RUNTIME_FLAG_REASON_MIN,
  runtimeFlagRevokeRequestSchema,
  type RuntimeFlagLedgerRow,
  type RuntimeFlagLedgerStatus,
  type RuntimeFlagScopeType
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  fetchRuntimeFlags,
  fetchRuntimeFlagsLedger,
  reloadRuntimeFlags,
  revokeRuntimeFlag
} from '../editor/runtime-flags-client';

// ───────────────────────────── 运行态开关台账（07 协作与治理 T3.1，D-3=B） ─────────────────────────────
// owner-only 最小运维面板：只读列表（开关 / 作用域 / 到期 / 状态 / 操作人 / 原因 / 吊销时间）、
// 单行「吊销」（必须填 reason，写入审计）、顶部「重载快照」。写覆盖与 force-env 不在此提供，仍走接口。
// 非 owner：外层组件在任何 hook 之前返回 null——不渲染、零请求（会话 runtime_flags_owner 由服务端
// 折入 RUNTIME_FLAGS_ENABLED，关闭态恒 false）。

export interface RuntimeFlagsLedgerSectionProps {
  /** 会话 runtime_flags_owner；仅 true 时渲染 */
  owner: boolean;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; rows: RuntimeFlagLedgerRow[] }
  | { status: 'error'; message: string };

const STATUS_LABEL: Record<RuntimeFlagLedgerStatus, string> = {
  active: '生效中',
  revoked: '已吊销',
  expired: '已到期'
};

// Record<RuntimeFlagScopeType, …>：契约新增作用域时此处编译失败，而不是静默漏翻
const SCOPE_LABEL: Record<RuntimeFlagScopeType, string> = {
  global: '全局',
  author: '作者',
  work: '作品'
};

const COLUMNS = ['开关', '作用域', '到期', '状态', '操作人', '原因', '吊销时间', '操作'] as const;

/** 错误只回显契约错误码 / 子码与服务端消息，不手写状态文案 */
function describeError(cause: unknown): string {
  if (cause instanceof ApiError) {
    const subcode = (cause.details as { code?: string } | undefined)?.code;
    return [subcode ?? cause.code, cause.message].filter(Boolean).join(' · ');
  }
  return cause instanceof Error ? cause.message : String(cause);
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间 `YYYY-MM-DD HH:mm`（台账给维护者看，按浏览器时区） */
function formatTime(value: string | null): string {
  if (value === null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function scopeText(row: RuntimeFlagLedgerRow): string {
  const parts = [SCOPE_LABEL[row.scope_type]];
  if (row.scope_id !== null) parts.push(row.scope_id);
  if (row.percent !== null) parts.push(`${row.percent}%`);
  return parts.join(' · ');
}

export function RuntimeFlagsLedgerSection({ owner }: RuntimeFlagsLedgerSectionProps): JSX.Element | null {
  if (!owner) return null;
  return <RuntimeFlagsLedgerPanel />;
}

function RuntimeFlagsLedgerPanel(): JSX.Element {
  const titleId = useId();
  const [ledger, setLedger] = useState<LoadState>({ status: 'loading' });
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeNotice, setRevokeNotice] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [reloadResult, setReloadResult] = useState<{ ok: boolean; text: string } | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const revokeButtonRef = useRef<HTMLButtonElement | null>(null);
  const reloadButtonRef = useRef<HTMLButtonElement>(null);
  const revokeOpenedRef = useRef(false);

  const loadLedger = useCallback(async (): Promise<void> => {
    setLedger({ status: 'loading' });
    try {
      const data = await fetchRuntimeFlagsLedger();
      setLedger({ status: 'ready', rows: data.rows });
    } catch (cause) {
      setLedger({ status: 'error', message: describeError(cause) });
    }
  }, []);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  // 吊销表单展开时把焦点移到原因输入框（ref + effect，不用 autoFocus）；
  // 关闭时还给触发按钮——若该行已不再有按钮（吊销成功），落到始终存在的「重载快照」。首屏不抢焦点。
  useEffect(() => {
    if (revokeTarget !== null) {
      revokeOpenedRef.current = true;
      reasonRef.current?.focus();
      return;
    }
    if (!revokeOpenedRef.current) return;
    revokeOpenedRef.current = false;
    const trigger = revokeButtonRef.current;
    if (trigger && trigger.isConnected) trigger.focus();
    else reloadButtonRef.current?.focus();
  }, [revokeTarget]);

  function openRevoke(row: RuntimeFlagLedgerRow, button: HTMLButtonElement): void {
    revokeButtonRef.current = button;
    setReason('');
    setRevokeError(null);
    setRevokeNotice(null);
    setRevokeTarget(row.id);
  }

  function closeRevoke(): void {
    setRevokeTarget(null);
  }

  async function submitRevoke(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (revokeTarget === null) return;
    const parsed = runtimeFlagRevokeRequestSchema.safeParse({ reason });
    if (!parsed.success) {
      setRevokeError(`请填写吊销原因（${RUNTIME_FLAG_REASON_MIN}–${RUNTIME_FLAG_REASON_MAX} 字）`);
      return;
    }
    setRevoking(true);
    setRevokeError(null);
    try {
      const row = await revokeRuntimeFlag(revokeTarget, parsed.data.reason);
      setLedger((prev) =>
        prev.status === 'ready'
          ? { status: 'ready', rows: prev.rows.map((item) => (item.id === row.id ? row : item)) }
          : prev
      );
      setRevokeTarget(null);
      setRevokeNotice(`已吊销 ${row.flag_key}，已写入审计。`);
      // 生效快照随吊销变化：重拉 effective，让设置页其余区块按新值渲染
      void fetchRuntimeFlags();
    } catch (cause) {
      setRevokeError(describeError(cause));
    } finally {
      setRevoking(false);
    }
  }

  async function onReload(): Promise<void> {
    setReloading(true);
    setReloadResult(null);
    try {
      const result = await reloadRuntimeFlags();
      if (result.reloaded) {
        setReloadResult({ ok: true, text: `快照已重载：版本 ${result.version}，${result.rows} 行覆盖，${result.invalid_rows} 行非法。` });
        // 快照重建后行状态可能变化（到期），台账与生效快照一起刷新
        void fetchRuntimeFlags();
        await loadLedger();
      } else {
        setReloadResult({ ok: false, text: `重载失败：${result.error ?? '服务端未给出原因'}；已保留上一份快照。` });
      }
    } catch (cause) {
      setReloadResult({ ok: false, text: `重载失败：${describeError(cause)}` });
    } finally {
      setReloading(false);
    }
  }

  const rows = ledger.status === 'ready' ? ledger.rows : [];

  return (
    <section className="settings-ledger" aria-labelledby={titleId}>
      <div className="settings-ledger__head">
        <h2 id={titleId}>运行态开关台账</h2>
        <button
          type="button"
          className="settings-button"
          ref={reloadButtonRef}
          onClick={() => { void onReload(); }}
          disabled={reloading}
        >
          {reloading ? '重载中…' : '重载快照'}
        </button>
      </div>
      <p className="settings-section__hint">
        仅 owner 可见。写覆盖与 force-env 不在此提供，仍走接口；重载只作用于收到请求的实例，多实例需逐个执行。
      </p>
      {revokeNotice !== null && (
        <p className="settings-feedback" role="status">{revokeNotice}</p>
      )}
      {reloadResult !== null && (
        <p
          className={reloadResult.ok ? 'settings-feedback' : 'settings-feedback settings-feedback--error'}
          role={reloadResult.ok ? 'status' : 'alert'}
        >
          {reloadResult.text}
        </p>
      )}
      {ledger.status === 'loading' && (
        <p className="settings-ledger__status" role="status">正在读取台账</p>
      )}
      {ledger.status === 'error' && (
        <div className="settings-feedback settings-feedback--error" role="alert">
          <p>台账读取失败：{ledger.message}</p>
          <button type="button" className="settings-button" onClick={() => { void loadLedger(); }}>重试</button>
        </div>
      )}
      {ledger.status === 'ready' && rows.length === 0 && (
        <p className="settings-ledger__status">台账为空：当前没有运行态覆盖，全部开关按环境默认值运行。</p>
      )}
      {ledger.status === 'ready' && rows.length > 0 && (
        <div className="settings-ledger__table-wrap">
          <table className="settings-ledger__table">
            <thead>
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column} scope="col">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.flatMap((row) => {
                const formId = `${titleId}-revoke-${row.id}`;
                const dataRow = (
                  <tr key={row.id} data-flag-key={row.flag_key} data-status={row.status}>
                    <td><code>{row.flag_key}</code></td>
                    <td>{scopeText(row)}</td>
                    <td>{formatTime(row.expires_at)}</td>
                    <td><span className="settings-badge">{STATUS_LABEL[row.status]}</span></td>
                    <td><code>{row.created_by}</code></td>
                    <td>{row.reason}</td>
                    <td>{formatTime(row.revoked_at)}</td>
                    <td>
                      {row.status === 'active' && (
                        <button
                          type="button"
                          className="settings-button settings-ledger__revoke-trigger"
                          onClick={(event) => { openRevoke(row, event.currentTarget); }}
                          aria-expanded={revokeTarget === row.id}
                          aria-controls={revokeTarget === row.id ? formId : undefined}
                          disabled={revoking}
                        >
                          吊销
                        </button>
                      )}
                    </td>
                  </tr>
                );
                if (revokeTarget !== row.id) return [dataRow];
                const formRow = (
                  <tr key={`${row.id}:revoke`} className="settings-ledger__revoke-row">
                    <td colSpan={COLUMNS.length}>
                      <form
                        id={formId}
                        className="settings-ledger__revoke"
                        onSubmit={(event) => { void submitRevoke(event); }}
                        aria-labelledby={`${formId}-title`}
                      >
                        <p id={`${formId}-title`} className="settings-ledger__revoke-title">
                          吊销 <code>{row.flag_key}</code>：吊销后立即回到环境默认值，不可撤销；原因写入审计。
                        </p>
                        <label htmlFor={`${formId}-reason`}>吊销原因（{RUNTIME_FLAG_REASON_MIN}–{RUNTIME_FLAG_REASON_MAX} 字）</label>
                        <textarea
                          id={`${formId}-reason`}
                          ref={reasonRef}
                          className="settings-ledger__reason"
                          rows={3}
                          value={reason}
                          onChange={(event) => { setReason(event.target.value); }}
                          disabled={revoking}
                        />
                        {revokeError !== null && (
                          <p className="settings-feedback settings-feedback--error" role="alert">{revokeError}</p>
                        )}
                        <div className="settings-ledger__revoke-actions">
                          <button type="submit" className="settings-button settings-button--primary" disabled={revoking}>
                            {revoking ? '吊销中…' : '确认吊销'}
                          </button>
                          <button type="button" className="settings-button" onClick={closeRevoke} disabled={revoking}>取消</button>
                        </div>
                      </form>
                    </td>
                  </tr>
                );
                return [dataRow, formRow];
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
