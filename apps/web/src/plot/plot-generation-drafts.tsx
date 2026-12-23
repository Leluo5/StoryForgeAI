import { useCallback, useEffect, useState, type JSX } from 'react';
import type {
  PlotGenerationDraft,
  PlotGenerationDraftSummary,
  PlotGenerationSource,
  PlotGenerationStatus,
  PlotTreeDraftPayload
} from '@storyforge/contracts';
import {
  PLOT_GENERATION_LIST_PAGE_SIZE,
  plotClient,
  type PlotClient
} from './plot-client';
import { plotErrorMessage } from './plot-state';

// D-4=A（剧情规格闭环 T3.2）：自动建树草稿只读抽屉。
// 只列可变草稿（pending / succeeded），committed / discarded 不进列表；
// 重开只发 GET 读草稿内容，不 PATCH、不 commit，剧情树零写入；丢弃复用既有 discard 端点。

/** 列表只请求可变状态，已采纳 / 已丢弃的草稿不作为可操作项出现 */
const LIST_STATUSES: PlotGenerationStatus[] = ['pending', 'succeeded'];

const SOURCE_LABEL: Record<PlotGenerationSource, string> = {
  outline: '大纲文本',
  novel_text: '章节正文',
  template: '模板'
};

const STATUS_LABEL: Record<PlotGenerationStatus, string> = {
  pending: '生成中',
  succeeded: '待确认',
  failed: '失败',
  committed: '已采纳',
  discarded: '已丢弃'
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 只读预览的层级缩进：按 parent_index 链回溯，越界或自引用按根级处理 */
function nodeDepth(nodes: PlotTreeDraftPayload['nodes'], index: number): number {
  const seen = new Set<number>([index]);
  let depth = 0;
  let current = nodes[index]?.parent_index ?? null;
  while (current !== null && current >= 0 && current < nodes.length && !seen.has(current)) {
    seen.add(current);
    depth += 1;
    current = nodes[current]?.parent_index ?? null;
  }
  return depth;
}

interface Props {
  workId: string;
  client?: PlotClient;
  onClose: () => void;
  /** 每页条数：契约默认 20、上限 100 */
  pageSize?: number;
}

/** 草稿抽屉：倒序列表 + 加载更多 + 只读重开 + 丢弃，含加载中 / 空态 / 失败重试三态 */
export function PlotGenerationDrafts({
  workId,
  client = plotClient,
  onClose,
  pageSize = PLOT_GENERATION_LIST_PAGE_SIZE
}: Props): JSX.Element {
  const [drafts, setDrafts] = useState<PlotGenerationDraftSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reopened, setReopened] = useState<PlotGenerationDraft | null>(null);
  const [reopeningId, setReopeningId] = useState('');
  const [discardingId, setDiscardingId] = useState('');

  const load = useCallback(async (nextPage: number): Promise<void> => {
    const initial = nextPage === 1;
    if (initial) {
      setLoading(true);
      setNotice('');
    } else {
      setLoadingMore(true);
    }
    setError('');
    try {
      const result = await client.listGenerations(workId, {
        status: LIST_STATUSES,
        page: nextPage,
        page_size: pageSize
      });
      // 服务端已按 created_at 倒序返回，这里按页追加、不再二次排序
      setDrafts((prev) => (initial ? result.drafts : [...prev, ...result.drafts]));
      setTotal(result.total);
      setPage(result.page);
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      if (initial) setLoading(false);
      else setLoadingMore(false);
    }
  }, [client, pageSize, workId]);

  useEffect(() => {
    void load(1);
  }, [load]);

  async function reopen(draftId: string): Promise<void> {
    setReopeningId(draftId);
    setError('');
    try {
      // 只读：仅 GET 草稿内容，不触发任何写接口
      const { draft } = await client.getGeneration(workId, draftId);
      setReopened(draft);
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setReopeningId('');
    }
  }

  async function discard(draftId: string): Promise<void> {
    setDiscardingId(draftId);
    setError('');
    try {
      await client.discardGeneration(workId, draftId);
      setDrafts((prev) => prev.filter((item) => item.id !== draftId));
      setTotal((prev) => Math.max(0, prev - 1));
      setReopened((current) => (current?.id === draftId ? null : current));
      setNotice('草稿已丢弃，剧情树未改动');
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setDiscardingId('');
    }
  }

  const hasMore = drafts.length < total;
  const nodes = reopened?.payload?.nodes ?? [];

  return (
    <section className="plot-drafts" aria-label="建树草稿">
      <div className="plot-drafts-head">
        <h3>建树草稿</h3>
        <button type="button" onClick={onClose}>关闭草稿抽屉</button>
      </div>
      <p className="plot-hint">
        按创建时间倒序，只列可继续处理的草稿（生成中 / 待确认）；重开为只读，不会写入剧情树。
      </p>

      {loading ? <p className="plot-hint" role="status">正在加载草稿…</p> : null}
      {error ? (
        <div className="plot-drafts-error">
          <p className="plot-error" role="alert">{error}</p>
          <button type="button" onClick={() => void load(1)}>重试</button>
        </div>
      ) : null}
      {!loading && !error && drafts.length === 0 ? (
        <p className="plot-hint">暂无草稿，发起一次自动建树后可在草稿抽屉里重开。</p>
      ) : null}

      {drafts.length > 0 ? (
        <ol className="plot-drafts-list" aria-label="草稿列表">
          {drafts.map((draft) => (
            <li key={draft.id} className="plot-drafts-item" data-draft-id={draft.id}>
              <span className="plot-drafts-source">{SOURCE_LABEL[draft.source]}</span>
              <span className={`plot-drafts-status is-${draft.status}`}>{STATUS_LABEL[draft.status]}</span>
              <span className="plot-drafts-count">{draft.node_count} 个节点</span>
              <time className="plot-drafts-time" dateTime={draft.created_at}>{formatTime(draft.created_at)}</time>
              <span className="plot-drafts-actions">
                <button type="button" disabled={reopeningId === draft.id} onClick={() => void reopen(draft.id)}>
                  只读重开
                </button>
                <button type="button" disabled={discardingId === draft.id} onClick={() => void discard(draft.id)}>
                  丢弃
                </button>
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {hasMore ? (
        <button type="button" disabled={loadingMore} onClick={() => void load(page + 1)}>
          {loadingMore ? '加载中…' : `加载更多（已显示 ${drafts.length} / ${total}）`}
        </button>
      ) : null}
      {drafts.length > 0 ? (
        <p className="plot-hint">共 {total} 条，已显示 {drafts.length} 条。</p>
      ) : null}
      {notice ? <p className="plot-notice" role="status">{notice}</p> : null}

      {reopened ? (
        <section className="plot-drafts-preview" aria-label="草稿只读预览">
          <h4>只读预览 · {SOURCE_LABEL[reopened.source]} · {STATUS_LABEL[reopened.status]}</h4>
          <p className="plot-hint">只读：可查看草稿内容，不会写入剧情树，也不会修改草稿。</p>
          {nodes.length > 0 ? (
            <ol className="plot-drafts-nodes" aria-label="草稿内容">
              {nodes.map((node, index) => {
                const depth = nodeDepth(nodes, index);
                return (
                  <li
                    key={`${reopened.id}-${index}`}
                    className="plot-drafts-node"
                    data-depth={depth}
                    style={{ paddingLeft: `${depth * 16}px` }}
                  >
                    <span className="plot-drafts-node-title">{node.title}</span>
                    {node.summary ? <span className="plot-drafts-node-summary">{node.summary}</span> : null}
                    {node.content ? <p className="plot-drafts-node-content">{node.content}</p> : null}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="plot-hint">
              {reopened.status === 'pending'
                ? '草稿仍在生成，暂无可查看内容，可稍后重新打开。'
                : '该草稿没有可查看的节点内容。'}
            </p>
          )}
          <button type="button" onClick={() => setReopened(null)}>关闭预览</button>
        </section>
      ) : null}
    </section>
  );
}
