import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type { ChapterHook, ChapterHookStatus, ChapterHookType } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import type { PlotHooksClient } from './plot-hooks-client';
import { plotHooksClient } from './plot-hooks-client';
import {
  HOOK_STATUS_LABEL,
  HOOK_TYPE_LABEL,
  nextHookTransitions,
  HookBadge
} from './plot-hooks-shared';

// M3c-6 T03 编辑器「本章钩子」折叠面板（技术方案 §6.2）：
// 列表（类型/强度/状态/回收章节/备注，最多 3 条）+ 新建表单 + 操作（保存/删除/标记已埋/标记已回收）。
// 保存只写 chapter_hooks，绝不调用 writer/saveChange（完成标准：保存不触发章节版本）。

interface Props {
  workId: string;
  chapterId: string;
  client?: PlotHooksClient;
  /** 回收章节候选（同作品章节，来自 tree.chapters） */
  chapterOptions: ReadonlyArray<{ id: string; title: string }>;
  /** 变更提示（复用菜单宿主 showToast，失败时展示错误） */
  onNotify?(message: string, kind?: 'error' | 'info'): void;
}

interface FormState {
  hook_type: ChapterHookType;
  strength: number;
  payoff_chapter_id: string;
  note: string;
}

const INITIAL_FORM: FormState = {
  hook_type: 'info_gap',
  strength: 2,
  payoff_chapter_id: '',
  note: ''
};

export function PlotChapterHooks({
  workId,
  chapterId,
  client = plotHooksClient,
  chapterOptions,
  onNotify
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.hooks'));
  const [hooks, setHooks] = useState<ChapterHook[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [expanded, setExpanded] = useState(true);

  const chapterIdRef = useCallback(() => chapterId, [chapterId]);

  async function load(): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const result = await client.listChapterHooks(workId, chapterIdRef());
      setHooks(result.hooks);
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
  }, [enabled, workId, chapterId, client]);

  const atLimit = hooks.length >= 3;

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.createChapterHook(workId, chapterId, {
        hook_type: form.hook_type,
        strength: form.strength,
        ...(form.payoff_chapter_id ? { payoff_chapter_id: form.payoff_chapter_id } : {}),
        ...(form.note ? { note: form.note } : {})
      });
      setHooks((prev) => [...prev, result.hook].sort((a, b) => a.slot - b.slot));
      setForm(INITIAL_FORM);
      onNotify?.('已保存本章钩子', 'info');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '保存失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function patch(hook: ChapterHook, patch: Record<string, unknown>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await client.patchChapterHook(workId, chapterId, hook.id, patch as never);
      setHooks((prev) => prev.map((item) => (item.id === hook.id ? result.hook : item)));
      onNotify?.('已更新钩子', 'info');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '更新失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(hook: ChapterHook): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.deleteChapterHook(workId, chapterId, hook.id);
      setHooks((prev) => prev.filter((item) => item.id !== hook.id));
      onNotify?.('已删除钩子', 'info');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '删除失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const payoffOptions = useMemo(
    () => chapterOptions.filter((option) => option.id !== chapterId),
    [chapterOptions, chapterId]
  );

  if (!enabled) return null;

  return (
    <section className="plot-chapter-hooks" aria-label="本章钩子">
      <button type="button" className="plot-chapter-hooks__toggle" aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}>
        <span>本章钩子</span>
        <span className="plot-chapter-hooks__count">{hooks.length}/3</span>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>

      {expanded ? (
        <div className="plot-chapter-hooks__body">
          {loading ? <p className="plot-hint" role="status">正在加载钩子…</p> : null}
          {error ? <p className="plot-error" role="alert">{error}</p> : null}

          {hooks.length > 0 ? (
            <ul className="hook-chapter-list" aria-label="本章钩子列表">
              {hooks.map((hook) => (
                <li key={hook.id} className={`hook-chapter-item is-${hook.status}`}>
                  <div className="hook-chapter-item__head">
                    <HookBadge hook={hook} />
                    <span className="hook-chapter-item__slot">槽位 {hook.slot}</span>
                    <span className="hook-chapter-item__label">{HOOK_TYPE_LABEL[hook.hook_type]}</span>
                    <span className="hook-chapter-item__status">{HOOK_STATUS_LABEL[hook.status]}</span>
                  </div>
                  {hook.payoff_chapter_id ? (
                    <span className="hook-chapter-item__payoff">
                      回收于「{chapterOptions.find((option) => option.id === hook.payoff_chapter_id)?.title ?? '未知章节'}」
                    </span>
                  ) : null}
                  {hook.note ? <p className="hook-chapter-item__note">{hook.note}</p> : null}
                  <div className="hook-chapter-item__actions">
                    {nextHookTransitions(hook).map((transition) => (
                      <button
                        key={transition.status}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (transition.status === 'paid') {
                            // 已回收需指定回收章节；未选时提示
                            const payoff = hook.payoff_chapter_id ?? '';
                            if (!payoff) {
                              const message = '标记已回收必须指定回收章节';
                              setError(message);
                              onNotify?.(message, 'error');
                              return;
                            }
                          }
                          void patch(hook, {
                            status: transition.status,
                            ...(transition.confirm ? { confirm: true } : {})
                          });
                        }}
                      >
                        {transition.status === 'planted' ? '标记已埋设' : transition.status === 'paid' ? '标记已回收' : '标记已放弃'}
                      </button>
                    ))}
                    <button type="button" className="plot-danger" disabled={busy} onClick={() => void remove(hook)}>
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : !loading ? (
            <p className="plot-hint">本章暂无钩子。</p>
          ) : null}

          {atLimit ? (
            <p className="plot-hint">本章钩子已达上限 3 个。</p>
          ) : (
            <form className="plot-form hook-create" onSubmit={(event) => void create(event)}>
              <div className="hook-create__row">
                <label>
                  类型
                  <select
                    value={form.hook_type}
                    onChange={(event) => setForm({ ...form, hook_type: event.target.value as ChapterHookType })}
                  >
                    {(Object.keys(HOOK_TYPE_LABEL) as ChapterHookType[]).map((type) => (
                      <option key={type} value={type}>{HOOK_TYPE_LABEL[type]}</option>
                    ))}
                  </select>
                </label>
                <label>
                  强度
                  <select
                    value={form.strength}
                    onChange={(event) => setForm({ ...form, strength: Number(event.target.value) })}
                  >
                    <option value="1">弱</option>
                    <option value="2">中</option>
                    <option value="3">强</option>
                  </select>
                </label>
              </div>
              <label>
                回收章节（可选）
                <select
                  value={form.payoff_chapter_id}
                  onChange={(event) => setForm({ ...form, payoff_chapter_id: event.target.value })}
                >
                  <option value="">暂不指定</option>
                  {payoffOptions.map((option) => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
              </label>
              <label>
                备注（可选）
                <input
                  value={form.note}
                  maxLength={500}
                  placeholder="例如：埋下主角身世线索"
                  onChange={(event) => setForm({ ...form, note: event.target.value })}
                />
              </label>
              <div className="plot-form-actions">
                <button type="submit" disabled={busy}>保存钩子</button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </section>
  );
}
