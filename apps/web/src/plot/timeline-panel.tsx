import { useCallback, useEffect, useState, type JSX } from 'react';
import type { TimelineItem, TimelineKind, TimelineResponse } from '@storyforge/contracts';
import { TIMELINE_KINDS, TIMELINE_UNDATED_LIMIT } from '@storyforge/contracts';
import { timelineClient, type TimelineClient } from './timeline-client';

// W25a F2 §2.9 时间线视图（设计 §3.4）：纵向只读列表，按章序展开；
// 过滤章节区间 / 类型 / 角色；点击条目跳到章节或节点；不提供拖拽与编辑。

const KIND_LABEL: Record<TimelineKind, string> = {
  chapter: '章节',
  node: '节点',
  relation: '关系',
  foreshadow: '伏笔'
};

interface Props {
  workId: string;
  client?: TimelineClient;
  chapters?: ReadonlyArray<{ id: string; title: string }>;
  onOpenChapter?: ((chapterId: string) => void) | undefined;
  onFocusNode?: ((nodeId: string) => void) | undefined;
}

export function TimelinePanel({
  workId,
  client = timelineClient,
  chapters = [],
  onOpenChapter,
  onFocusNode
}: Props): JSX.Element {
  const [result, setResult] = useState<TimelineResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kinds, setKinds] = useState<TimelineKind[]>([...TIMELINE_KINDS]);
  const [fromChapter, setFromChapter] = useState('');
  const [toChapter, setToChapter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setResult(
        await client.get(workId, {
          ...(fromChapter ? { fromChapter } : {}),
          ...(toChapter ? { toChapter } : {}),
          ...(kinds.length > 0 && kinds.length < TIMELINE_KINDS.length ? { kinds: kinds.join(',') } : {})
        })
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '时间线加载失败');
    } finally {
      setLoading(false);
    }
  }, [client, workId, fromChapter, toChapter, kinds]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggleKind(kind: TimelineKind): void {
    setKinds((prev) => (prev.includes(kind) ? prev.filter((item) => item !== kind) : [...prev, kind]));
  }

  function openItem(item: TimelineItem): void {
    if (item.kind === 'node' && item.jump.node_id && onFocusNode) {
      onFocusNode(item.jump.node_id);
      return;
    }
    const chapterId = item.jump.chapter_id ?? item.chapter_id;
    if (chapterId && onOpenChapter) onOpenChapter(chapterId);
  }

  const chaptersById = new Map((result?.chapters ?? []).map((chapter) => [chapter.id, chapter]));

  return (
    <section className="plot-timeline-panel" aria-label="时间线">
      <header className="plot-panel-header">
        <h2>故事时间线</h2>
        <span className="plot-hint">只读：按章序展开，编辑回章节或节点。</span>
      </header>

      <div className="plot-timeline-filters" aria-label="时间线过滤">
        <label>
          起始章
          <select aria-label="起始章" value={fromChapter} onChange={(event) => setFromChapter(event.target.value)}>
            <option value="">不限</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          结束章
          <select aria-label="结束章" value={toChapter} onChange={(event) => setToChapter(event.target.value)}>
            <option value="">不限</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="plot-timeline-kinds">
          <legend>类型</legend>
          {TIMELINE_KINDS.map((kind) => (
            <label key={kind}>
              <input type="checkbox" checked={kinds.includes(kind)} onChange={() => toggleKind(kind)} />
              {KIND_LABEL[kind]}
            </label>
          ))}
        </fieldset>
      </div>

      {loading ? <p className="plot-hint" role="status">正在加载时间线…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {result && result.items.length === 0 && !loading ? (
        <p className="plot-hint">这个区间还没有可展示的条目。</p>
      ) : null}

      <ol className="plot-timeline-list">
        {(result?.items ?? []).map((item) => {
          const chapter = item.chapter_id ? chaptersById.get(item.chapter_id) : undefined;
          return (
            <li key={`${item.kind}-${item.id}`} className="plot-timeline-item" data-kind={item.kind}>
              <button type="button" onClick={() => openItem(item)}>
                <span className="plot-timeline-position">
                  {chapter ? `第 ${chapter.position + 1} 章 · ${chapter.title}` : item.position !== null ? `章序 ${item.position + 1}` : '未定位'}
                </span>
                <span className="plot-timeline-kind">{KIND_LABEL[item.kind]}</span>
                <strong>{item.title}</strong>
                {item.summary ? <span className="plot-timeline-summary">{item.summary}</span> : null}
                {item.time_point ? <span className="plot-hint">时间标签：{item.time_point}</span> : null}
                {item.actors.length > 0 ? <span className="plot-hint">角色：{item.actors.join('、')}</span> : null}
              </button>
            </li>
          );
        })}
      </ol>

      {result && result.undated_total > 0 ? (
        <section aria-label="未定位条目" className="plot-timeline-undated">
          <h3>未定位</h3>
          {result.undated_total > TIMELINE_UNDATED_LIMIT ? (
            <p className="plot-hint">
              共 {result.undated_total} 条，只展示前 {TIMELINE_UNDATED_LIMIT} 条；请收窄章节区间或补锚点。
            </p>
          ) : null}
          <ul>
            {result.undated.map((item) => (
              <li key={`${item.kind}-${item.id}`}>
                <button type="button" onClick={() => openItem(item)}>
                  <span className="plot-timeline-kind">{KIND_LABEL[item.kind]}</span>
                  {item.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
