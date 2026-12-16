import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type { ReaderFeedbackLink, ReaderChapterSummary, ReaderSignalKind } from '@storyforge/contracts';
import { READER_SIGNAL_KINDS } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import type { ReaderFeedbackClient, ReaderFeedbackEntry, ReaderFeedbackEntrySource } from './reader-feedback-client';
import { readerFeedbackClient, readerFeedbackEntrySource } from './reader-feedback-client';
import {
  READER_SIGNAL_LABEL,
  coversChapter,
  formatSignalValue,
  readerErrorCode,
  readerFeedbackErrorMessage
} from './reader-feedback-shared';

// M3c-6 T23 编辑器「本章反馈」折叠区（读者反馈闭环设计 §7.3）：
// 显示本章汇总（下滑 / 留存 / 弃坑 / 情绪 / 条数）与关联条目，可快速新增单章关联。
// 默认收起；开关关闭时组件返回 null；只写 reader_feedback_links，不触发章节版本。

interface Props {
  workId: string;
  chapterId: string;
  client?: ReaderFeedbackClient;
  entrySource?: ReaderFeedbackEntrySource;
  chapterTitle?: string;
  onNotify?(message: string, kind?: 'error' | 'info'): void;
}

interface QuickForm {
  entryId: string;
  signal: ReaderSignalKind;
  metric: string;
  note: string;
}

const INITIAL_QUICK_FORM: QuickForm = {
  entryId: '',
  signal: 'drop_rate',
  metric: '',
  note: ''
};

export function PlotChapterFeedback({
  workId,
  chapterId,
  client = readerFeedbackClient,
  entrySource = readerFeedbackEntrySource,
  chapterTitle,
  onNotify
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('reader.feedback'));
  const [expanded, setExpanded] = useState(false);
  const [row, setRow] = useState<ReaderChapterSummary | null>(null);
  const [links, setLinks] = useState<ReaderFeedbackLink[]>([]);
  const [entries, setEntries] = useState<ReaderFeedbackEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [form, setForm] = useState<QuickForm>(INITIAL_QUICK_FORM);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const [summaryResult, listResult, entryList] = await Promise.all([
        client.summary(workId),
        client.list(workId),
        entrySource.list(workId)
      ]);
      const chapterIndex = new Map<string, number>();
      for (const chapter of summaryResult.chapters) chapterIndex.set(chapter.chapter_id, chapter.order);
      setRow(summaryResult.chapters.find((chapter) => chapter.chapter_id === chapterId) ?? null);
      setLinks(listResult.links.filter((link) => coversChapter(link, chapterId, chapterIndex)));
      setEntries(entryList);
    } catch (cause) {
      if (readerErrorCode(cause) === 'PLOT_READER_FEEDBACK_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(readerFeedbackErrorMessage(cause, '本章反馈加载失败'));
    } finally {
      setLoading(false);
    }
  }, [client, entrySource, workId, chapterId]);

  useEffect(() => {
    if (!enabled || !expanded) return;
    void load();
  }, [enabled, expanded, load, revision]);

  const entryTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) map.set(entry.id, entry.title);
    return map;
  }, [entries]);

  if (!enabled) return null;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    if (!form.entryId) {
      setError('请选择读者反馈条目');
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
        start_chapter_id: chapterId,
        signal_kind: form.signal,
        ...(form.signal === 'note' ? {} : { metric_value: Number(form.metric) }),
        ...(form.note.trim() ? { note: form.note.trim() } : {})
      });
      setForm(INITIAL_QUICK_FORM);
      setRevision((prev) => prev + 1);
      onNotify?.('已记录本章反馈', 'info');
    } catch (cause) {
      const message = readerFeedbackErrorMessage(cause, '记录反馈失败');
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plot-chapter-feedback" aria-label="本章反馈">
      <button
        type="button"
        className="plot-chapter-hooks__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span>本章反馈</span>
        <span className="plot-chapter-hooks__count">{row ? `${row.feedback_count} 条` : '—'}</span>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>

      {expanded ? (
        <div className="plot-chapter-feedback__body">
          {chapterTitle ? <p className="plot-hint">{chapterTitle}</p> : null}
          {loading ? <p className="plot-hint" role="status">正在加载本章反馈…</p> : null}
          {error ? <p className="plot-error" role="alert">{error}</p> : null}

          {row ? (
            <dl className="reader-metrics" aria-label="本章反馈指标">
              <div><dt>追读下滑</dt><dd>{formatSignalValue('drop_rate', row.drop_rate)}</dd></div>
              <div><dt>留存</dt><dd>{formatSignalValue('retention', row.retention)}</dd></div>
              <div><dt>弃坑</dt><dd>{formatSignalValue('abandon_rate', row.abandon_rate)}</dd></div>
              <div><dt>情绪</dt><dd>{formatSignalValue('sentiment', row.sentiment)}</dd></div>
            </dl>
          ) : null}

          {links.length === 0 && !loading ? (
            <p className="plot-hint">本章还没有关联反馈。</p>
          ) : (
            <ul className="reader-link-list" aria-label="本章关联反馈">
              {links.map((link) => (
                <li key={link.id} className={link.truncated ? 'reader-link-item is-truncated' : 'reader-link-item'}>
                  <span className="reader-link-item__entry">{entryTitle.get(link.entry_id) ?? '未知条目'}</span>
                  <span className="reader-link-item__signal">{READER_SIGNAL_LABEL[link.signal_kind]}</span>
                  {link.signal_kind === 'note' ? null : (
                    <span className="reader-link-item__value">
                      {formatSignalValue(link.signal_kind, link.metric_value)}
                    </span>
                  )}
                  {link.note ? <span className="reader-link-item__note">{link.note}</span> : null}
                  {link.truncated ? <span className="reader-link-item__range">区间失效，待重新确认</span> : null}
                </li>
              ))}
            </ul>
          )}

          {entries.length === 0 ? (
            <p className="plot-hint">还没有 reader_feedback 条目，请先在知识库录入读者反馈。</p>
          ) : (
            <form className="plot-form fact-event-create" onSubmit={(event) => void submit(event)}>
              <label>
                反馈条目
                <select
                  aria-label="本章反馈条目"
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
                  aria-label="本章反馈信号"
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
              {form.signal === 'note' ? null : (
                <label>
                  数值
                  <input
                    aria-label="本章反馈数值"
                    type="number"
                    step="0.01"
                    value={form.metric}
                    onChange={(event) => setForm((prev) => ({ ...prev, metric: event.target.value }))}
                  />
                </label>
              )}
              <label>
                备注（可选）
                <input
                  aria-label="本章反馈备注"
                  maxLength={500}
                  value={form.note}
                  onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
                />
              </label>
              <div className="plot-form-actions">
                <button type="submit" disabled={busy || !form.entryId}>记录反馈</button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </section>
  );
}
