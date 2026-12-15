import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import type {
  KnowledgeEntryDetail,
  KnowledgeEntrySummary,
  PlotTemplateCommitResponse,
  PlotTemplateDraft,
  PlotTemplateBeatSnapshot
} from '@storyforge/contracts';
import { plotTemplateStructuredSchema } from '@storyforge/contracts';
import { knowledgeClient, type KnowledgeClient } from '../knowledge/knowledge-client';
import { plotClient, type PlotClient } from './plot-client';
import './plot-template-panel.css';

// M3c-6 T19 节拍表落树入口（节拍表落树设计 §7.1–§7.3）。
// 知识库是作者级全局页（/knowledge 无作品上下文），入口下沉到剧情侧栏「模板」页签：
// 列出本人 plot_template 条目 → 预览对话框（落点 / 分支名 / 节拍勾选）→ 预览 → 提交或丢弃。
// 预览只写草稿，不写树；提交成功回调由工作台跳转并选中新分支。

export interface PlotTemplatePanelProps {
  workId: string;
  client?: PlotClient;
  knowledge?: Pick<KnowledgeClient, 'listEntries' | 'fetchEntry'>;
  onCommitted?: (result: PlotTemplateCommitResponse) => void;
}

interface TreeSnapshot {
  hasTree: boolean;
  nodes: Array<{ id: string; title: string; branch_id: string | null }>;
}

