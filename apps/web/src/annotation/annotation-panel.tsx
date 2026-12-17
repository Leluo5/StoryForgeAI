// M-Ed-6 T08：统一批注面板。
// 真源：02-技术方案 §7.3、01 验收 D03/D11/D14/D16。
// 职责：
//   - 三类筛选（全部 / 评论 / 角色 / 知识）+ 状态筛选（有效 / 已失效 / 已解除）+ 只看未解决；
//   - 列表项展示类型、来源标题、摘录、状态与时间，点击可跳正文或领域详情；
//   - 创建入口复用知识抽屉（无选区按当前光标所在段落创建）；
//   - 只读标签页 / 保存冲突时禁用创建，与 M-Ed-1 禁用矩阵一致；
//   - 空态与读屏文案（aria-live 计数、aria-pressed 筛选）。
import { useMemo, useState, type JSX } from 'react';
import type { AnnotationKind, AnnotationRef, AnnotationState } from '@storyforge/contracts';
import './annotation.css';

export type AnnotationKindFilter = 'all' | 'comment' | 'character' | 'knowledge';
export type AnnotationStateFilter = 'active' | 'invalid' | 'detached';

export interface AnnotationFilters {
  kind: AnnotationKindFilter;
  state: AnnotationStateFilter;
  unresolvedOnly: boolean;
}

export const DEFAULT_ANNOTATION_FILTERS: AnnotationFilters = {
  kind: 'all',
  state: 'active',
  unresolvedOnly: false
};

const KIND_GROUP: Record<AnnotationKindFilter, readonly AnnotationKind[] | null> = {
  all: null,
  comment: ['comment'],
  character: ['character_mark'],
  knowledge: ['knowledge_citation']
};

export const ANNOTATION_KIND_LABEL: Record<AnnotationKind, string> = {
  comment: '评论',
  character_mark: '角色',
  knowledge_citation: '知识引用',
  plot_anchor: '剧情',
  foreshadow: '伏笔',
  consistency: '一致性',
  author_note: '作者注'
};

const STATE_LABEL: Record<AnnotationStateFilter, string> = {
  active: '有效',
  invalid: '已失效',
  detached: '已解除'
};

const INVALID_STATES: ReadonlySet<AnnotationState> = new Set(['invalid', 'orphaned', 'source_missing', 'hidden']);

/** 面板展示用的有效状态：stale 的 active 批注按「已失效」呈现（D19） */
export function effectiveState(ref: AnnotationRef): AnnotationStateFilter {
  if (ref.state === 'detached') return 'detached';
  if (ref.stale) return 'invalid';
  if (ref.state === 'active') return 'active';
  return 'invalid';
}

/** 只看未解决：评论按 open/reopened；其它类型没有解决态，保持可见 */
function isUnresolved(ref: AnnotationRef): boolean {
  if (ref.kind !== 'comment') return true;
  return ref.source.status === 'open' || ref.source.status === 'reopened';
}

/** 纯函数：类型 + 状态 + 未解决筛选 */
export function filterAnnotations(
  annotations: readonly AnnotationRef[],
  filters: AnnotationFilters
): AnnotationRef[] {
  const kinds = KIND_GROUP[filters.kind];
  return annotations.filter((ref) => {
    if (kinds && !kinds.includes(ref.kind)) return false;
    if (effectiveState(ref) !== filters.state) return false;
    if (filters.unresolvedOnly && !isUnresolved(ref)) return false;
    return true;
  });
}

/** 列表摘录：段落 / 区间 / 整章三种锚点各自取可用字段 */
export function annotationExcerpt(ref: AnnotationRef): string {
  const { anchor } = ref;
  if (anchor.type === 'paragraph') return anchor.excerpt;
  if (anchor.type === 'range') return anchor.quote ?? '';
  return anchor.excerpt ?? '';
}

