import { useCallback, useEffect, useState, type JSX } from 'react';
import type { PlotCausalCheckupResponse, PlotCausalIssue } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import { plotClient, type PlotClient } from './plot-client';

// M3c-6 T12 作品级「因果」体检面板（因果链体检设计 §7.4）：
// 按 C-01–C-05 列出问题，按分支分组，点击「定位」跳转节点。
// 放右侧面板；plot.causal 关闭时不渲染，PLOT_CAUSAL 关闭（404）时优雅降级。

export type CausalClient = Pick<PlotClient, 'causalCheckup'>;

interface Props {
  workId: string;
  client?: CausalClient;
  /** 当前分支作用域：main 视为不传 branch_id（覆盖全部分支） */
  branchId?: string | undefined;
  /** 分支 id → 名称（分组标题展示；缺省回退 id） */
  branches?: ReadonlyArray<{ id: string; name: string }>;
  /** 点击问题定位节点 */
  onFocusNode?: ((nodeId: string) => void) | undefined;
}

const SEVERITY_LABEL: Record<PlotCausalIssue['severity'], string> = {
  error: '错误',
  warning: '警告',
  info: '提示'
};

const CODE_LABEL: Record<string, string> = {
  'C-01': '因果环',
  'C-02': '因果倒置',
  'C-03': '有果无因',
  'C-04': '因未落笔',
  'C-05': '阻断冲突'
};

export function PlotCausalPanel({
  workId,
  client = plotClient,
  branchId,
  branches = [],
  onFocusNode
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.causal'));
  const [result, setResult] = useState<PlotCausalCheckupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await client.causalCheckup(workId, branchId);
      setResult(response);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PLOT_CAUSAL_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : '因果体检失败');
    } finally {
      setLoading(false);
    }
  }, [branchId, client, workId]);

  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [enabled, load]);

  if (!enabled) return null;

  const branchName = (id: string | null): string => {
    if (id === null) return '主线';
    return branches.find((branch) => branch.id === id)?.name ?? id;
  };

  return (
    <section className="plot-causal-panel" aria-label="因果体检">
      <header className="plot-causal-header">
        <h2>因果体检</h2>
        <button type="button" disabled={loading} onClick={() => void load()}>刷新</button>
      </header>
      <p className="plot-hint">
        只检查已标注因果的连线；未标注的连线不参与。问题不落库，可忽略。
      </p>
      {loading ? <p className="plot-hint" role="status">正在体检…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {result ? (
        <>
          <p className="plot-causal-summary" role="status">
            共 {result.summary.total} 个问题（错误 {result.summary.errors} / 警告 {result.summary.warnings} / 提示 {result.summary.infos}）
          </p>
          {result.groups.length === 0 ? (
            <p className="plot-hint">没有发现因果结构问题。</p>
          ) : null}
          {result.groups.map((group) => (
            <section key={group.branch_id ?? 'main'} className="plot-causal-group" aria-label={`因果问题 ${branchName(group.branch_id)}`}>
              <h3>{branchName(group.branch_id)}（{group.summary.total}）</h3>
              <ul className="plot-causal-issues">
                {group.issues.map((issue, index) => (
                  <li key={`${issue.code}-${issue.link_id ?? issue.node_id ?? index}-${index}`} className={`plot-causal-issue is-${issue.severity}`}>
                    <span className="plot-causal-code">{issue.code}</span>
                    <span className="plot-causal-label">{CODE_LABEL[issue.code] ?? issue.code}</span>
                    <span className="plot-causal-message">{issue.message}</span>
                    {issue.inferred ? <span className="plot-causal-inferred">按正文推断</span> : null}
                    <span className="plot-causal-severity">{SEVERITY_LABEL[issue.severity]}</span>
                    {issue.node_id && onFocusNode ? (
                      <button type="button" onClick={() => onFocusNode(issue.node_id!)}>定位</button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      ) : null}
    </section>
  );
}
