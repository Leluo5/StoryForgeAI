// W20 T01 · 知识面板：只读摘要（右侧面板强化设计 §二 2.1.1：编辑仍回抽屉）

import { useEffect, useState, type JSX } from 'react';
import { knowledgeClient, type KnowledgeLibrarySummary } from '../knowledge/knowledge-client';

interface Props {
  workId: string;
  onOpenDrawer: () => void;
  fetchSummary?: (query?: { work_id?: string }) => Promise<KnowledgeLibrarySummary>;
}

export function KnowledgeSummaryPanel({ workId, onOpenDrawer, fetchSummary }: Props): JSX.Element {
  const [summary, setSummary] = useState<KnowledgeLibrarySummary | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    const load = fetchSummary ?? knowledgeClient.fetchSummary;
    load({ work_id: workId })
      .then((result) => { if (!cancelled) { setSummary(result); setError(''); } })
      .catch(() => { if (!cancelled) setError('知识摘要暂不可用'); });
    return () => { cancelled = true; };
  }, [fetchSummary, workId]);

  return (
    /* role/aria-label 移除：本组件只作为右侧面板 Tabs（sf-tabs）的 panel 内容渲染，
       tabpanel 语义由外层 sf-tabs__panel 容器提供，自再声明会嵌套出同名 tabpanel（a11y 重复） */
    <section className="knowledge-summary-panel">
      {error ? <p role="alert">{error}</p> : null}
      {summary ? (
        <dl className="knowledge-summary-panel__stats">
          <div><dt>本作品条目</dt><dd>{summary.work?.entries ?? 0}</dd></div>
          <div><dt>本作品引用</dt><dd>{summary.work?.references ?? 0}</dd></div>
          <div><dt>全库条目</dt><dd>{summary.global.entries}</dd></div>
        </dl>
      ) : !error ? <p role="status">正在加载知识摘要</p> : null}
      <p className="knowledge-summary-panel__hint">摘要只读，新增与编辑回知识库抽屉。</p>
      <button type="button" onClick={onOpenDrawer}>打开知识库</button>
    </section>
  );
}
