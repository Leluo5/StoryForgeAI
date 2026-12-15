import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type {
  ReaderChapterSummary,
  ReaderFeedbackLink,
  ReaderFeedbackSummary,
  ReaderSignalKind
} from '@storyforge/contracts';
import { READER_SIGNAL_KINDS } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import type { ReaderFeedbackClient, ReaderFeedbackEntry, ReaderFeedbackEntrySource } from './reader-feedback-client';
import { readerFeedbackClient, readerFeedbackEntrySource } from './reader-feedback-client';
import {
  READER_SIGNAL_LABEL,
  coversChapter,
  formatSignalValue,
  readerChapterTone,
  readerErrorCode,
  readerFeedbackErrorMessage
} from './reader-feedback-shared';

// M3c-6 T23 作品级「读者反馈」视图（读者反馈闭环设计 §7.1–§7.2）：
//   顶部区间与信号筛选 + 洞察卡片（R-01 下滑最大 / R-02 负向连续 / R-03 无数据章节）
//   主体按章汇总；点章节看关联条目；支持关联反馈与重新确认失效区间。
// 只读写 reader_feedback_links，不调 writer/saveChange（只读不改稿）。

export interface ReaderFeedbackChapterOption {
  id: string;
  title: string;
  volumeTitle?: string | undefined;
}

interface Props {
  workId: string;
  client?: ReaderFeedbackClient;
  entrySource?: ReaderFeedbackEntrySource;
  /** 章节选项，按「卷序 → 章序」排列 */
  chapters: ReadonlyArray<ReaderFeedbackChapterOption>;
  currentChapterId?: string | undefined;
  onOpenChapter?(chapterId: string): void;
  onNotify?(message: string, kind?: 'error' | 'info'): void;
}

interface FormState {
  entryId: string;
  signal: ReaderSignalKind;
  startId: string;
  endId: string;
  metric: string;
  sampleSize: string;
  note: string;
}

const INITIAL_FORM: FormState = {
  entryId: '',
  signal: 'drop_rate',
  startId: '',
  endId: '',
  metric: '',
  sampleSize: '',
  note: ''
};

