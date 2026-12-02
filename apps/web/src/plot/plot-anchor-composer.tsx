import { useEffect, useState, type FormEvent, type JSX } from 'react';
import type { PlotClient } from './plot-client';
import { plotErrorMessage, usePlotStore } from './plot-state';

// 命令「关联到剧情节点」的选择浮层（T15）：把当前选区所在段落关联到指定剧情节点。
// 无剧情节点时提示先创建剧情树（命令层已在无树时隐藏，这里只做兜底）。

export interface PlotAnchorComposerPayload {
  chapterId: string;
  paragraphPid: string;
  excerpt: string;
}

export interface PlotAnchorComposerProps {
  payload: PlotAnchorComposerPayload;
  /** 建锚点客户端（测试可注入） */
  client?: Pick<PlotClient, 'createAnchor'>;
  onClose: () => void;
}

export function PlotAnchorComposer({ payload, client: injectedClient, onClose }: PlotAnchorComposerProps): JSX.Element {
  const store = usePlotStore();
  const client = injectedClient ?? store.client;
  const [nodeId, setNodeId] = useState(store.selectedNodeId ?? store.data.nodes[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // 浮层可能在整树加载完成前打开：加载完成后补选第一个节点，避免下拉停在占位
  useEffect(() => {
    if (!nodeId && store.data.nodes.length > 0) setNodeId(store.data.nodes[0]!.id);
  }, [nodeId, store.data.nodes]);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!nodeId) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.createAnchor(store.workId, nodeId, {
        chapter_id: payload.chapterId,
        paragraph_pid: payload.paragraphPid,
        excerpt: payload.excerpt
      });
      store.notifyAnchorsChanged();
      store.selectNode(nodeId);
      store.setNotice(result.created ? '已关联到剧情节点' : '该段落已关联到此节点');
      onClose();
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="plot-dialog" role="dialog" aria-modal="true" aria-label="关联到剧情节点">
      <form className="plot-form" onSubmit={(event) => void submit(event)}>
        <h3>关联到剧情节点</h3>
        <p className="plot-hint">选段：{payload.excerpt || '（空段落）'}</p>
        <label>
          剧情节点
          <select value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
            <option value="">请选择剧情节点</option>
            {store.data.nodes.map((node) => (
              <option key={node.id} value={node.id}>{node.title}</option>
            ))}
          </select>
        </label>
        {store.data.nodes.length === 0 ? <p className="plot-hint">暂无剧情节点，请先创建剧情树。</p> : null}
        {error ? <p className="plot-error" role="alert">{error}</p> : null}
        <div className="plot-form-actions">
          <button type="submit" disabled={busy || !nodeId}>建立关联</button>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
        </div>
      </form>
    </div>
  );
}
