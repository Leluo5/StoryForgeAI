import { useEffect, useRef, useState, type JSX } from 'react';
import type {
  PlotGenerationDiff,
  PlotGenerationDiffChange,
  PlotGenerationDiffItem,
  PlotGenerationMergeItem
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import { plotClient, type PlotClient } from './plot-client';
import { plotErrorMessage, usePlotStore } from './plot-state';

// W17 T04/T05 增量建树差异合并（剧情强化设计 §2.5，D-3=A）：
// 挂在既有自动建树预览内，选章节区间重新解析，把新增 / 修改 / 待删三类差异逐条列出并勾选（默认全不勾）；
// 合并走 apply_selected，服务端在同一事务内先存版（响应 pre_merge_version），合并后可一键撤销回该版本。
// plot.diffMerge 关闭时不渲染入口、零请求；后端 PLOT_DIFF_MERGE 关闭（404）时同口径隐藏。

export type DiffMergeClient = Pick<PlotClient, 'createDiff' | 'getDiff' | 'mergeDiff'>;

interface ChapterOption {
  id: string;
  title: string;
}

interface Props {
  workId: string;
  /** 章节列表复用自动建树预览已加载的数据，不额外请求 */
  chapters: ChapterOption[];
  client?: DiffMergeClient;
  /** 差异轮询间隔（测试可注入） */
  pollIntervalMs?: number;
}

/** 区间解析轮询上限：与自动建树预览同量级 */
const MAX_POLLS = 30;

const CHANGE_LABEL: Record<PlotGenerationDiffChange, string> = {
  added: '待增',
  modified: '待改',
  removed: '待删'
};

/** 三类差异 → 合并动作；一条差异项只对应一个动作，不做隐式降级 */
const ACTION_BY_CHANGE: Record<PlotGenerationDiffChange, PlotGenerationMergeItem['action']> = {
  added: 'add',
  modified: 'update',
  removed: 'delete'
};

const MATCH_REASON_LABEL: Record<NonNullable<PlotGenerationDiffItem['match_reason']>, string> = {
  title: '标题命中',
  chapter: '同章命中',
  similarity: '相似度命中'
};

const FIELD_LABEL: Record<PlotGenerationDiffItem['changed_fields'][number], string> = {
  title: '标题',
  summary: '概要',
  content: '正文'
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDiffDisabled(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === 'PLOT_DIFF_DISABLED';
}

function isNotReady(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === 'PLOT_GENERATION_NOT_READY';
}

function itemHint(item: PlotGenerationDiffItem): string {
  const parts: string[] = [];
  if (item.matched_title) {
    const reason = item.match_reason ? MATCH_REASON_LABEL[item.match_reason] : null;
    parts.push(reason ? `命中「${item.matched_title}」· ${reason}` : `命中「${item.matched_title}」`);
  }
  if (item.changed_fields.length > 0) {
    parts.push(`变更字段：${item.changed_fields.map((field) => FIELD_LABEL[field]).join('、')}`);
  }
  return parts.join(' · ');
}

export function PlotDiffMergeSection({
  workId,
  chapters,
  client = plotClient,
  pollIntervalMs = 1500
}: Props): JSX.Element | null {
  const store = usePlotStore();
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.diffMerge'));
  const [fromChapterId, setFromChapterId] = useState('');
  const [toChapterId, setToChapterId] = useState('');
  const [diff, setDiff] = useState<PlotGenerationDiff | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  // 已合并项：合并后只读，避免同一批差异被重复提交
  const [mergedIds, setMergedIds] = useState<string[]>([]);
  const [preMergeVersion, setPreMergeVersion] = useState<number | null>(null);
  const [postMergeVersion, setPostMergeVersion] = useState<number | null>(null);
  const [batchCommitted, setBatchCommitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  if (!enabled) return null;

  const items: PlotGenerationDiffItem[] = diff
    ? [...diff.added, ...diff.modified, ...diff.removed]
    : [];
  const checkedIds = new Set(checked);
  const selectedItems = items.filter((item) => checkedIds.has(item.id) && !mergedIds.includes(item.id));
  const canMerge = !busy && !batchCommitted && selectedItems.length > 0;

  function toggle(itemId: string, next: boolean): void {
    setChecked((prev) => (next ? [...prev, itemId] : prev.filter((id) => id !== itemId)));
  }

  async function pollDraft(draftId: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      await sleep(pollIntervalMs);
      if (!aliveRef.current) return;
      try {
        const next = await client.getDiff(workId, draftId);
        setDiff(next);
        setStatus(`区间解析完成：待增 ${next.counts.added} / 待改 ${next.counts.modified} / 待删 ${next.counts.removed} 条，默认全部不勾选`);
        return;
      } catch (cause) {
        if (isNotReady(cause)) continue;
        if (isDiffDisabled(cause)) {
          setEnabled(false);
          return;
        }
        setError(plotErrorMessage(cause));
        return;
      }
    }
    setError('区间解析仍在进行，请稍后重新发起区间解析查看结果');
  }

  async function parseRange(): Promise<void> {
    if (!fromChapterId || !toChapterId || busy) return;
    setBusy(true);
    setError('');
    setStatus('提交区间解析…');
    setDiff(null);
    setChecked([]);
    setMergedIds([]);
    setPreMergeVersion(null);
    setPostMergeVersion(null);
    setBatchCommitted(false);
    try {
      const { draft: created } = await client.createDiff(workId, {
        from_chapter_id: fromChapterId,
        to_chapter_id: toChapterId
      });
      if (created.status === 'failed') {
        setError('区间解析失败，请调整区间后重试');
        setStatus('');
        return;
      }
      if (created.status === 'succeeded') {
        const next = await client.getDiff(workId, created.id);
        setDiff(next);
        setStatus(`区间解析完成：待增 ${next.counts.added} / 待改 ${next.counts.modified} / 待删 ${next.counts.removed} 条，默认全部不勾选`);
        return;
      }
      setStatus('解析中…');
      await pollDraft(created.id);
    } catch (cause) {
      if (isDiffDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function merge(): Promise<void> {
    if (!diff || selectedItems.length === 0) return;
    setBusy(true);
    setError('');
    const submitted = selectedItems.map((item) => item.id);
    try {
      const result = await client.mergeDiff(workId, diff.draft_id, {
        mode: 'apply_selected',
        items: selectedItems.map((item) => ({
          item_id: item.id,
          action: ACTION_BY_CHANGE[item.change_type]
        }))
      });
      // 选中项已提交：先落已合并标记并从勾选中移除，重复点击不会再带同样的 item_id
      setMergedIds((prev) => [...new Set([...prev, ...submitted])]);
      setChecked((prev) => prev.filter((id) => !submitted.includes(id)));
      if (!result.changed) {
        setStatus('本次合并没有产生结构变更，可调整勾选后重试');
        return;
      }
      setBatchCommitted(true);
      setPreMergeVersion(result.pre_merge_version);
      setPostMergeVersion(result.post_merge_version);
      setStatus(
        `合并完成：新增 ${result.added_node_ids.length} / 修改 ${result.updated_node_ids.length} / 删除 ${result.removed_node_ids.length} 个节点` +
          (result.pre_merge_version === null ? '' : `；合并前已自动保存版本 V${result.pre_merge_version}，可一键撤销`)
      );
      await store.reload();
      store.setNotice('增量差异已合并到剧情树');
    } catch (cause) {
      if (isDiffDisabled(cause)) {
        setEnabled(false);
        return;
      }
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function undo(): Promise<void> {
    if (preMergeVersion === null || busy) return;
    setBusy(true);
    setError('');
    try {
      // 复用既有版本回滚链路：回到合并前自动存的那一版
      const outcome = await store.rollbackVersion(preMergeVersion);
      if (!outcome) {
        setError(store.error || '撤销合并失败');
        return;
      }
      setStatus(`已撤销合并，剧情树回到合并前版本 V${preMergeVersion}`);
      setPreMergeVersion(null);
    } finally {
      setBusy(false);
    }
  }

  const groups: Array<{ change: PlotGenerationDiffChange; rows: PlotGenerationDiffItem[] }> = diff
    ? [
        { change: 'added', rows: diff.added },
        { change: 'modified', rows: diff.modified },
        { change: 'removed', rows: diff.removed }
      ]
    : [];

  return (
    <section className="plot-subsection" aria-label="增量重建">
      <h4>增量重建（按区间）</h4>
      <p className="plot-hint">
        选章节区间重新解析，差异按待增 / 待改 / 待删逐条列出、默认全部不勾选；合并前自动存版，合并后可一键撤销。
      </p>

      <div className="plot-form">
        <label>
          起始章节
          <select value={fromChapterId} onChange={(event) => setFromChapterId(event.target.value)}>
            <option value="">请选择起始章节</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
            ))}
          </select>
        </label>
        <label>
          结束章节
          <select value={toChapterId} onChange={(event) => setToChapterId(event.target.value)}>
            <option value="">请选择结束章节</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="plot-form-actions">
        <button type="button" disabled={busy || !fromChapterId || !toChapterId} onClick={() => void parseRange()}>
          解析区间差异
        </button>
      </div>

      {diff ? (
        <>
          <p className="plot-hint">
            共 {diff.counts.added + diff.counts.modified + diff.counts.removed} 条差异：
            待增 {diff.counts.added} / 待改 {diff.counts.modified} / 待删 {diff.counts.removed}。
          </p>
          {groups.map((group) => (
            <fieldset key={group.change}>
              <legend>{CHANGE_LABEL[group.change]}（{group.rows.length}）</legend>
              {group.rows.length === 0 ? (
                <p className="plot-hint">本类无差异</p>
              ) : (
                <ul className="plot-candidate-list" aria-label={`${CHANGE_LABEL[group.change]}差异`}>
                  {group.rows.map((item) => {
                    const merged = mergedIds.includes(item.id);
                    const hint = itemHint(item);
                    return (
                      <li key={item.id}>
                        <label className="plot-check">
                          <input
                            type="checkbox"
                            aria-label={`合并差异 ${item.title}`}
                            checked={checkedIds.has(item.id)}
                            disabled={busy || merged || batchCommitted}
                            onChange={(event) => toggle(item.id, event.target.checked)}
                          />
                          <span>{item.title}</span>
                        </label>
                        {hint ? <span className="plot-hint">{hint}</span> : null}
                        {merged ? <span className="plot-link-type">已合并</span> : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </fieldset>
          ))}

          <div className="plot-form-actions">
            <button type="button" disabled={!canMerge} onClick={() => void merge()}>
              合并所选差异
            </button>
            {preMergeVersion !== null ? (
              <button type="button" disabled={busy} onClick={() => void undo()}>
                撤销合并（回到 V{preMergeVersion}）
              </button>
            ) : null}
          </div>
          {selectedItems.length === 0 && !batchCommitted ? (
            <p className="plot-hint">请至少勾选一项差异后再合并。</p>
          ) : null}
          {batchCommitted ? (
            <p className="plot-hint">
              本批差异已合并{postMergeVersion === null ? '' : `（合并后版本 V${postMergeVersion}）`}；
              剩余差异需按新区间重新解析，已合并项不会重复提交。
            </p>
          ) : null}
        </>
      ) : null}

      {status ? <p className="plot-notice" role="status">{status}</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
    </section>
  );
}
