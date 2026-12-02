import { useEffect, useState, type JSX } from 'react';
import type { PlotChapterPlotNodeRef, PlotClient } from './plot-client';
import { plotErrorMessage, usePlotStore } from './plot-state';

// 命令「查看所属剧情节点」的反查浮层（T15 / D21）：
// 按当前段落 pid 查本章引用，列出节点；点击后切到剧情页签并定位该节点。

export interface PlotNodeRefsPayload {
  chapterId: string;
  paragraphPid: string;
}

export interface PlotNodeRefsProps {
  payload: PlotNodeRefsPayload;
  /** 章节反查客户端（测试可注入） */
  client?: Pick<PlotClient, 'listChapterRefs'>;
  /** 点击节点：切到剧情页签并定位 */
  onLocate: (nodeId: string) => void;
  onClose: () => void;
}

export function PlotNodeRefs({ payload, client: injectedClient, onLocate, onClose }: PlotNodeRefsProps): JSX.Element {
  const store = usePlotStore();
  const client = injectedClient ?? store.client;
  const [ref, setRef] = useState<PlotChapterPlotNodeRef | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    client
      .listChapterRefs(store.workId, payload.chapterId)
      .then((result) => {
        if (cancelled) return;
        setRef(result.refs.find((item) => item.paragraph_pid === payload.paragraphPid) ?? null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(plotErrorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, payload.chapterId, payload.paragraphPid, store.workId]);

  return (
    <div className="plot-dialog" role="dialog" aria-modal="true" aria-label="所属剧情节点">
      <h3>所属剧情节点</h3>
      {loading ? <p className="plot-hint" role="status">正在查询…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {!loading && !error && !ref ? <p className="plot-hint">该段落尚未关联剧情节点。</p> : null}
      {ref ? (
        <>
          <p className="plot-hint">
            段落：{ref.excerpt || '（空段落）'}
            {ref.status === 'invalid' ? '（段落已失效）' : ''}
          </p>
          <ul className="plot-anchor-ref-list">
            {ref.nodes.map((node) => (
              <li key={node.node_id}>
                <button type="button" onClick={() => { onLocate(node.node_id); onClose(); }}>
                  {node.title || '（节点已删除）'}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="plot-form-actions">
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    </div>
  );
}
