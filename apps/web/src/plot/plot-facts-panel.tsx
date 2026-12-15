import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type {
  PlotFact,
  PlotFactCheckupIssue,
  PlotFactEvent,
  PlotFactMatrix,
  PlotFactOverview,
  PlotFactStatus
} from '@storyforge/contracts';
import { PLOT_FACT_LIMIT } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import type { PlotFactsClient } from './plot-facts-client';
import { plotFactsClient } from './plot-facts-client';
import {
  FACT_EVENT_TYPE_ABBR,
  FACT_ISSUE_LABEL,
  FACT_SEVERITY_LABEL,
  FACT_STATUS_LABEL,
  KNOWLEDGE_STATE_LABEL,
  eventTypeLabel
} from './plot-facts-shared';

// M3c-6 T08 作品级「信息差」视图（设计 §7.1–§7.5）：
//   事实册（列表 + 搜索 + 状态筛选 + 新建 + 归档） / 事实详情（时间轴 + 矩阵） / 地图（事实 × 章节）。
// 只读接口 + 事实登记写入；绝不调用 writer/saveChange（完成标准：不触发章节版本，I-01）。
// 地图单元格展示「读者是否已知 + 事件标记」，行尾给出知情角色数与体检标记：
// 角色维度按章展开需要逐章矩阵，成本随章数线性上升，故收敛为「行级计数 + 详情矩阵」两处呈现（见 §7.5）。

export interface FactChapterOption {
  id: string;
  title: string;
  volumeTitle?: string;
}

interface Props {
  workId: string;
  client?: PlotFactsClient;
  /** 章节选项，按「卷序 → 章序」排列（地图列顺序与跳章都用它） */
  chapters: ReadonlyArray<FactChapterOption>;
  /** 当前编辑章节（矩阵默认章、地图高亮列） */
  currentChapterId?: string;
  onOpenChapter(chapterId: string): void;
  onNotify?(message: string, kind?: 'error' | 'info'): void;
}

type View = 'ledger' | 'map';

const MAP_DEFAULT_CHAPTERS = 30;

const SEVERITY_ORDER: Record<string, number> = { error: 0, warning: 1, info: 2 };

