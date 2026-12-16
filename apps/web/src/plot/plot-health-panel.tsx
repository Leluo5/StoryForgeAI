import { useCallback, useEffect, useState, type JSX } from 'react';
import type { PlotWorkHealthResponse } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import { plotClient, type PlotClient } from './plot-client';
import { HEALTH_ISSUE_LABEL, HEALTH_SEVERITY_LABEL } from './plot-state';

// W17 T07 作品级「体检」面板（剧情强化设计 §4.1）：
// 列出孤立节点 / 线性断链 / 时间倒挂 / 分支未闭合；问题可跳转、可忽略、可关闭。
// 只读展示；plot.health 关闭时不渲染，PLOT_NODE_HEALTH 关闭（404）时优雅降级。

export type HealthClient = Pick<PlotClient, 'workHealth'>;

interface Props {
  workId: string;
  client?: HealthClient;
  /** 点击「定位」：切到剧情画布并选中该节点 */
  onFocusNode?: ((nodeId: string) => void) | undefined;
  /** 关闭面板（缺省在面板内折叠，可重新打开） */
  onClose?: (() => void) | undefined;
}

const ignoredStorageKey = (workId: string): string => `plot.health.ignored:${workId}`;

/** 本机忽略清单：按作品保存，刷新后仍生效 */
function readIgnored(workId: string): Set<string> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(ignoredStorageKey(workId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeIgnored(workId: string, ids: Set<string>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ignoredStorageKey(workId), JSON.stringify([...ids]));
    }
  } catch {
    // 本地存储不可用时不阻断体检展示
  }
}

export function PlotHealthPanel({ workId, client = plotClient, onFocusNode, onClose }: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.health'));
  const [result, setResult] = useState<PlotWorkHealthResponse | null>(null);
  const [ignored, setIgnored] = useState<Set<string>>(() => readIgnored(workId));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError('');
    try {
      setResult(await client.workHealth(workId, refresh));
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PLOT_NODE_HEALTH_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : '体检失败');
    } finally {
      setLoading(false);
    }
  }, [client, workId]);

  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [enabled, load]);

  // 作品切换时重新读取该作品的忽略清单
  useEffect(() => {
    setIgnored(readIgnored(workId));
    setClosed(false);
  }, [workId]);

  if (!enabled) return null;

  if (closed) {
    return (
      <section className="plot-health-panel" aria-label="剧情体检">
        <p className="plot-hint">体检已关闭，不会影响保存与编辑。</p>
        <div className="plot-form-actions">
          <button type="button" onClick={() => { setClosed(false); void load(true); }}>重新打开体检</button>
        </div>
      </section>
    );
  }

  const visible = (result?.issues ?? []).filter((issue) => !ignored.has(issue.id));
  const hiddenCount = (result?.issues.length ?? 0) - visible.length;

  function ignore(issueId: string): void {
    const next = new Set(ignored);
    next.add(issueId);
    setIgnored(next);
    writeIgnored(workId, next);
  }

  function restoreAll(): void {
    const next = new Set<string>();
    setIgnored(next);
    writeIgnored(workId, next);
  }

  function close(): void {
    if (onClose) onClose();
    else setClosed(true);
  }

  return (
    <section className="plot-health-panel" aria-label="剧情体检">
      <header className="plot-health-header">
        <h2>剧情体检</h2>
        <div className="plot-form-actions">
          <button type="button" disabled={loading} onClick={() => void load(true)}>刷新</button>
          <button type="button" onClick={close}>关闭</button>
        </div>
      </header>
      <p className="plot-hint">
        只读检查孤立节点、线性断链、时间倒挂与分支未闭合；不写数据、不阻断保存。问题可忽略。
      </p>
      {loading ? <p className="plot-hint" role="status">正在体检…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {result ? (
        <>
          <p className="plot-health-summary" role="status">
            共 {result.summary.total} 个问题（错误 {result.summary.errors} / 警告 {result.summary.warnings} / 提示 {result.summary.infos}）
            {result.cached ? '；结果来自 5 分钟缓存' : ''}
          </p>
          {visible.length === 0 ? (
            <p className="plot-hint">没有发现需要处理的结构问题。</p>
          ) : (
            <ul className="plot-health-issues">
              {visible.map((issue) => (
                <li key={issue.id} className={`plot-health-issue is-${issue.severity}`} data-issue-type={issue.type}>
                  <span className="plot-health-label">{HEALTH_ISSUE_LABEL[issue.type]}</span>
                  <span className="plot-health-severity">{HEALTH_SEVERITY_LABEL[issue.severity]}</span>
                  <span className="plot-health-hint">{issue.hint}</span>
                  {issue.node_id && onFocusNode ? (
                    <button type="button" onClick={() => onFocusNode(issue.node_id!)}>定位</button>
                  ) : null}
                  <button type="button" aria-label={`忽略 ${HEALTH_ISSUE_LABEL[issue.type]}`} onClick={() => ignore(issue.id)}>
                    忽略
                  </button>
                </li>
              ))}
            </ul>
          )}
          {hiddenCount > 0 ? (
            <p className="plot-health-ignored" role="status">
              已忽略 {hiddenCount} 条
              <button type="button" onClick={restoreAll}>恢复全部</button>
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
