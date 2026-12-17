import { useEffect, useState, type FormEvent, type JSX } from 'react';
import type { PlotTextAnchor, ProseMirrorNode, ReaderChapterSummary } from '@storyforge/contracts';
import { getChapter, getTree } from '../works/writing-client';
import { readFeatureFlag } from '../editor/feature-flags';
import type { ReaderFeedbackClient } from './reader-feedback-client';
import { readerFeedbackClient } from './reader-feedback-client';
import type { PlotClient } from './plot-client';
import type { PlotAnchorLifecycleClient } from './plot-anchor-lifecycle-client';
import { plotAnchorLifecycleClient } from './plot-anchor-lifecycle-client';
import { plotErrorMessage, usePlotStore } from './plot-state';
import {
  ANCHOR_STATUS_LABEL,
  anchorExcerpt,
  chapterLabel,
  collectParagraphs,
  groupAnchorsByChapter,
  type PlotParagraphOption
} from './plot-anchor';

// 节点详情「关联段落」（T15 / 02 §6.4）：
// - 按章分组展示，失效项灰显但仍可读；
// - 支持添加关联段落、失效项重新关联（先建新再删旧，失败不丢原关联）与移除；
// - 点击章节摘要跳转到对应正文并高亮该段（由宿主传入 onOpenChapter）。

export type PlotAnchorClient = Pick<
  PlotClient,
  'listAnchors' | 'createAnchor' | 'deleteAnchor' | 'validateAnchors'
>;
export type PlotChapterSource = (workId: string) => Promise<Array<{ id: string; title: string }>>;
export type PlotChapterDocumentSource = (workId: string, chapterId: string) => Promise<ProseMirrorNode>;

const defaultChapterSource: PlotChapterSource = async (workId) => {
  const tree = await getTree(workId);
  return tree.chapters.map((chapter) => ({ id: chapter.id, title: chapter.title }));
};

const defaultChapterDocumentSource: PlotChapterDocumentSource = async (workId, chapterId) =>
  (await getChapter(workId, chapterId)).document;

export interface PlotAnchorListProps {
  /** 当前剧情节点 id */
  nodeId: string;
  /** 锚点客户端（测试可注入） */
  client?: PlotAnchorClient;
  /** 章节列表；提供时不再另行请求 */
  chapters?: ReadonlyArray<{ id: string; title: string }> | undefined;
  /** 章节列表来源（默认读取作品章节树） */
  chapterSource?: PlotChapterSource;
  /** 章节文档来源（默认读取章节详情） */
  chapterDocumentSource?: PlotChapterDocumentSource;
  /** 点击关联段落：跳转正文并高亮该段 */
  onOpenChapter?: ((chapterId: string, paragraphPid: string) => void) | undefined;
  /** M3c-6 T23 读者反馈反查（开关 reader.feedback 打开时按锚点章节显示反馈摘要） */
  feedbackClient?: Pick<ReaderFeedbackClient, 'summary'> | undefined;
  /** W25b §2.11 锚点生命周期（开关 plot.anchorLifecycle 打开时重挂/解除走新端点） */
  lifecycleClient?: PlotAnchorLifecycleClient | undefined;
}

function feedbackLine(row: ReaderChapterSummary | undefined): string {
  if (!row || row.feedback_count === 0) return '本章暂无反馈';
  const parts = [`${row.feedback_count} 条反馈`];
  if (row.drop_rate !== null) parts.push(`下滑 ${row.drop_rate}%`);
  if (row.retention !== null) parts.push(`留存 ${row.retention}%`);
  if (row.sentiment !== null) parts.push(`情绪 ${row.sentiment}`);
  return parts.join(' · ');
}