export function PlotFactsPanel({
  workId,
  client = plotFactsClient,
  chapters,
  currentChapterId,
  onOpenChapter,
  onNotify
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.infoGap'));
  const [view, setView] = useState<View>('ledger');
  const [facts, setFacts] = useState<PlotFact[]>([]);
  const [overview, setOverview] = useState<PlotFactOverview[]>([]);
  const [issues, setIssues] = useState<PlotFactCheckupIssue[]>([]);
  const [summary, setSummary] = useState<{ total: number; errors: number; warnings: number; infos: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<PlotFactStatus | ''>('');
  const [selectedFactId, setSelectedFactId] = useState<string | null>(null);
  const [events, setEvents] = useState<PlotFactEvent[]>([]);
  const [matrix, setMatrix] = useState<PlotFactMatrix | null>(null);
  const [matrixChapterId, setMatrixChapterId] = useState<string>(currentChapterId ?? '');
  const [showAllChapters, setShowAllChapters] = useState(false);

  const [formTitle, setFormTitle] = useState('');
  const [formSummary, setFormSummary] = useState('');
  const [formRevealChapterId, setFormRevealChapterId] = useState('');

  const chapterTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const chapter of chapters) map.set(chapter.id, chapter.title);
    return map;
  }, [chapters]);

  const chapterIndex = useMemo(() => {
    const map = new Map<string, number>();
    chapters.forEach((chapter, index) => map.set(chapter.id, index));
    return map;
  }, [chapters]);

  const overviewByFact = useMemo(() => {
    const map = new Map<string, PlotFactOverview>();
    for (const item of overview) map.set(item.fact_id, item);
    return map;
  }, [overview]);

  const issueCodesByFact = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const issue of issues) {
      const list = map.get(issue.fact_id) ?? [];
      if (!list.includes(issue.code)) list.push(issue.code);
      map.set(issue.fact_id, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  }, [issues]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const [listResult, overviewResult, checkupResult] = await Promise.all([
        client.listFacts(workId, statusFilter ? { status: statusFilter } : undefined),
        client.overview(workId),
        client.checkup(workId)
      ]);
      setFacts(listResult.facts);
      setOverview(overviewResult.overview);
      setIssues(checkupResult.issues);
      setSummary(checkupResult.summary);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PLOT_INFO_GAP_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : '信息差加载失败');
    } finally {
      setLoading(false);
    }
  }, [client, workId, statusFilter]);

  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [enabled, load]);

  const loadDetail = useCallback(
    async (factId: string): Promise<void> => {
      setError('');
      try {
        const [eventsResult, matrixResult] = await Promise.all([
          client.listEvents(workId, factId),
          matrixChapterId ? client.getMatrix(workId, matrixChapterId) : Promise.resolve({ matrix: [] })
        ]);
        setEvents(
          [...eventsResult.events].sort(
            (a, b) =>
              (chapterIndex.get(a.chapter_id) ?? Number.MAX_SAFE_INTEGER) -
                (chapterIndex.get(b.chapter_id) ?? Number.MAX_SAFE_INTEGER) ||
              a.created_at.localeCompare(b.created_at)
          )
        );
        setMatrix(matrixResult.matrix.find((item) => item.fact_id === factId) ?? null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '事实详情加载失败');
      }
    },
    [client, workId, matrixChapterId, chapterIndex]
  );

  useEffect(() => {
    if (!selectedFactId) {
      setEvents([]);
      setMatrix(null);
      return;
    }
    void loadDetail(selectedFactId);
  }, [selectedFactId, loadDetail]);

  if (!enabled) return null;

  const visibleFacts = facts.filter((fact) => {
    if (!keyword.trim()) return true;
    const needle = keyword.trim().toLowerCase();
    return fact.title.toLowerCase().includes(needle) || fact.summary.toLowerCase().includes(needle);
  });

  const selectedFact = selectedFactId ? facts.find((fact) => fact.id === selectedFactId) ?? null : null;
  const activeFacts = facts.filter((fact) => fact.status === 'active');
  const atLimit = activeFacts.length >= PLOT_FACT_LIMIT;

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.createFact(workId, {
        title: formTitle.trim(),
        ...(formSummary.trim() ? { summary: formSummary.trim() } : {}),
        ...(formRevealChapterId ? { planned_reveal_chapter_id: formRevealChapterId } : {})
      });
      setFormTitle('');
      setFormSummary('');
      setFormRevealChapterId('');
      setSelectedFactId(result.fact.id);
      onNotify?.('已登记事实', 'info');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '登记失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function archive(fact: PlotFact): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.archiveFact(workId, fact.id);
      onNotify?.('已归档事实', 'info');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '归档失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeEvent(fact: PlotFact, event: PlotFactEvent): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.removeEvent(workId, fact.id, event.id);
      onNotify?.('已删除事件', 'info');
      await loadDetail(fact.id);
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '删除事件失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  // ── 地图：默认最近 30 章，可切全量（设计 §7.5） ──
  const mapChapters = showAllChapters
    ? chapters
    : chapters.slice(Math.max(0, chapters.length - MAP_DEFAULT_CHAPTERS));

  function readerKnownAt(item: PlotFactOverview | undefined, chapterId: string): boolean {
    if (!item?.reader_learn_chapter_id) return false;
    const learnIndex = chapterIndex.get(item.reader_learn_chapter_id);
    const cellIndex = chapterIndex.get(chapterId);
    if (learnIndex === undefined || cellIndex === undefined) return false;
    return cellIndex >= learnIndex;
  }

  const sortedIssues = [...issues].sort(
    (a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || a.code.localeCompare(b.code)
  );

  return (
    <section className="plot-facts-panel" aria-label="信息差">
      <h3>读者信息差</h3>
      <p className="plot-hint">登记关键事实与知情事件，检查「谁在什么时候知道」。事实与事件独立于正文，不触发章节版本。</p>

      {/* 体检汇总（设计 §7.4） */}
      {summary ? (
        <div className="hook-checkup" aria-label="信息差体检">
          <span className="hook-checkup__count is-error">错误 {summary.errors}</span>
          <span className="hook-checkup__count is-warning">警告 {summary.warnings}</span>
          <span className="hook-checkup__count is-info">提示 {summary.infos}</span>
          {summary.total === 0 ? <span className="hook-checkup__ok">无问题</span> : null}
        </div>
      ) : null}
      {sortedIssues.length > 0 ? (
        <ul className="hook-checkup-issues" aria-label="体检问题">
          {sortedIssues.slice(0, 20).map((issue) => (
            <li key={`${issue.code}-${issue.fact_id}-${issue.chapter_id ?? ''}-${issue.character_id ?? ''}`}
              className={`is-${issue.severity}`}>
              <span className="hook-issue-severity">{FACT_SEVERITY_LABEL[issue.severity]}</span>
              <span className="hook-issue-code">{issue.code}</span>
              <span className="hook-issue-message">
                {FACT_ISSUE_LABEL[issue.code] ? `${FACT_ISSUE_LABEL[issue.code]}：` : ''}{issue.message}
              </span>
              <button type="button" className="hook-issue-jump" onClick={() => setSelectedFactId(issue.fact_id)}>
                看事实
              </button>
              {issue.chapter_id ? (
                <button type="button" className="hook-issue-jump" onClick={() => onOpenChapter(issue.chapter_id!)}>
                  跳章
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {/* 视图切换 */}
      <div className="plot-facts-views" role="group" aria-label="信息差视图">
        <button type="button" aria-pressed={view === 'ledger'} onClick={() => setView('ledger')}>事实册</button>
        <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}>地图</button>
      </div>

      {loading ? <p className="plot-hint" role="status">正在加载信息差…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}

      {view === 'ledger' ? (
        <>
          <div className="plot-form hook-filters" role="group" aria-label="事实过滤">
            <label>
              搜索
              <input
                value={keyword}
                maxLength={100}
                placeholder="标题或摘要"
                onChange={(event) => setKeyword(event.target.value)}
              />
            </label>
            <label>
              状态
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value as PlotFactStatus | '')}
              >
                <option value="">全部</option>
                {(Object.keys(FACT_STATUS_LABEL) as PlotFactStatus[]).map((status) => (
                  <option key={status} value={status}>{FACT_STATUS_LABEL[status]}</option>
                ))}
              </select>
            </label>
          </div>

          <form className="plot-form fact-create" onSubmit={(event) => void create(event)}>
            <label>
              事实标题
              <input
                value={formTitle}
                maxLength={100}
                required
                placeholder="例如：林远的父亲是反派"
                onChange={(event) => setFormTitle(event.target.value)}
              />
            </label>
            <label>
              摘要（可选）
              <input
                value={formSummary}
                maxLength={500}
                placeholder="写清「谁知道什么」"
                onChange={(event) => setFormSummary(event.target.value)}
              />
            </label>
            <label>
              计划揭示章节（可选）
              <select value={formRevealChapterId} onChange={(event) => setFormRevealChapterId(event.target.value)}>
                <option value="">暂不指定</option>
                {chapters.map((chapter) => (
                  <option key={chapter.id} value={chapter.id}>
                    {chapter.volumeTitle ? `${chapter.volumeTitle} · ${chapter.title}` : chapter.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="plot-form-actions">
              <button type="submit" disabled={busy || atLimit || formTitle.trim() === ''}>登记事实</button>
              <span className="plot-hint">{activeFacts.length}/{PLOT_FACT_LIMIT}</span>
            </div>
            {atLimit ? <p className="plot-hint">已达 {PLOT_FACT_LIMIT} 条上限，归档不再使用的事实后可继续登记。</p> : null}
          </form>

          {visibleFacts.length === 0 && !loading ? (
            <p className="plot-hint">暂无事实。先登记一条「谁知道什么」，再到章节侧栏记录获知与使用。</p>
          ) : null}

          <ul className="fact-list" aria-label="事实列表">
            {visibleFacts.map((fact) => {
              const item = overviewByFact.get(fact.id);
              const codes = issueCodesByFact.get(fact.id) ?? [];
              return (
                <li key={fact.id} className={`fact-item is-${fact.status}${fact.id === selectedFactId ? ' is-selected' : ''}`}>
                  <button type="button" className="fact-item__head" onClick={() => setSelectedFactId(fact.id)}>
                    <span className="fact-item__title">{fact.title}</span>
                    <span className="fact-item__meta">
                      读者{item && item.reader_learn_chapter_id ? '已知' : '未知'}
                      {item ? ` · 知情角色 ${item.known_character_ids.length}` : ''}
                      {fact.planned_reveal_chapter_id
                        ? ` · 计划「${chapterTitle.get(fact.planned_reveal_chapter_id) ?? '未知章节'}」`
                        : ''}
                    </span>
                    <span className="fact-item__status">{FACT_STATUS_LABEL[fact.status]}</span>
                  </button>
                  {codes.length > 0 ? (
                    <span className="fact-item__issues">
                      {codes.map((code) => (
                        <span key={code} className="fact-issue-tag" title={FACT_ISSUE_LABEL[code]}>{code}</span>
                      ))}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {selectedFact ? (
            <section className="fact-detail" aria-label="事实详情">
              <header className="fact-detail__head">
                <h4>{selectedFact.title}</h4>
                <span className="fact-item__status">{FACT_STATUS_LABEL[selectedFact.status]}</span>
              </header>
              {selectedFact.summary ? <p className="plot-hint">{selectedFact.summary}</p> : null}

              <h5>事件时间轴</h5>
              {events.length === 0 ? (
                <p className="plot-hint">暂无事件，可在章节编辑器的「本章信息差」里记录。</p>
              ) : (
                <ul className="fact-events" aria-label="事件时间轴">
                  {events.map((event) => (
                    <li key={event.id} className={`fact-event is-${event.event_type}`}>
                      <span className="fact-event__chapter">{chapterTitle.get(event.chapter_id) ?? '未知章节'}</span>
                      <span className="fact-event__type">{eventTypeLabel(event.event_type)}</span>
                      {event.character_id ? (
                        <span className="fact-event__character">
                          {matrix?.characters.find((character) => character.character_id === event.character_id)?.name
                            ?? event.character_id.slice(0, 8)}
                        </span>
                      ) : null}
                      {event.note ? <span className="fact-event__note">{event.note}</span> : null}
                      <button
                        type="button"
                        className="plot-danger"
                        disabled={busy}
                        onClick={() => void removeEvent(selectedFact, event)}
                      >
                        删除
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <h5>知情矩阵</h5>
              <label className="fact-matrix__picker">
                截至章节
                <select value={matrixChapterId} onChange={(event) => setMatrixChapterId(event.target.value)}>
                  <option value="">未选择</option>
                  {chapters.map((chapter) => (
                    <option key={chapter.id} value={chapter.id}>
                      {chapter.volumeTitle ? `${chapter.volumeTitle} · ${chapter.title}` : chapter.title}
                    </option>
                  ))}
                </select>
              </label>
              {matrix ? (
                <table className="fact-matrix" aria-label="知情矩阵">
                  <tbody>
                    <tr>
                      <th scope="row">读者</th>
                      <td>{matrix.reader_knows ? KNOWLEDGE_STATE_LABEL.knows : KNOWLEDGE_STATE_LABEL.unaware}</td>
                    </tr>
                    {matrix.characters.map((character) => (
                      <tr key={character.character_id}>
                        <th scope="row">{character.name}</th>
                        <td className={`is-${character.state}`}>{KNOWLEDGE_STATE_LABEL[character.state]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="plot-hint">选择章节后显示该章之前的知情状态。</p>
              )}
              {matrix && matrix.characters.length === 0 ? (
                <p className="plot-hint">该章之前没有角色事件；默认只列有事件的角色。</p>
              ) : null}

              {selectedFact.status === 'active' ? (
                <div className="plot-form-actions">
                  <button type="button" className="plot-danger" disabled={busy} onClick={() => void archive(selectedFact)}>
                    归档事实
                  </button>
                </div>
              ) : null}
            </section>
          ) : null}
        </>
      ) : (
        <section className="fact-map" aria-label="信息差地图">
          <div className="fact-map__toolbar">
            <span className="plot-hint">
              行是事实、列是章节；● 读者已知、◇ 计划揭示。默认最近 {MAP_DEFAULT_CHAPTERS} 章。
            </span>
            <button type="button" onClick={() => setShowAllChapters((prev) => !prev)}>
              {showAllChapters ? `只看最近 ${MAP_DEFAULT_CHAPTERS} 章` : '显示全部章节'}
            </button>
          </div>
          {activeFacts.length === 0 ? (
            <p className="plot-hint">暂无启用的事实，先到事实册登记。</p>
          ) : (
            <div className="fact-map__scroll">
              <table className="fact-map__table">
                <thead>
                  <tr>
                    <th scope="col">事实</th>
                    {mapChapters.map((chapter) => (
                      <th key={chapter.id} scope="col" className={chapter.id === currentChapterId ? 'is-current' : undefined}>
                        {chapter.title}
                      </th>
                    ))}
                    <th scope="col">知情角色</th>
                  </tr>
                </thead>
                <tbody>
                  {activeFacts.map((fact) => {
                    const item = overviewByFact.get(fact.id);
                    const codes = issueCodesByFact.get(fact.id) ?? [];
                    return (
                      <tr key={fact.id}>
                        <th scope="row">
                          <button type="button" className="fact-map__label" onClick={() => setSelectedFactId(fact.id)}>
                            {fact.title}
                          </button>
                          {codes.map((code) => (
                            <span key={code} className="fact-issue-tag" title={FACT_ISSUE_LABEL[code]}>{code}</span>
                          ))}
                        </th>
                        {mapChapters.map((chapter) => {
                          const known = readerKnownAt(item, chapter.id);
                          const planned = fact.planned_reveal_chapter_id === chapter.id;
                          const learned = item?.reader_learn_chapter_id === chapter.id;
                          return (
                            <td
                              key={chapter.id}
                              className={`fact-map__cell${chapter.id === currentChapterId ? ' is-current' : ''}`}
                              title={known ? `${chapter.title}：读者已知` : `${chapter.title}：读者未知`}
                              onClick={() => setSelectedFactId(fact.id)}
                            >
                              <span aria-hidden="true">{planned ? '◇' : known ? '●' : '·'}</span>
                              <span className="fact-map__sr">{known ? '已知' : '未知'}</span>
                              {learned ? <span className="fact-map__learn" aria-label="读者在此章获知">知</span> : null}
                            </td>
                          );
                        })}
                        <td>{item ? item.known_character_ids.length : 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="plot-hint">事件类型：{Object.entries(FACT_EVENT_TYPE_ABBR).map(([type, abbr]) => `${abbr}=${eventTypeLabel(type)}`).join('、')}</p>
        </section>
      )}
    </section>
  );
}
