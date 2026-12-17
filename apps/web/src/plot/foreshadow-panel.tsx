import { useCallback, useEffect, useState, type FormEvent, type JSX } from 'react';
import type { Foreshadow, ForeshadowListQuery } from '@storyforge/contracts';
import { FORESHADOW_LIMIT } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { foreshadowClient, type ForeshadowClient } from './foreshadow-client';

// W25a F1 §2.8 伏笔面板（设计 §2.4）：
// - 剧情面板「伏笔」页签：列表 + 状态徽标 + 逾期文字「已逾期 N 章」；
// - 新建 / 强化 / 回收 / 放弃 / 删除（仅已放弃）；
// - 500 条硬上限：达到上限时按钮禁用并提示先清理旧伏笔。

const STATUS_LABEL: Record<Foreshadow['status'], string> = {
  planted: '未回收',
  reinforced: '已强化',
  paid_off: '已回收',
  abandoned: '已放弃'
};
const IMPORTANCE_LABEL: Record<Foreshadow['importance'], string> = {
  P0: '核心',
  P1: '重要',
  P2: '次要'
};

interface Props {
  workId: string;
  client?: ForeshadowClient;
  chapters?: ReadonlyArray<{ id: string; title: string }>;
  currentChapterId?: string | undefined;
  /** 从节点检查器「标记伏笔」进入时带上节点 */
  nodeId?: string | undefined;
  onNotice?: ((message: string) => void) | undefined;
}

export function ForeshadowPanel({
  workId,
  client = foreshadowClient,
  chapters = [],
  currentChapterId,
  nodeId,
  onNotice
}: Props): JSX.Element {
  const [items, setItems] = useState<Foreshadow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<ForeshadowListQuery['status'] | ''>('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [title, setTitle] = useState('');
  const [importance, setImportance] = useState<Foreshadow['importance']>('P1');
  const [payoffChapterId, setPayoffChapterId] = useState('');
  const [abandonNote, setAbandonNote] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const query: ForeshadowListQuery = {};
      if (status) query.status = status;
      if (overdueOnly) query.overdue = 'true';
      const result = await client.list(workId, query);
      setItems(result.foreshadows);
      setTotal(result.total);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '伏笔加载失败');
    } finally {
      setLoading(false);
    }
  }, [client, workId, status, overdueOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const reachedLimit = total >= FORESHADOW_LIMIT;

  async function handleCreate(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!title.trim()) return;
    setError('');
    try {
      const result = await client.create(workId, {
        title: title.trim(),
        importance,
        ...(currentChapterId ? { chapter_id: currentChapterId } : {}),
        ...(nodeId ? { node_id: nodeId } : {}),
        ...(payoffChapterId ? { expected_payoff_chapter_id: payoffChapterId } : {})
      });
      setTitle('');
      onNotice?.(`已标记伏笔「${result.foreshadow.title}」`);
      await load();
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code === 'FORESHADOW_LIMIT'
          ? `已达 ${FORESHADOW_LIMIT} 条上限，请先回收或放弃旧伏笔`
          : cause instanceof Error
            ? cause.message
            : '标记伏笔失败'
      );
    }
  }

  async function addEvent(id: string, kind: 'reinforced' | 'paid_off' | 'abandoned'): Promise<void> {
    setError('');
    try {
      await client.addEvent(workId, id, {
        kind,
        ...(kind === 'paid_off' && payoffChapterId ? { chapter_id: payoffChapterId } : {}),
        ...(kind === 'abandoned' ? { note: abandonNote.trim() || '放弃' } : {})
      });
      if (kind === 'abandoned') setAbandonNote('');
      await load();
      onNotice?.(kind === 'paid_off' ? '已标记回收' : kind === 'abandoned' ? '已放弃伏笔' : '已追加强化');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '伏笔更新失败');
    }
  }

  async function remove(id: string): Promise<void> {
    setError('');
    try {
      await client.remove(workId, id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除失败');
    }
  }

  return (
    <section className="plot-foreshadow-panel" aria-label="伏笔台账">
      <header className="plot-panel-header">
        <h2>伏笔台账</h2>
        <span className="plot-hint">
          {total} / {FORESHADOW_LIMIT}
        </span>
      </header>
      {reachedLimit ? (
        <p className="plot-notice" role="status">
          已达到 {FORESHADOW_LIMIT} 条上限：请先回收或放弃旧伏笔再新增。
        </p>
      ) : null}

      <form className="plot-foreshadow-form" onSubmit={handleCreate}>
        <label>
          伏笔名
          <input
            aria-label="伏笔名"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          重要度
          <select
            aria-label="伏笔重要度"
            value={importance}
            onChange={(event) => setImportance(event.target.value as Foreshadow['importance'])}
          >
            {(Object.keys(IMPORTANCE_LABEL) as Array<Foreshadow['importance']>).map((key) => (
              <option key={key} value={key}>
                {IMPORTANCE_LABEL[key]}
              </option>
            ))}
          </select>
        </label>
        <label>
          计划回收章
          <select
            aria-label="计划回收章"
            value={payoffChapterId}
            onChange={(event) => setPayoffChapterId(event.target.value)}
          >
            <option value="">暂不指定</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={reachedLimit || !title.trim()}>
          标记伏笔
        </button>
      </form>

      <div className="plot-foreshadow-filters" aria-label="伏笔筛选">
        <label>
          状态
          <select
            aria-label="按状态筛选"
            value={status}
            onChange={(event) => setStatus(event.target.value as ForeshadowListQuery['status'] | '')}
          >
            <option value="">全部</option>
            {Object.entries(STATUS_LABEL).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={(event) => setOverdueOnly(event.target.checked)}
          />
          只看逾期
        </label>
      </div>

      {loading ? <p className="plot-hint" role="status">正在加载伏笔…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}
      {!loading && items.length === 0 ? (
        <p className="plot-hint">还没有伏笔。写下一个要回收的线索。</p>
      ) : null}

      <ul className="plot-foreshadow-list">
        {items.map((item) => (
          <li key={item.id} className="plot-foreshadow-item" data-status={item.status}>
            <div className="plot-foreshadow-title">
              <strong>{item.title}</strong>
              <span className="plot-foreshadow-badge">{STATUS_LABEL[item.status]}</span>
              <span className="plot-foreshadow-badge">{IMPORTANCE_LABEL[item.importance]}</span>
              {item.overdue ? (
                <span className="plot-foreshadow-overdue">已逾期 {item.overdue_chapters} 章</span>
              ) : null}
            </div>
            {item.expected_payoff_chapter_title ? (
              <p className="plot-hint">计划回收：{item.expected_payoff_chapter_title}</p>
            ) : null}
            <div className="plot-foreshadow-actions">
              {item.status !== 'paid_off' && item.status !== 'abandoned' ? (
                <>
                  <button type="button" onClick={() => void addEvent(item.id, 'reinforced')}>
                    追加强化
                  </button>
                  <button type="button" onClick={() => void addEvent(item.id, 'paid_off')}>
                    标记回收
                  </button>
                  <input
                    aria-label={`放弃说明 ${item.title}`}
                    placeholder="放弃说明"
                    value={abandonNote}
                    maxLength={300}
                    onChange={(event) => setAbandonNote(event.target.value)}
                  />
                  <button type="button" onClick={() => void addEvent(item.id, 'abandoned')}>
                    放弃
                  </button>
                </>
              ) : null}
              {item.status === 'abandoned' ? (
                <button type="button" onClick={() => void remove(item.id)}>
                  删除
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
