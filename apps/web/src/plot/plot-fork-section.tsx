import { useCallback, useEffect, useState, type JSX } from 'react';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import { plotClient, type PlotClient, type PlotDeriveFork } from './plot-client';
import { plotErrorMessage, usePlotStore } from './plot-state';

// W17 分叉推衍（剧情强化设计 §2.4，D-2=B 最小入口）：
// 复用推衍面板的暂停点，列出会话内分叉并支持「采纳到主树 / 采纳到分支 / 丢弃」。
// 并排比较视图按 D-2 留作后续增量；plot.deriveFork 关闭时不渲染入口、零请求。

export type ForkClient = Pick<PlotClient, 'createForks' | 'compareForks' | 'adoptFork' | 'discardFork'>;

interface Props {
  workId: string;
  sessionId: string;
  /** 会话最新步骤 id：只有最新一步可以作为分叉父步骤（服务端口径） */
  latestStepId: string | null;
  /** 会话是否停在暂停点：生成中 / 未开始 / 已结束不可分叉 */
  paused: boolean;
  client?: ForkClient;
  /** 生成中的分叉轮询间隔（测试可注入） */
  pollIntervalMs?: number;
}

/** 分叉生成是异步任务：轮询上限与推衍步骤轮询同量级，避免无限请求 */
const MAX_POLLS = 40;

const FORK_STATUS_LABEL: Record<PlotDeriveFork['status'], string> = {
  draft: '未生成',
  running: '生成中',
  ready: '待采纳',
  adopted: '已采纳',
  discarded: '已丢弃'
};

function isForkDisabled(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === 'PLOT_DERIVE_FORK_DISABLED';
}

export function PlotForkSection({
  workId,
  sessionId,
  latestStepId,
  paused,
  client = plotClient,
  pollIntervalMs = 1500
}: Props): JSX.Element | null {
  const store = usePlotStore();
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.deriveFork'));
  const [forks, setForks] = useState<PlotDeriveFork[]>([]);
  const [target, setTarget] = useState<'tree' | 'branch'>('tree');
  const [branchId, setBranchId] = useState(() => store.branches[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [polls, setPolls] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await client.compareForks(workId, sessionId);
      setForks(response.forks);
    } catch (cause) {
      // 后端开关未开（或已回滚）时与既有面板一致：整块入口隐藏，不再请求
      if (isForkDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
    }
  }, [client, workId, sessionId]);

  useEffect(() => {
    if (!enabled) return;
    setForks([]);
    setStatus('');
    setError('');
    setPolls(0);
    void load();
  }, [enabled, load]);

  const generating = forks.some((fork) => fork.status === 'running' || fork.status === 'draft');
  useEffect(() => {
    if (!enabled || !generating || polls >= MAX_POLLS) return;
    const timer = setTimeout(() => {
      setPolls((value) => value + 1);
      void load();
    }, pollIntervalMs);
    return () => clearTimeout(timer);
  }, [enabled, generating, polls, pollIntervalMs, load]);

  if (!enabled) return null;

  async function createForks(): Promise<void> {
    if (!latestStepId) return;
    setBusy(true);
    setError('');
    try {
      const created = await client.createForks(workId, sessionId, { parent_step_id: latestStepId, count: 2 });
      setForks(created.forks);
      setPolls(0);
      setStatus(`已创建 ${created.forks.length} 条分叉，生成完成后可采纳`);
    } catch (cause) {
      if (isForkDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function adopt(forkId: string): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const result = await client.adoptFork(workId, forkId, {
        target,
        ...(target === 'branch' ? { branch_id: selectedBranchId } : {}),
        expected_version: store.data.version
      });
      // 与候选回写同一条刷新链路：整树重载 → 选中新节点，画布与列表随之更新
      await store.reload();
      const created = result.node_ids[0];
      if (created) store.selectNode(created);
      setStatus(target === 'branch' ? '分叉已采纳到分支，剧情树已更新' : '分叉已采纳到主树，剧情树已更新');
      await load();
    } catch (cause) {
      if (isForkDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function discard(forkId: string): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const response = await client.discardFork(workId, forkId);
      setForks((prev) => prev.map((item) => (item.id === response.fork.id ? response.fork : item)));
      setStatus('分叉已丢弃，剧情树保持不变');
    } catch (cause) {
      if (isForkDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const canCreate = paused && Boolean(latestStepId);
  // 分支列表随整树异步到达：未手选时回落到第一条分支
  const selectedBranchId = branchId || store.branches[0]?.id || '';
  const branchMissing = target === 'branch' && (selectedBranchId === '' || store.branches.length === 0);

  return (
    <section className="plot-subsection" aria-label="分叉推衍">
      <h4>分叉推衍</h4>
      <p className="plot-hint">
        在暂停点的最新一步分叉出 2 条走向，生成完成后选一条采纳到主树或分支；未采纳的分叉可丢弃。
      </p>

      <fieldset>
        <legend>采纳位置</legend>
        <label className="plot-check">
          <input type="radio" name="plot-fork-target" checked={target === 'tree'}
            onChange={() => setTarget('tree')} />
          主树（会话起点之下）
        </label>
        <label className="plot-check">
          <input type="radio" name="plot-fork-target" checked={target === 'branch'}
            onChange={() => setTarget('branch')} />
          剧情分支
        </label>
        {target === 'branch' ? (
          store.branches.length === 0 ? (
            <span className="plot-hint">还没有剧情分支，请先在剧情工作区新建分支</span>
          ) : (
            <label>
              目标分支
              <select aria-label="目标分支" value={selectedBranchId} onChange={(event) => setBranchId(event.target.value)}>
                {store.branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            </label>
          )
        ) : null}
      </fieldset>

      <div className="plot-form-actions">
        <button type="button" onClick={() => void createForks()} disabled={busy || !canCreate}>
          创建分叉
        </button>
        <button type="button" onClick={() => void load()} disabled={busy}>刷新分叉</button>
      </div>
      {!canCreate ? <p className="plot-hint">只有暂停中的会话、且至少完成 1 步后可以创建分叉。</p> : null}

      {forks.length === 0 ? <p className="plot-hint">本会话还没有分叉。</p> : null}
      <ul className="plot-candidate-list">
        {forks.map((fork) => (
          <li key={fork.id}>
            <span>{fork.fork_label}</span>
            <span className="plot-link-type">{FORK_STATUS_LABEL[fork.status]}</span>
            {fork.result_content ? <p className="plot-hint">{fork.result_content}</p> : null}
            {fork.last_error ? <p className="plot-error">生成失败，可丢弃后重试</p> : null}
            {fork.status === 'adopted' ? (
              <span className="plot-hint">
                已采纳到{fork.adopted_branch_id ? '剧情分支' : '主树'}
              </span>
            ) : null}
            {fork.status === 'ready' ? (
              <span className="plot-form-actions">
                <button type="button" aria-label={`采纳 ${fork.fork_label}`} disabled={busy || branchMissing}
                  onClick={() => void adopt(fork.id)}>采纳</button>
                <button type="button" aria-label={`丢弃 ${fork.fork_label}`} disabled={busy}
                  onClick={() => void discard(fork.id)}>丢弃</button>
              </span>
            ) : null}
            {fork.status === 'draft' ? (
              <span className="plot-form-actions">
                <button type="button" aria-label={`丢弃 ${fork.fork_label}`} disabled={busy}
                  onClick={() => void discard(fork.id)}>丢弃</button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>

      {status ? <p className="plot-notice" role="status">{status}</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
    </section>
  );
}
