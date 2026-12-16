import { useState, type JSX } from 'react';
import type { PlotNode } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { nodeDraftClient, type NodeDraftClient } from './plot-draft-client';
import { plotErrorMessage } from './plot-state';

// W17 T08 节点「起草本章」（剧情强化设计 §5.1/§5.2）：
// 上下文由后端汇总（节点概要 + 前置节点 + 归属角色），前端只负责触发 chapter 任务；
// 结果进入 M-Ed-2 修订集，接受前不写正文；plot.nodeDraft 关闭时不渲染。

interface Props {
  workId: string;
  node: PlotNode;
  /** 起草客户端，测试可注入；默认走后端 node draft 端点 */
  client?: NodeDraftClient;
}

export function PlotNodeDraft({ workId, node, client = nodeDraftClient }: Props): JSX.Element | null {
  const [enabled] = useState<boolean>(() => readFeatureFlag('plot.nodeDraft'));
  const [busy, setBusy] = useState(false);
  const [taskId, setTaskId] = useState('');
  const [error, setError] = useState('');

  if (!enabled) return null;

  // 节点概要或正文至少有一项，避免创建无上下文的空任务
  const hasContext = Boolean((node.summary ?? '').trim() || node.content.trim());

  async function create(): Promise<void> {
    setBusy(true);
    setError('');
    setTaskId('');
    try {
      const result = await client.createNodeDraft(workId, node.id);
      setTaskId(result.taskId);
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plot-subsection" aria-label="节点起草">
      <h3>起草本章</h3>
      <p className="plot-hint">
        以节点概要、前置节点与归属角色为上下文创建 chapter 任务；结果只进修订集，接受前不写正文。
      </p>
      {!hasContext ? <p className="plot-hint">请先补充节点概要或正文，再起草本章。</p> : null}
      <div className="plot-form-actions">
        <button type="button" disabled={busy || !hasContext || Boolean(taskId)} onClick={() => void create()}>
          {busy ? '正在创建…' : taskId ? '已创建任务' : '起草本章'}
        </button>
      </div>
      {taskId ? (
        <p className="plot-notice" role="status">
          已创建起草任务（{taskId.slice(0, 8)}），可在「AI 任务」面板查看进度，完成后在修订集接受或拒绝。
        </p>
      ) : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
    </section>
  );
}
