import { useEffect, useMemo, useState, type JSX } from 'react';
import type { ChapterHook, ChapterHookStatus, ChapterHookType } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import type { PlotHooksClient } from './plot-hooks-client';
import { plotHooksClient } from './plot-hooks-client';
import {
  HOOK_SEVERITY_LABEL,
  HOOK_STATUS_LABEL,
  HOOK_TYPE_ABBR,
  HOOK_TYPE_LABEL,
  HookBadge,
  strengthLabel
} from './plot-hooks-shared';

// M3c-6 T03 作品级「钩子」视图（技术方案 §6.3）：按卷章列出 + 状态/类型/强度过滤 + 体检问题数 + 点击问题跳章节。
// 放右侧面板；PLOT_HOOKS 关闭时优雅降级（不渲染，catch 不崩）。

export interface ChapterOption {
  id: string;
  title: string;
  volumeTitle?: string | undefined;
}

interface Props {
  workId: string;
  client?: PlotHooksClient;
  /** 章节 id → 标题映射（跳章与展示用，来自 tree.chapters） */
  chapters: ReadonlyMap<string, string> | Record<string, string>;
  /** 点击体检问题跳转到章节 */
  onOpenChapter(chapterId: string): void;
}

function toMap(chapters: ReadonlyMap<string, string> | Record<string, string>): Map<string, string> {
  return chapters instanceof Map ? new Map(chapters) : new Map(Object.entries(chapters));
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function PlotHooksPanel({
  workId,
  client = plotHooksClient,
  chapters,
  onOpenChapter
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.hooks'));
  const [hooks, setHooks] = useState<ChapterHook[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [filterStatus, setFilterStatus] = useState<ChapterHookStatus | ''>('');
  const [filterType, setFilterType] = useState<ChapterHookType | ''>('');
  const [filterStrength, setFilterStrength] = useState<number | ''>('');
  const [checkup, setCheckup] = useState<{ total: number; errors: number; warnings: number; infos: number } | null>(null);
  const [checkupIssues, setCheckupIssues] = useState<Array<{
    code: string;
    severity: 'error' | 'warning' | 'info';
    chapter_id: string | null;
    hook_id: string | null;
    message: string;
  }>>([]);

  const titleMap = useMemo(() => toMap(chapters), [chapters]);

  async function load(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const [listResult, checkupResult] = await Promise.all([
        client.listWorkHooks(workId),
        client.checkupWorkHooks(workId)
      ]);
      setHooks(listResult.hooks);
      setCheckup(checkupResult.summary);
      setCheckupIssues(checkupResult.issues);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PLOT_HOOKS_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : '钩子加载失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!enabled) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, workId, client]);

  if (!enabled) return null;

  const filtered = hooks.filter((hook) =>
    (filterStatus === '' || hook.status === filterStatus) &&
    (filterType === '' || hook.hook_type === filterType) &&
    (filterStrength === '' || hook.strength === filterStrength)
  );

  // 按章序分组展示：先按章节 id 聚合，保持 tree 章节顺序（chapters Map 插入序）
  const grouped = useMemo(() => {
    const groups = new Map<string, ChapterHook[]>();
    for (const hook of filtered) {
      const list = groups.get(hook.chapter_id) ?? [];
      list.push(hook);
      groups.set(hook.chapter_id, list);
    }
    // 按 titleMap 的插入顺序排序章节 id；未知章节（无标题）排最后
    const order = new Map<string, number>();
    let index = 0;
    for (const id of titleMap.keys()) order.set(id, index++);
    return Array.from(groups.entries()).sort((a, b) => {
      const oa = order.get(a[0]) ?? Number.MAX_SAFE_INTEGER;
      const ob = order.get(b[0]) ?? Number.MAX_SAFE_INTEGER;
      return oa === ob ? a[0].localeCompare(b[0]) : oa - ob;
    });
  }, [filtered, titleMap]);

  return (
    <section className="plot-hooks-panel" aria-label="章末钩子">
      <h3>章末钩子</h3>
      <p className="plot-hint">按卷章列出钩子台账；体检问题可点击跳转对应章节。</p>

      {/* 体检汇总（顶部） */}
      {checkup ? (
        <div className="hook-checkup" aria-label="钩子体检">
          <span className={`hook-checkup__count is-error`}>错误 {checkup.errors}</span>
          <span className={`hook-checkup__count is-warning`}>警告 {checkup.warnings}</span>
          <span className={`hook-checkup__count is-info`}>提示 {checkup.infos}</span>
          {checkup.total === 0 ? <span className="hook-checkup__ok">无问题</span> : null}
        </div>
      ) : null}
      {checkupIssues.length > 0 ? (
        <ul className="hook-checkup-issues" aria-label="体检问题">
          {checkupIssues.map((issue) => (
            <li key={`${issue.code}-${issue.hook_id ?? issue.chapter_id ?? ''}`} className={`is-${issue.severity}`}>
              <span className="hook-issue-severity">{HOOK_SEVERITY_LABEL[issue.severity]}</span>
              <span className="hook-issue-code">{issue.code}</span>
              <span className="hook-issue-message">{issue.message}</span>
              {issue.chapter_id ? (
                <button type="button" className="hook-issue-jump" onClick={() => onOpenChapter(issue.chapter_id!)}>
                  跳章
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {/* 过滤条 */}
      <div className="plot-form hook-filters" role="group" aria-label="钩子过滤">
        <label>
          状态
          <select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as ChapterHookStatus | '')}>
            <option value="">全部</option>
            {(Object.keys(HOOK_STATUS_LABEL) as ChapterHookStatus[]).map((status) => (
              <option key={status} value={status}>{HOOK_STATUS_LABEL[status]}</option>
            ))}
          </select>
        </label>
        <label>
          类型
          <select value={filterType} onChange={(event) => setFilterType(event.target.value as ChapterHookType | '')}>
            <option value="">全部</option>
            {(Object.keys(HOOK_TYPE_LABEL) as ChapterHookType[]).map((type) => (
              <option key={type} value={type}>{HOOK_TYPE_LABEL[type]}</option>
            ))}
          </select>
        </label>
        <label>
          强度
          <select
            value={filterStrength}
            onChange={(event) => setFilterStrength(event.target.value === '' ? '' : Number(event.target.value))}
          >
            <option value="">全部</option>
            <option value="1">弱</option>
            <option value="2">中</option>
            <option value="3">强</option>
          </select>
        </label>
      </div>

      {loading ? <p className="plot-hint" role="status">正在加载钩子…</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}

      {!loading && !error && grouped.length === 0 ? (
        <p className="plot-hint">暂无钩子，可在章节编辑器的「本章钩子」面板新建。</p>
      ) : null}

      <ul className="hook-work-list" aria-label="作品钩子列表">
        {grouped.map(([chapterId, hooks]) => (
          <li key={chapterId} className="hook-work-group">
            <div className="hook-work-chapter">
              <span className="hook-work-chapter__title">{titleMap.get(chapterId) ?? '未知章节'}</span>
              <span className="hook-work-chapter__count">{hooks.length} 个</span>
            </div>
            <ul className="hook-work-items">
              {hooks.map((hook) => (
                <li key={hook.id} className={`hook-work-item is-${hook.status}`}>
                  <HookBadge hook={hook} />
                  <span className="hook-work-item__label">{HOOK_TYPE_LABEL[hook.hook_type]}</span>
                  <span className="hook-work-item__strength">强度 {strengthLabel(hook.strength)}</span>
                  <span className="hook-work-item__status">{HOOK_STATUS_LABEL[hook.status]}</span>
                  {hook.payoff_chapter_id ? (
                    <span className="hook-work-item__payoff">
                      回收于「{titleMap.get(hook.payoff_chapter_id) ?? '未知章节'}」
                    </span>
                  ) : null}
                  {hook.note ? <span className="hook-work-item__note" title={hook.note}>{hook.note}</span> : null}
                  <time className="hook-work-item__time" dateTime={hook.updated_at}>{formatTime(hook.updated_at)}</time>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