function timeOf(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

export interface AnnotationPanelProps {
  annotations: readonly AnnotationRef[];
  loading?: boolean | undefined;
  error?: string | undefined;
  /** 只读标签页 / 保存冲突时禁用创建入口 */
  readonly?: boolean | undefined;
  conflict?: boolean | undefined;
  onRetry?: (() => void) | undefined;
  /** 跳转正文：由工作台解析段落位置并滚动 */
  onJump?: ((ref: AnnotationRef) => void) | undefined;
  /** 打开领域详情（知识条目） */
  onOpenSource?: ((ref: AnnotationRef) => void) | undefined;
  /** 创建入口：打开知识抽屉并按当前段落创建引用 */
  onCreateCitation?: (() => void) | undefined;
}

export function AnnotationPanel({
  annotations,
  loading = false,
  error = '',
  readonly = false,
  conflict = false,
  onRetry,
  onJump,
  onOpenSource,
  onCreateCitation
}: AnnotationPanelProps): JSX.Element {
  const [filters, setFilters] = useState<AnnotationFilters>(DEFAULT_ANNOTATION_FILTERS);
  const visible = useMemo(() => filterAnnotations(annotations, filters), [annotations, filters]);
  const creationDisabled = readonly || conflict;
  const creationReason = readonly ? '当前标签只读' : conflict ? '先解决保存冲突' : undefined;

  return (
    <section className="annotation-panel" aria-label="批注">
      <header className="annotation-panel__head">
        <h2>批注</h2>
        <button
          type="button"
          className="annotation-panel__create"
          onClick={() => onCreateCitation?.()}
          disabled={creationDisabled || !onCreateCitation}
          {...(creationReason ? { title: creationReason, 'aria-label': `引用知识到当前段落（${creationReason}）` } : {})}
        >
          引用知识到当前段落
        </button>
      </header>

      {error ? (
        <p role="alert" className="annotation-panel__error">
          {error}
          {onRetry ? (
            <button type="button" onClick={() => onRetry()}>
              重试
            </button>
          ) : null}
        </p>
      ) : null}

      <div className="annotation-panel__filters" role="group" aria-label="按类型筛选">
        {([
          ['all', '全部'],
          ['comment', '评论'],
          ['character', '角色'],
          ['knowledge', '知识']
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filters.kind === value}
            onClick={() => setFilters((prev) => ({ ...prev, kind: value }))}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="annotation-panel__filters" role="group" aria-label="按状态筛选">
        {(['active', 'invalid', 'detached'] as const).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={filters.state === value}
            onClick={() => setFilters((prev) => ({ ...prev, state: value }))}
          >
            {STATE_LABEL[value]}
          </button>
        ))}
      </div>

      <label className="annotation-panel__unresolved">
        <input
          type="checkbox"
          checked={filters.unresolvedOnly}
          onChange={(event) => setFilters((prev) => ({ ...prev, unresolvedOnly: event.target.checked }))}
        />
        只看未解决
      </label>

      <p role="status" aria-live="polite" className="annotation-panel__count">
        {loading ? '正在加载批注' : `共 ${visible.length} 条批注`}
      </p>

      {visible.length === 0 && !loading ? (
        <p className="annotation-panel__empty">
          本章还没有批注。选中文字右键，或从知识面板引用到当前段落。
        </p>
      ) : (
        <ul className="annotation-panel__list">
          {visible.map((ref) => {
            const state = effectiveState(ref);
            const excerpt = annotationExcerpt(ref);
            return (
              <li key={`${ref.kind}:${ref.id}`} className="annotation-panel__item" data-state={state}>
                <div className="annotation-panel__item-head">
                  <span className="annotation-panel__kind">{ANNOTATION_KIND_LABEL[ref.kind] ?? ref.kind}</span>
                  <span className="annotation-panel__state" data-state={state}>
                    {state === 'invalid' && ref.state !== 'active' && !ref.stale
                      ? invalidStateLabel(ref)
                      : STATE_LABEL[state]}
                  </span>
                  <time dateTime={ref.updated_at}>{timeOf(ref.updated_at)}</time>
                </div>
                <p className="annotation-panel__source">{ref.source.label || '未命名来源'}</p>
                {excerpt ? <blockquote className="annotation-panel__excerpt">{excerpt}</blockquote> : null}
                <div className="annotation-panel__actions">
                  <button type="button" onClick={() => onJump?.(ref)} disabled={!onJump}>
                    定位正文
                  </button>
                  {ref.kind === 'knowledge_citation' && ref.source.type === 'knowledge_entry' && ref.state !== 'source_missing' ? (
                    <button type="button" onClick={() => onOpenSource?.(ref)} disabled={!onOpenSource}>
                      查看知识条目
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 非 active 且非 detached 的细分原因（来源已删除 / 已失效 / 已失联） */
function invalidStateLabel(ref: AnnotationRef): string {
  if (ref.state === 'source_missing') return '来源已失效';
  if (ref.state === 'orphaned') return '锚点已失联';
  if (ref.stale) return '原文已变更';
  return INVALID_STATES.has(ref.state) ? '已失效' : STATE_LABEL.invalid;
}