export function PlotAnchorList({
  nodeId,
  client: injectedClient,
  chapters: chaptersProp,
  chapterSource = defaultChapterSource,
  chapterDocumentSource = defaultChapterDocumentSource,
  onOpenChapter,
  feedbackClient: injectedFeedback,
  lifecycleClient: injectedLifecycle
}: PlotAnchorListProps): JSX.Element {
  const store = usePlotStore();
  const client = injectedClient ?? store.client;
  const lifecycle = injectedLifecycle ?? plotAnchorLifecycleClient;
  // W25b：开关打开时失效锚点重挂走 rebind、移除走 detach（保留事件），否则保持旧「先建新再删旧」
  const [lifecycleEnabled] = useState(() => readFeatureFlag('plot.anchorLifecycle'));
  const [anchors, setAnchors] = useState<PlotTextAnchor[]>([]);
  const [chapters, setChapters] = useState<ReadonlyArray<{ id: string; title: string }>>(chaptersProp ?? []);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [chapterId, setChapterId] = useState('');
  const [paragraphPid, setParagraphPid] = useState('');
  const [paragraphs, setParagraphs] = useState<PlotParagraphOption[]>([]);
  const [paragraphsLoading, setParagraphsLoading] = useState(false);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  // M3c-6 T23：节点反查所属章节反馈（仅开关打开时请求，失败静默降级）
  const [feedbackEnabled] = useState(() => readFeatureFlag('reader.feedback'));
  const [feedbackByChapter, setFeedbackByChapter] = useState<Map<string, ReaderChapterSummary>>(new Map());

  useEffect(() => {
    if (!feedbackEnabled) return;
    let cancelled = false;
    (injectedFeedback ?? readerFeedbackClient)
      .summary(store.workId)
      .then((result) => {
        if (!cancelled) {
          setFeedbackByChapter(new Map(result.chapters.map((chapter) => [chapter.chapter_id, chapter])));
        }
      })
      .catch(() => {
        if (!cancelled) setFeedbackByChapter(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [feedbackEnabled, injectedFeedback, store.workId]);

  useEffect(() => {
    if (chaptersProp) {
      setChapters(chaptersProp);
      return;
    }
    let cancelled = false;
    chapterSource(store.workId)
      .then((items) => {
        if (!cancelled) setChapters(items);
      })
      .catch(() => {
        if (!cancelled) setChapters([]);
      });
    return () => {
      cancelled = true;
    };
  }, [chaptersProp, chapterSource, store.workId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    client
      .listAnchors(store.workId, nodeId)
      .then((result) => {
        if (!cancelled) setAnchors(result.anchors);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(plotErrorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      setFormOpen(false);
      setReplacingId(null);
      setChapterId('');
      setParagraphPid('');
    };
    // anchorRevision：命令面板建立关联后触发列表刷新
  }, [client, nodeId, store.workId, store.anchorRevision]);

  useEffect(() => {
    if (!formOpen || !chapterId) {
      setParagraphs([]);
      return;
    }
    let cancelled = false;
    setParagraphsLoading(true);
    chapterDocumentSource(store.workId, chapterId)
      .then((document) => {
        if (!cancelled) setParagraphs(collectParagraphs(document));
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setParagraphs([]);
          setError(plotErrorMessage(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setParagraphsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [chapterDocumentSource, chapterId, formOpen, store.workId]);

  function openForm(nextChapterId: string): void {
    setChapterId(nextChapterId);
    setParagraphPid('');
    setFormOpen(true);
    setError('');
  }

  function startCreate(): void {
    setReplacingId(null);
    openForm(chapters[0]?.id ?? '');
  }

  function startReplace(anchor: PlotTextAnchor): void {
    setReplacingId(anchor.id);
    openForm(anchor.chapter_id);
  }

  function closeForm(): void {
    setFormOpen(false);
    setReplacingId(null);
    setChapterId('');
    setParagraphPid('');
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const paragraph = paragraphs.find((item) => item.pid === paragraphPid);
    if (!chapterId || !paragraph) return;
    const replacing = replacingId ? anchors.find((anchor) => anchor.id === replacingId) : undefined;
    // 重新关联到同一段落：无需写库，直接收起表单
    if (replacing && replacing.chapter_id === chapterId && replacing.paragraph_pid === paragraph.pid) {
      closeForm();
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (lifecycleEnabled && replacingId) {
        // W25b：重挂到同章新段落（服务端校验 pid 与跨章），不删旧行
        await lifecycle.rebind(store.workId, replacingId, {
          chapter_id: chapterId,
          paragraph_pid: paragraph.pid,
          excerpt: anchorExcerpt(paragraph.text)
        });
      } else {
        // 先建新关联再删旧关联：新建失败时原关联仍在
        await client.createAnchor(store.workId, nodeId, {
          chapter_id: chapterId,
          paragraph_pid: paragraph.pid,
          excerpt: anchorExcerpt(paragraph.text)
        });
        if (replacingId) await client.deleteAnchor(store.workId, nodeId, replacingId);
      }
      const result = await client.listAnchors(store.workId, nodeId);
      setAnchors(result.anchors);
      store.notifyAnchorsChanged();
      store.setNotice(replacingId ? '关联段落已重新关联' : '关联段落已添加');
      closeForm();
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function removeAnchor(anchor: PlotTextAnchor): Promise<void> {
    setBusy(true);
    setError('');
    try {
      if (lifecycleEnabled) {
        // W25b：解除关联保留行与事件，不硬删
        await lifecycle.detach(store.workId, anchor.id);
        const result = await client.listAnchors(store.workId, nodeId);
        setAnchors(result.anchors);
        store.notifyAnchorsChanged();
        store.setNotice('关联已解除（记录保留）');
      } else {
        await client.deleteAnchor(store.workId, nodeId, anchor.id);
        setAnchors((prev) => prev.filter((item) => item.id !== anchor.id));
        store.notifyAnchorsChanged();
        store.setNotice('关联段落已移除');
      }
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const groups = groupAnchorsByChapter(anchors);
  const replacing = replacingId ? anchors.find((anchor) => anchor.id === replacingId) : undefined;

  return (
    <section className="plot-subsection plot-anchor" aria-label="关联段落">
      <h3>关联段落</h3>
      <p className="plot-hint">关联正文段落用于回溯取材；失效项会灰显，可重新关联或移除。</p>
      {loading ? <p className="plot-hint" role="status">正在加载关联段落…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {!loading && groups.length === 0 ? <p className="plot-hint">暂无关联段落</p> : null}
      {groups.map((group) => (
        <div key={group.chapterId} className="plot-anchor-group">
          <h4>{chapterLabel(chapters, group.chapterId)}</h4>
          {feedbackEnabled ? (
            <p className="plot-anchor-feedback">{feedbackLine(feedbackByChapter.get(group.chapterId))}</p>
          ) : null}
          <ul className="plot-anchor-list">
            {group.anchors.map((anchor) => {
              const invalid = anchor.status === 'invalid';
              return (
                <li
                  key={anchor.id}
                  className={invalid ? 'plot-anchor-item is-invalid' : 'plot-anchor-item'}
                  data-status={anchor.status}
                >
                  {onOpenChapter ? (
                    <button
                      type="button"
                      className="plot-anchor-excerpt"
                      title="跳转到正文并高亮该段"
                      onClick={() => onOpenChapter(anchor.chapter_id, anchor.paragraph_pid)}
                    >
                      {anchor.excerpt || '（空段落）'}
                    </button>
                  ) : (
                    <span className="plot-anchor-excerpt">{anchor.excerpt || '（空段落）'}</span>
                  )}
                  <span className="plot-anchor-status">{ANCHOR_STATUS_LABEL[anchor.status]}</span>
                  {invalid ? (
                    <button type="button" disabled={busy} onClick={() => startReplace(anchor)}>重新关联</button>
                  ) : null}
                  <button type="button" disabled={busy} aria-label={`移除关联段落 ${anchor.excerpt}`}
                    onClick={() => void removeAnchor(anchor)}>移除</button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {formOpen ? (
        <form className="plot-form plot-anchor-form" onSubmit={(event) => void submit(event)}>
          <p className="plot-hint" role="status">
            {replacing
              ? `重新关联失效段落（原摘要：${replacing.excerpt || '（空段落）'}）`
              : '选择章节与段落，建立新的关联'}
          </p>
          <label>
            章节
            <select value={chapterId} onChange={(event) => { setChapterId(event.target.value); setParagraphPid(''); }}>
              <option value="">请选择章节</option>
              {chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
              ))}
            </select>
          </label>
          <label>
            段落
            <select
              value={paragraphPid}
              disabled={!chapterId || paragraphsLoading}
              onChange={(event) => setParagraphPid(event.target.value)}
            >
              <option value="">{paragraphsLoading ? '正在读取段落…' : '请选择段落'}</option>
              {paragraphs.map((paragraph, index) => (
                <option key={paragraph.pid} value={paragraph.pid}>
                  {`第 ${index + 1} 段：${anchorExcerpt(paragraph.text, 30) || '（空段落）'}`}
                </option>
              ))}
            </select>
          </label>
          <div className="plot-form-actions">
            <button type="submit" disabled={busy || !chapterId || !paragraphPid}>
              {replacing ? '确认重新关联' : '建立关联'}
            </button>
            <button type="button" disabled={busy} onClick={closeForm}>取消</button>
          </div>
        </form>
      ) : (
        <div className="plot-form-actions">
          <button type="button" disabled={busy || chapters.length === 0} onClick={startCreate}>
            添加关联段落
          </button>
          {chapters.length === 0 ? <span className="plot-hint">暂无章节可关联</span> : null}
        </div>
      )}
    </section>
  );
}