export function PlotTemplatePanel(props: PlotTemplatePanelProps): JSX.Element {
  const { workId, client = plotClient, knowledge = knowledgeClient, onCommitted } = props;
  const [entries, setEntries] = useState<KnowledgeEntrySummary[]>([]);
  const [tree, setTree] = useState<TreeSnapshot>({ hasTree: false, nodes: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<KnowledgeEntryDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [mode, setMode] = useState<'branch' | 'tree'>('branch');
  const [rootNodeId, setRootNodeId] = useState('');
  const [branchName, setBranchName] = useState('');
  const [selectedOrders, setSelectedOrders] = useState<number[]>([]);
  const [draft, setDraft] = useState<PlotTemplateDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [globalList, workList, treeData] = await Promise.all([
        knowledge.listEntries({ scope: 'global', types: ['plot_template'], limit: 100, time_field: 'created_at' }),
        knowledge.listEntries({
          scope: 'work',
          work_id: workId,
          types: ['plot_template'],
          limit: 100,
          time_field: 'created_at'
        }),
        client.fetchTree(workId)
      ]);
      const merged = new Map<string, KnowledgeEntrySummary>();
      for (const item of [...globalList.items, ...workList.items]) merged.set(item.id, item);
      setEntries([...merged.values()]);
      const nodes = treeData.nodes.map((node) => ({
        id: node.id,
        title: node.title,
        branch_id: node.branch_id ?? null
      }));
      setTree({ hasTree: treeData.tree !== null, nodes });
      setMode(treeData.tree === null ? 'tree' : 'branch');
      if (nodes[0]) setRootNodeId(nodes[0].id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '模板列表加载失败');
    } finally {
      setLoading(false);
    }
  }, [knowledge, client, workId]);

  useEffect(() => {
    void load();
  }, [load]);

  const beats: PlotTemplateBeatSnapshot[] = useMemo(() => {
    if (!detail?.structured) return [];
    const parsed = plotTemplateStructuredSchema.safeParse(detail.structured);
    if (!parsed.success) return [];
    return [...parsed.data.beats].sort((a, b) => a.order - b.order);
  }, [detail]);

  const structureName = useMemo(() => {
    if (!detail?.structured) return '';
    const parsed = plotTemplateStructuredSchema.safeParse(detail.structured);
    return parsed.success ? parsed.data.structure_name : '';
  }, [detail]);

  const openTemplate = useCallback(
    async (entry: KnowledgeEntrySummary) => {
      setDetailError('');
      setDraft(null);
      setNotice('');
      try {
        const loaded = await knowledge.fetchEntry(entry.id, { workId });
        setDetail(loaded);
        if (loaded.structure_status !== 'ready') {
          setDetailError('模板结构化尚未完成，暂不能应用');
        }
        const parsed = loaded.structured ? plotTemplateStructuredSchema.safeParse(loaded.structured) : null;
        if (!parsed?.success) {
          setDetailError('模板结构化字段不合法，暂不能应用');
          setSelectedOrders([]);
          return;
        }
        setBranchName(parsed.data.structure_name.slice(0, 120));
        setSelectedOrders(parsed.data.beats.map((beat) => beat.order));
      } catch (cause) {
        setDetailError(cause instanceof Error ? cause.message : '模板详情加载失败');
      }
    },
    [knowledge, workId]
  );

  const closeDialog = useCallback(() => {
    setDetail(null);
    setDetailError('');
    setDraft(null);
    setNotice('');
  }, []);

  const preview = useCallback(async () => {
    if (!detail) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const target =
        mode === 'branch'
          ? { mode: 'branch' as const, root_node_id: rootNodeId, branch_name: branchName.trim() || undefined }
          : { mode: 'tree' as const };
      const result = await client.previewTemplateDraft(workId, {
        entry_id: detail.id,
        target,
        beat_orders: selectedOrders
      });
      setDraft(result.draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '预览失败');
    } finally {
      setBusy(false);
    }
  }, [client, workId, detail, mode, rootNodeId, branchName, selectedOrders]);

  const commit = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.commitTemplateDraft(workId, draft.id);
      setNotice(`已创建 ${result.node_ids.length} 个节拍节点`);
      onCommitted?.(result);
      closeDialog();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交失败');
    } finally {
      setBusy(false);
    }
  }, [client, workId, draft, onCommitted, closeDialog]);

  const discard = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      await client.discardTemplateDraft(workId, draft.id);
      setDraft(null);
      setNotice('草稿已丢弃，剧情树未改变');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '丢弃失败');
    } finally {
      setBusy(false);
    }
  }, [client, workId, draft]);

  const toggleOrder = useCallback((order: number) => {
    setSelectedOrders((current) =>
      current.includes(order) ? current.filter((item) => item !== order) : [...current, order].sort((a, b) => a - b)
    );
  }, []);

  const treeModeDisabled = tree.hasTree;
  const branchModeDisabled = !tree.hasTree || tree.nodes.length === 0;

  return (
    <section className="plot-template-panel" aria-label="节拍模板">
      <header className="plot-template-panel__header">
        <h2>节拍模板</h2>
        <p>从知识库情节模板生成节拍链；预览不写树，提交后才创建分支或新树。</p>
      </header>

      {loading ? <p role="status">正在加载模板…</p> : null}
      {error ? <p role="alert" className="plot-template-panel__error">{error}</p> : null}
      {notice ? <p role="status" className="plot-template-panel__notice">{notice}</p> : null}

      {!loading && entries.length === 0 ? (
        <p className="plot-template-panel__empty" role="status">
          还没有情节模板。请先在知识库创建 plot_template 条目并完成结构化。
        </p>
      ) : null}

      {entries.length > 0 ? (
        <ul className="plot-template-list" aria-label="情节模板列表">
          {entries.map((entry) => (
            <li key={entry.id}>
              <div>
                <strong>{entry.title}</strong>
                <span className="plot-template-list__meta">
                  {entry.structure_status === 'ready' ? '结构化完成' : '结构化未完成'}
                </span>
              </div>
              <button type="button" onClick={() => void openTemplate(entry)} disabled={busy}>
                使用模板
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {detail ? (
        <div className="plot-template-dialog-backdrop">
          <div role="dialog" aria-modal="true" aria-label="应用节拍模板" className="plot-template-dialog">
            <header className="plot-template-dialog__head">
              <h3>{structureName || detail.title}</h3>
              <button type="button" onClick={closeDialog} disabled={busy} aria-label="关闭模板对话框">
                关闭
              </button>
            </header>
            {detailError ? <p role="alert">{detailError}</p> : null}

            {!draft ? (
              <>
                <fieldset className="plot-template-dialog__target">
                  <legend>落点</legend>
                  <label>
                    <input
                      type="radio"
                      name="template-target"
                      checked={mode === 'branch'}
                      disabled={branchModeDisabled}
                      onChange={() => setMode('branch')}
                    />
                    新分支
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="template-target"
                      checked={mode === 'tree'}
                      disabled={treeModeDisabled}
                      onChange={() => setMode('tree')}
                    />
                    新建树
                  </label>
                  {!tree.hasTree ? <span>当前作品没有剧情树，只能新建树。</span> : null}
                  {tree.hasTree ? <span>作品已有剧情树，只能挂到新分支。</span> : null}
                </fieldset>

                {mode === 'branch' ? (
                  <div className="plot-template-dialog__row">
                    <label>
                      挂载节点
                      <select
                        value={rootNodeId}
                        onChange={(changeEvent) => setRootNodeId(changeEvent.target.value)}
                        disabled={busy}
                      >
                        {tree.nodes.map((node) => (
                          <option key={node.id} value={node.id}>
                            {node.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      分支名
                      <input
                        value={branchName}
                        maxLength={120}
                        onChange={(changeEvent) => setBranchName(changeEvent.target.value)}
                        disabled={busy}
                      />
                    </label>
                  </div>
                ) : null}

                <fieldset className="plot-template-dialog__beats">
                  <legend>节拍范围（默认全选，最多 60 条）</legend>
                  {beats.map((beat) => (
                    <label key={`${beat.order}-${beat.name}`}>
                      <input
                        type="checkbox"
                        checked={selectedOrders.includes(beat.order)}
                        onChange={() => toggleOrder(beat.order)}
                        disabled={busy}
                      />
                      {beat.order}. {beat.name}
                      {beat.purpose ? <span className="plot-template-dialog__purpose">{beat.purpose}</span> : null}
                    </label>
                  ))}
                </fieldset>

                <footer className="plot-template-dialog__actions">
                  <button type="button" onClick={closeDialog} disabled={busy}>
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void preview()}
                    disabled={busy || Boolean(detailError) || selectedOrders.length === 0 || (mode === 'branch' && !rootNodeId)}
                  >
                    预览
                  </button>
                </footer>
              </>
            ) : (
              <>
                <p role="status" className="plot-template-dialog__preview-meta">
                  将创建 {draft.payload.preview.length} 个节拍节点，跳过 {draft.payload.skipped_orders.length} 个；
                  落点：{draft.payload.target.mode === 'branch' ? `新分支「${draft.payload.target.branch_name}」` : '新建树'}
                </p>
                <ol className="plot-template-dialog__preview" aria-label="预览节拍链">
                  {draft.payload.preview.map((node, index) => (
                    <li key={node.temp_id} style={{ paddingLeft: `${index * 12}px` }}>
                      <strong>{node.title}</strong>
                      {node.summary ? <span>{node.summary}</span> : null}
                    </li>
                  ))}
                </ol>
                <footer className="plot-template-dialog__actions">
                  <button type="button" onClick={() => void discard()} disabled={busy}>
                    丢弃草稿
                  </button>
                  <button type="button" onClick={() => setDraft(null)} disabled={busy}>
                    返回修改
                  </button>
                  <button type="button" onClick={() => void commit()} disabled={busy}>
                    提交落树
                  </button>
                </footer>
              </>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