export function ReaderFeedbackPanel({
  workId,
  client = readerFeedbackClient,
  entrySource = readerFeedbackEntrySource,
  chapters,
  currentChapterId,
  onOpenChapter,
  onNotify
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('reader.feedback'));
  const [summary, setSummary] = useState<ReaderFeedbackSummary | null>(null);
  const [links, setLinks] = useState<ReaderFeedbackLink[]>([]);
  const [entries, setEntries] = useState<ReaderFeedbackEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [signalFilter, setSignalFilter] = useState<ReaderSignalKind | ''>('');
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [reconfirmEnd, setReconfirmEnd] = useState<Record<string, string>>({});

  const chapterTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const chapter of chapters) map.set(chapter.id, chapter.title);
    for (const row of summary?.chapters ?? []) map.set(row.chapter_id, row.title);
    return map;
  }, [chapters, summary]);

  const entryTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) map.set(entry.id, entry.title);
    return map;
  }, [entries]);

  const chapterOrder = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of summary?.chapters ?? []) map.set(row.chapter_id, row.order);
    return map;
  }, [summary]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const query = {
        from_chapter_id: fromId || undefined,
        to_chapter_id: toId || undefined,
        signal_kind: signalFilter || undefined
      };
      const [summaryResult, listResult] = await Promise.all([
        client.summary(workId, query),
        client.list(workId, query)
      ]);
      setSummary(summaryResult);
      setLinks(listResult.links);
    } catch (cause) {
      if (readerErrorCode(cause) === 'PLOT_READER_FEEDBACK_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(readerFeedbackErrorMessage(cause, '读者反馈加载失败'));
    } finally {
      setLoading(false);
    }
  }, [client, workId, fromId, toId, signalFilter]);

  const loadEntries = useCallback(async (): Promise<void> => {
    try {
      setEntries(await entrySource.list(workId));
    } catch {
      setEntries([]);
    }
  }, [entrySource, workId]);

  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [enabled, load, revision]);

  useEffect(() => {
    if (!enabled) return;
    void loadEntries();
  }, [enabled, loadEntries]);

  if (!enabled) return null;

  const rows = summary?.chapters ?? [];
  const insights = summary?.insights;
  const truncatedLinks = links.filter((link) => link.truncated);
  const selectedRow = selectedChapterId ? rows.find((row) => row.chapter_id === selectedChapterId) ?? null : null;
  const selectedLinks = selectedChapterId
    ? links.filter((link) => !link.truncated && coversChapter(link, selectedChapterId, chapterOrder))
    : [];

  function openForm(startId?: string): void {
    setForm({
      ...INITIAL_FORM,
      startId: startId ?? (currentChapterId && chapters.some((chapter) => chapter.id === currentChapterId)
        ? currentChapterId
        : chapters[0]?.id ?? '')
    });
    setFormOpen(true);
    setError('');
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    if (!form.entryId || !form.startId) {
      setError('请选择反馈条目与起始章');
      return;
    }
    if (form.signal !== 'note' && form.metric.trim() === '') {
      setError('该信号必须填写数值');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await client.create(workId, {
        entry_id: form.entryId,
        start_chapter_id: form.startId,
        ...(form.endId ? { end_chapter_id: form.endId } : {}),
        signal_kind: form.signal,
        ...(form.signal === 'note' ? {} : { metric_value: Number(form.metric) }),
        ...(form.sampleSize.trim() ? { sample_size: Number(form.sampleSize) } : {}),
        ...(form.note.trim() ? { note: form.note.trim() } : {})
      });
      setFormOpen(false);
      setForm(INITIAL_FORM);
      setRevision((prev) => prev + 1);
      onNotify?.('已关联读者反馈', 'info');
    } catch (cause) {
      const message = readerFeedbackErrorMessage(cause, '关联反馈失败');
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeLink(link: ReaderFeedbackLink): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.remove(workId, link.id);
      setRevision((prev) => prev + 1);
      onNotify?.('已删除反馈关联', 'info');
    } catch (cause) {
      const message = readerFeedbackErrorMessage(cause, '删除反馈关联失败');
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function reconfirm(link: ReaderFeedbackLink): Promise<void> {
    const endId = reconfirmEnd[link.id];
    if (!endId) {
      setError('请选择新的结束章');
      return;
    }
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.update(workId, link.id, { end_chapter_id: endId, truncated: false });
      setReconfirmEnd((prev) => {
        const next = { ...prev };
        delete next[link.id];
        return next;
      });
      setRevision((prev) => prev + 1);
      onNotify?.('已重新确认反馈区间', 'info');
    } catch (cause) {
      const message = readerFeedbackErrorMessage(cause, '重新确认失败');
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="reader-feedback-panel" aria-label="读者反馈">
      <h3>读者反馈</h3>
      <p className="plot-hint">把读者反馈放回章节旁边：按章汇总下滑、留存、弃坑与情绪；反馈只读，不改正文。</p>

      <div className="plot-form reader-feedback-toolbar" role="group" aria-label="反馈筛选">
        <label>
          起始章
          <select aria-label="起始章筛选" value={fromId} onChange={(event) => setFromId(event.target.value)}>
            <option value="">不限</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
            ))}
          </select>
        </label>
        <label>
          结束章
          <select aria-label="结束章筛选" value={toId} onChange={(event) => setToId(event.target.value)}>
            <option value="">不限</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
            ))}
          </select>
        </label>
        <label>
          信号
          <select
            aria-label="信号筛选"
            value={signalFilter}
            onChange={(event) => setSignalFilter(event.target.value as ReaderSignalKind | '')}
          >
            <option value="">全部</option>
            {READER_SIGNAL_KINDS.map((kind) => (
              <option key={kind} value={kind}>{READER_SIGNAL_LABEL[kind]}</option>
            ))}
          </select>
        </label>
        <div className="plot-form-actions">
          <button type="button" onClick={() => openForm()}>关联反馈</button>
        </div>
      </div>

      {loading ? <p className="plot-hint" role="status">正在加载读者反馈…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}

      <section className="reader-insights" aria-label="反馈洞察">
        <div className="reader-insight">
          <h4>下滑最大</h4>
          {insights?.top_drop_chapter ? (
            <p>
              {chapterTitle.get(insights.top_drop_chapter.chapter_id) ?? '未知章节'}
              {' · '}
              {formatSignalValue('drop_rate', insights.top_drop_chapter.value)}
            </p>
          ) : (
            <p>暂无下滑数据</p>
          )}
        </div>
        <div className="reader-insight">
          <h4>负向连续</h4>
          {insights && insights.negative_runs.length > 0 ? (
            <ul aria-label="负向连续区间">
              {insights.negative_runs.map((run) => (
                <li key={`${run.start_chapter_id}-${run.end_chapter_id}`}>
                  {chapterTitle.get(run.start_chapter_id) ?? '未知章节'}
                  {' → '}
                  {chapterTitle.get(run.end_chapter_id) ?? '未知章节'}
                  {`（${run.length} 章）`}
                </li>
              ))}
            </ul>
          ) : (
            <p>无连续负向区间</p>
          )}
        </div>
        <div className="reader-insight">
          <h4>无数据章节</h4>
          {insights && insights.missing_chapters.length > 0 ? (
            <p>{`${insights.missing_chapters.length} 章：${insights.missing_chapters
              .slice(0, 3)
              .map((id) => chapterTitle.get(id) ?? '未知章节')
              .join('、')}${insights.missing_chapters.length > 3 ? '…' : ''}`}</p>
          ) : (
            <p>有正文章节均有反馈</p>
          )}
        </div>
      </section>

      {formOpen ? (
        <form className="plot-form reader-feedback-form" onSubmit={(event) => void submit(event)}>
          <label>
            反馈条目
            <select
              aria-label="反馈条目"
              value={form.entryId}
              onChange={(event) => setForm((prev) => ({ ...prev, entryId: event.target.value }))}
            >
              <option value="">选择读者反馈条目</option>
              {entries.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.title}</option>
              ))}
            </select>
          </label>
          <label>
            信号
            <select
              aria-label="信号类型"
              value={form.signal}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  signal: event.target.value as ReaderSignalKind,
                  metric: event.target.value === 'note' ? '' : prev.metric
                }))
              }
            >
              {READER_SIGNAL_KINDS.map((kind) => (
                <option key={kind} value={kind}>{READER_SIGNAL_LABEL[kind]}</option>
              ))}
            </select>
          </label>
          <label>
            起始章
            <select
              aria-label="关联起始章"
              value={form.startId}
              onChange={(event) => setForm((prev) => ({ ...prev, startId: event.target.value }))}
            >
              <option value="">选择起始章</option>
              {chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
              ))}
            </select>
          </label>
          <label>
            结束章（可选）
            <select
              aria-label="关联结束章"
              value={form.endId}
              onChange={(event) => setForm((prev) => ({ ...prev, endId: event.target.value }))}
            >
              <option value="">仅起始章</option>
              {chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
              ))}
            </select>
          </label>
          {form.signal === 'note' ? null : (
            <label>
              数值
              <input
                aria-label="数值"
                type="number"
                step="0.01"
                value={form.metric}
                onChange={(event) => setForm((prev) => ({ ...prev, metric: event.target.value }))}
              />
            </label>
          )}
          <label>
            样本量（可选）
            <input
              aria-label="样本量"
              type="number"
              min={1}
              step={1}
              value={form.sampleSize}
              onChange={(event) => setForm((prev) => ({ ...prev, sampleSize: event.target.value }))}
            />
          </label>
          <label>
            备注（可选）
            <input
              aria-label="备注"
              maxLength={500}
              value={form.note}
              placeholder="例如：读者反馈第 3 章节奏拖沓"
              onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
            />
          </label>
          {entries.length === 0 ? (
            <p className="plot-hint">还没有 reader_feedback 条目，请先在知识库录入读者反馈。</p>
          ) : null}
          <div className="plot-form-actions">
            <button type="submit" disabled={busy}>保存关联</button>
            <button type="button" disabled={busy} onClick={() => setFormOpen(false)}>取消</button>
          </div>
        </form>
      ) : null}

      {rows.length === 0 && !loading ? (
        <p className="plot-hint">还没有章节数据。</p>
      ) : (
        <table className="reader-table" aria-label="按章反馈汇总">
          <thead>
            <tr>
              <th scope="col">章节</th>
              <th scope="col">追读下滑</th>
              <th scope="col">留存</th>
              <th scope="col">弃坑</th>
              <th scope="col">情绪</th>
              <th scope="col">反馈条数</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row: ReaderChapterSummary) => (
              <tr
                key={row.chapter_id}
                className={`reader-row is-${readerChapterTone(row)}${row.chapter_id === currentChapterId ? ' is-current' : ''}`}
              >
                <th scope="row">
                  <button
                    type="button"
                    className="reader-row__title"
                    onClick={() => setSelectedChapterId(row.chapter_id)}
                  >
                    {row.title}
                  </button>
                  {row.volume_title ? <span className="reader-row__volume">{row.volume_title}</span> : null}
                </th>
                <td>{formatSignalValue('drop_rate', row.drop_rate)}</td>
                <td>{formatSignalValue('retention', row.retention)}</td>
                <td>{formatSignalValue('abandon_rate', row.abandon_rate)}</td>
                <td>{formatSignalValue('sentiment', row.sentiment)}</td>
                <td>{row.feedback_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selectedRow ? (
        <section className="reader-detail" aria-label="章节反馈详情">
          <header className="reader-detail__head">
            <h4>{selectedRow.title} 的反馈</h4>
            <button type="button" onClick={() => openForm(selectedRow.chapter_id)}>关联到本章</button>
            {onOpenChapter ? (
              <button type="button" onClick={() => onOpenChapter(selectedRow.chapter_id)}>打开章节</button>
            ) : null}
            <button type="button" onClick={() => setSelectedChapterId(null)}>收起</button>
          </header>
          {selectedLinks.length === 0 ? (
            <p className="plot-hint">本章暂无关联反馈。</p>
          ) : (
            <ul className="reader-link-list" aria-label="章节关联反馈">
              {selectedLinks.map((link) => (
                <li key={link.id} className="reader-link-item">
                  <span className="reader-link-item__entry">{entryTitle.get(link.entry_id) ?? '未知条目'}</span>
                  <span className="reader-link-item__signal">{READER_SIGNAL_LABEL[link.signal_kind]}</span>
                  {link.signal_kind === 'note' ? null : (
                    <span className="reader-link-item__value">
                      {formatSignalValue(link.signal_kind, link.metric_value)}
                    </span>
                  )}
                  {link.start_chapter_id !== selectedRow.chapter_id || link.end_chapter_id !== null ? (
                    <span className="reader-link-item__range">
                      {`${chapterTitle.get(link.start_chapter_id) ?? '未知章节'} → ${
                        link.end_chapter_id ? chapterTitle.get(link.end_chapter_id) ?? '未知章节' : ''
                      }${link.end_chapter_id ? '' : '（单章）'}`}
                    </span>
                  ) : null}
                  {link.note ? <span className="reader-link-item__note">{link.note}</span> : null}
                  <button
                    type="button"
                    className="plot-danger"
                    disabled={busy}
                    onClick={() => void removeLink(link)}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {truncatedLinks.length > 0 ? (
        <section className="reader-truncated" aria-label="失效反馈区间">
          <h4>区间失效（结束章已删除）</h4>
          <p className="plot-hint">这些关联已被跳过汇总，请重新确认结束章后恢复。</p>
          <ul className="reader-link-list">
            {truncatedLinks.map((link) => (
              <li key={link.id} className="reader-link-item is-truncated">
                <span className="reader-link-item__entry">{entryTitle.get(link.entry_id) ?? '未知条目'}</span>
                <span className="reader-link-item__signal">{READER_SIGNAL_LABEL[link.signal_kind]}</span>
                <span className="reader-link-item__range">
                  起始 {chapterTitle.get(link.start_chapter_id) ?? '未知章节'}
                </span>
                <select
                  aria-label={`重新选择结束章 ${link.id}`}
                  value={reconfirmEnd[link.id] ?? ''}
                  onChange={(event) =>
                    setReconfirmEnd((prev) => ({ ...prev, [link.id]: event.target.value }))
                  }
                >
                  <option value="">选择结束章</option>
                  {chapters.map((chapter) => (
                    <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
                  ))}
                </select>
                <button type="button" disabled={busy} onClick={() => void reconfirm(link)}>重新确认</button>
                <button type="button" className="plot-danger" disabled={busy} onClick={() => void removeLink(link)}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
