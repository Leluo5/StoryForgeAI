import { useCallback, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent as ReactKeyboardEvent, type UIEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Badge, Spinner, Modal } from '@storyforge/ui';
import type {
  KnowledgeConflictPolicy,
  KnowledgeEntryDetail,
  KnowledgeEntryFlag,
  KnowledgeEntryOutline,
  KnowledgeEntryStructured,
  KnowledgeEntrySummary,
  KnowledgeEntryType,
  KnowledgeImportPreviewResponse,
  KnowledgeRestorePreviewResponse,
  KnowledgeScope,
  KnowledgeTag,
  Work
} from '@storyforge/contracts';
import {
  KNOWLEDGE_TYPE_GROUPS,
  knowledgeStructuredSchema,
  knowledgeTypeLabel,
  type KnowledgeTypeGroup
} from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import { KnowledgeSearchBar } from './knowledge-search-bar';
import type { ResolvedKnowledgeQuery } from './knowledge-query';
import { knowledgeInitialState, knowledgeReducer, knowledgeErrorMessage, appendKnowledgeEntries, type KnowledgeState } from './knowledge-state';
import { readFeatureFlag } from '../editor/feature-flags';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import { TagManager } from './tag-manager';
import { EntryCreate } from './entry-create';
import { ImportExport, type ExportRange } from './import-export';
import { BackupPanel } from './backup-panel';
import { KnowledgeJobPanel } from './knowledge-job-panel';
import { StructuredTemplate } from './structured-template';
import { useDeleteReferences, useEntryReferences, refsFeatureEnabled } from './entry-references';
import { listWorks } from '../works/writing-client';
import {
  KNOWLEDGE_DENSITY_OPTIONS,
  densityLimits,
  readKnowledgeDensity,
  writeKnowledgeDensity,
  type KnowledgeDensity
} from './knowledge-density';
import {
  nextKnowledgeStickyHeaderState,
  type KnowledgeStickyHeaderState
} from './knowledge-sticky-header';
import {
  KNOWLEDGE_CARD_ROW_HEIGHT,
  KNOWLEDGE_LIST_FALLBACK_VIEWPORT,
  knowledgeListWindow,
  readKnowledgeListVirtualization
} from './knowledge-list-virtual';
import './knowledge-manager.css';

/**
 * 批量删除确认的引用预检区（M3c-5 T13，02 §6.4 / D16）：
 * 逐条目列出标题、引用总次数与引用作品名，并提示「可在回收站恢复」。
 * 开关关闭时不渲染；预检失败时降级提示并允许直接删除。
 */
function DeleteReferencePreview({ open, candidates }: {
  open: boolean;
  candidates: Array<{ id: string; title: string }>;
}): JSX.Element | null {
  const entryIds = candidates.map((c) => c.id);
  const titles = new Map(candidates.map((c) => [c.id, c.title]));
  const { groups, totalRefs, loading, degraded } = useDeleteReferences(open ? entryIds : []);

  if (!open || entryIds.length === 0 || !refsFeatureEnabled()) return null;

  return (
    <div className="kb-mgr__refs-preview" data-testid="delete-reference-preview">
      {loading && <p className="kb-mgr__refs-loading" role="status">正在核对引用作品…</p>}
      {!loading && degraded && (
        <p className="kb-mgr__refs-degraded" role="alert">引用核对失败，删除仍会执行。</p>
      )}
      {!loading && !degraded && (
        <ul className="kb-mgr__refs-list">
          {groups.map(({ entryId, preview }) => (
            <li key={entryId} className="kb-mgr__refs-item">
              <span className="kb-mgr__refs-entry">{titles.get(entryId) ?? '未命名条目'}</span>
              <span className="kb-mgr__refs-total">{preview.total_refs} 次</span>
              {preview.references.length > 0 && (
                <span className="kb-mgr__refs-works">
                  {preview.references.map((ref) => `${ref.work_title || '未命名作品'}（${ref.ref_count} 次）`).join('、')}
                </span>
              )}
            </li>
          ))}
          <li className="kb-mgr__refs-summary">合计 {totalRefs} 次引用 · 可在回收站恢复</li>
        </ul>
      )}
    </div>
  );
}

// ───────────────────────── 常量 ─────────────────────────

// R11：类型标签与 11 类清单来源 contracts（KNOWLEDGE_TYPE_GROUPS / KNOWLEDGE_TYPE_LABELS），
// 创建、改判、筛选三处入口共用同一分组定义，组件内不硬编码中文映射。
const ALL_TYPES: KnowledgeEntryType[] = [
  ...((KNOWLEDGE_TYPE_GROUPS as readonly KnowledgeTypeGroup[]).flatMap((g) => [...g.types]))
];

const TYPE_META: Record<KnowledgeEntryType, { label: string }> = Object.fromEntries(
  ALL_TYPES.map((t) => [t, { label: knowledgeTypeLabel(t) }])
) as Record<KnowledgeEntryType, { label: string }>;

function isEntryType(value: string | undefined): value is KnowledgeEntryType {
  return Boolean(value) && (ALL_TYPES as string[]).includes(value as string);
}

// W18 T04 状态簇文案（服务端计算的 flags → 中文；前端不重算）
const FLAG_LABELS: Record<KnowledgeEntryFlag, string> = {
  has_refs: '已引用',
  stale: '待整理',
  private: '仅本作品',
  needs_review: '待复核'
};

type SortField = 'updated_at' | 'created_at' | 'title';

function isSortField(value: string | undefined): value is SortField {
  return value === 'updated_at' || value === 'created_at' || value === 'title';
}

// R14：时间范围筛选（服务端参数 time_from/time_to；'today'|'7d'|'30d'|'custom'）
type TimeRange = 'today' | '7d' | '30d' | 'custom';

// R14：批量操作逐条结果提示（成功/失败明细）
interface BatchResultMessage {
  action: 'favorite' | 'delete' | 'export' | 'reference';
  succeeded: number;
  failed: Array<{ id: string; message: string }>;
}

/** 批量收录的候选条目（仅条目行；引用行不参与勾选） */
interface ReferenceCandidate {
  id: string;
  title: string;
}

/**
 * 批量收录结果对齐（D-1 裁决 B 收尾：POST /works/:workId/knowledge/refs 的响应）。
 * 服务端按请求顺序只返回成功收录的引用行（已存在的引用幂等复用，不可引用的条目静默跳过），
 * 且摘要不带 entry_id，因此：数量一致时按位置一一对应；有条目被跳过时按标题做保序匹配，
 * 从而区分「已收录」与「不可收录」，不静默失败。
 */
function matchCreatedRefs(
  requested: ReferenceCandidate[],
  created: KnowledgeEntrySummary[]
): { matched: Array<{ entryId: string; refId: string }>; skipped: ReferenceCandidate[] } {
  const refIdOf = (ref: KnowledgeEntrySummary): string => ref.ref_id ?? ref.id;
  if (created.length === requested.length) {
    const matched = requested.flatMap((entry, index) => {
      const ref = created[index];
      return ref ? [{ entryId: entry.id, refId: refIdOf(ref) }] : [];
    });
    return { matched, skipped: [] };
  }
  const matched: Array<{ entryId: string; refId: string }> = [];
  const skipped: ReferenceCandidate[] = [];
  let cursor = 0;
  for (const entry of requested) {
    const candidate = created[cursor];
    if (candidate && candidate.title === entry.title) {
      matched.push({ entryId: entry.id, refId: refIdOf(candidate) });
      cursor += 1;
    } else {
      skipped.push(entry);
    }
  }
  return { matched, skipped };
}

function isTimeRange(value: string | undefined): value is TimeRange {
  return value === 'today' || value === '7d' || value === '30d' || value === 'custom';
}

/** 由时间范围计算服务端 time_from（ISO；'custom' 由输入框决定，其余相对当前时刻） */
function timeRangeFrom(range: TimeRange | undefined, customFrom: string): string | undefined {
  if (!range) return undefined;
  if (range === 'custom') return customFrom || undefined;
  const now = Date.now();
  const days = range === 'today' ? 0 : range === '7d' ? 7 : 30;
  const d = new Date(now - days * 24 * 60 * 60 * 1000);
  if (range === 'today') d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** 由时间范围计算服务端 time_to（'custom' 由输入框决定，其余 undefined） */
function timeRangeTo(range: TimeRange | undefined, customTo: string): string | undefined {
  if (range === 'custom') return customTo || undefined;
  return undefined;
}

function formatTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ───────────────────────── 详情「导出 Markdown」（单条/选中/当前库） ─────────────────────────

/** 库名：与库切换按钮同一口径（全局库 / 作品库） */
function exportScopeLabel(scope: KnowledgeScope): string {
  return scope === 'work' ? '作品库' : '全局库';
}

/** 导出文件名：库名 + 当天日期 */
function exportFileName(scope: KnowledgeScope, date = new Date()): string {
  return `知识库-${exportScopeLabel(scope)}-${formatTime(date.toISOString())}.md`;
}

/** 单条目 Markdown：标题 + 类型/标签/更新时间 + 正文（无全文时降级摘要） */
function entryMarkdown(entry: KnowledgeEntryDetail | KnowledgeEntrySummary): string {
  const body = ('original_text' in entry ? entry.original_text : entry.excerpt) || '（空）';
  const tags = entry.tags.length > 0 ? entry.tags.join('、') : '无';
  return [
    `# ${entry.title || '未命名条目'}`,
    '',
    `- 类型：${TYPE_META[entry.entry_type]?.label ?? entry.entry_type}`,
    `- 标签：${tags}`,
    `- 更新时间：${formatTime(entry.updated_at)}`,
    '',
    body
  ].join('\n');
}

// ───────────────────────── 子组件：类型图标 ─────────────────────────

function TypeIcon({ type }: { type: KnowledgeEntryType }): JSX.Element {
  // R11：11 类全量（核心 5 + 扩展 6）
  const glyph: Record<KnowledgeEntryType, string> = {
    article: '📄', paper: '📊', novel: '📖', inspiration: '💡', setting: '🌍',
    character: '👤', plot_template: '🧩', reference_work: '📚',
    technique: '✏️', reader_feedback: '💬', timeline: '🕐'
  };
  return <span aria-hidden="true" className="kb-mgr__type-glyph">{glyph[type]}</span>;
}

// ───────────────────────── 子组件：标签 chips ─────────────────────────

function TagChips({ tags, max = 3 }: { tags: string[]; max?: number }): JSX.Element {
  if (tags.length === 0) return <span className="kb-mgr__nav-empty">无标签</span>;
  const shown = tags.slice(0, max);
  const extra = tags.length - shown.length;
  return (
    <span className="kb-mgr__tags">
      {shown.map((tag) => <span key={tag} className="kb-mgr__tag">{tag}</span>)}
      {extra > 0 && <span className="kb-mgr__tag">+{extra}</span>}
    </span>
  );
}

// ───────────────────────── 子组件：详情区块（可折叠） ─────────────────────────

function DetailBlock({ title, children, defaultOpen = true }: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="kb-mgr__detail-block">
      <div className="kb-mgr__detail-block-head">
        <h4 className="kb-mgr__detail-block-title">{title}</h4>
        <button type="button" className="kb-mgr__detail-block-toggle" onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '展开'}
        </button>
      </div>
      {open && <div>{children}</div>}
    </section>
  );
}

// ───────────────────────── 子组件：四维大纲 ─────────────────────────

function OutlineTree({ outline }: { outline: KnowledgeEntryOutline }): JSX.Element | null {
  const hasAny = outline.chapters.length > 0 || outline.plot_nodes.length > 0 ||
    outline.character_relations.length > 0 || outline.story_lines.length > 0;
  if (!hasAny) return null;

  return (
    <DetailBlock title="四维大纲">
      {outline.chapters.length > 0 && (
        <div className="kb-mgr__outline-section">
          <p className="kb-mgr__outline-heading">章节 <span className="kb-mgr__outline-count">{outline.chapters.length}</span></p>
          {outline.chapters.map((c, i) => (
            <p key={i} className="kb-mgr__outline-item">
              {c.title}
              {c.summary && <small>{c.summary}</small>}
            </p>
          ))}
        </div>
      )}
      {outline.plot_nodes.length > 0 && (
        <div className="kb-mgr__outline-section">
          <p className="kb-mgr__outline-heading">情节节点 <span className="kb-mgr__outline-count">{outline.plot_nodes.length}</span></p>
          {outline.plot_nodes.map((n, i) => (
            <p key={i} className="kb-mgr__outline-item">
              第{String(n.chapter_index + 1)}章 · {n.title}
              {n.summary && <small>{n.summary}</small>}
            </p>
          ))}
        </div>
      )}
      {outline.character_relations.length > 0 && (
        <div className="kb-mgr__outline-section">
          <p className="kb-mgr__outline-heading">人物关系 <span className="kb-mgr__outline-count">{outline.character_relations.length}</span></p>
          {outline.character_relations.map((r, i) => (
            <p key={i} className="kb-mgr__outline-item">{r.source} — {r.relation} — {r.target}</p>
          ))}
        </div>
      )}
      {outline.story_lines.length > 0 && (
        <div className="kb-mgr__outline-section">
          <p className="kb-mgr__outline-heading">故事线 <span className="kb-mgr__outline-count">{outline.story_lines.length}</span></p>
          {outline.story_lines.map((l, i) => (
            <p key={i} className="kb-mgr__outline-item">
              {l.name}
              {l.description && <small>{l.description}</small>}
            </p>
          ))}
        </div>
      )}
    </DetailBlock>
  );
}

// ───────────────────────── 子组件：右侧详情面板 ─────────────────────────

/**
 * 详情面板的引用作品区（M3c-5 T13，02 §6.4 / D16）：
 * 展示「被 N 个作品引用，共 M 次」并可展开作品名；
 * 计数为 0 时提示尚未被引用；预检失败时降级提示。
 */
function DetailReferences({ detail }: { detail: KnowledgeEntryDetail }): JSX.Element {
  const [open, setOpen] = useState(false);
  const { preview, failed } = useEntryReferences(detail.id);

  if (failed) {
    return <p className="kb-mgr__refs-state" role="status">引用作品信息暂不可用。</p>;
  }
  if (!preview) return <span />;
  if (preview.references.length === 0 && preview.total_refs === 0) {
    return <p className="kb-mgr__refs-state">该条目尚未被任何作品引用。</p>;
  }

  const expandable = preview.references.length >= 2;
  return (
    <div className="kb-mgr__refs">
      <button
        type="button"
        className="kb-mgr__refs-toggle"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
      >
        {expandable && <span aria-hidden="true">{open ? '▾' : '▸'}</span>}{' '}
        被 {preview.references.length} 个作品引用，共 {preview.total_refs} 次
      </button>
      {expandable && open && (
        <ul className="kb-mgr__refs-list">
          {preview.references.map((ref) => (
            <li key={ref.work_id} className="kb-mgr__refs-item">
              {ref.work_title || '未命名作品'}
              <span className="kb-mgr__refs-total">{ref.ref_count} 次</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 详情面板底部操作：导出 Markdown 与「引用到作品 / 取消引用」的状态与回调 */
interface DetailActions {
  exporting: boolean;
  referring: boolean;
  /** 当前条目在「当前作品」下已有的引用 id（存在即已引用，可取消） */
  referencedRefId: string | undefined;
  notice: string | undefined;
  error: string | undefined;
  onExportMarkdown: () => void;
  onReference: (entryId: string) => void;
  onCancelReference: (ref: { refId: string; title: string }) => void;
}

/** 详情编辑草稿（方案 C §3.4「编辑保存」：标题/标签/原文/结构化，走既有 PATCH） */
export interface DetailDraft {
  entryId: string;
  title: string;
  tagsText: string;
  originalText: string;
  structuredText: string;
}

function structuredToText(structured: KnowledgeEntryDetail['structured']): string {
  return structured ? JSON.stringify(structured, null, 2) : '';
}

export function toDetailDraft(detail: KnowledgeEntryDetail): DetailDraft {
  return {
    entryId: detail.id,
    title: detail.title,
    tagsText: detail.tags.join('，'),
    originalText: detail.original_text,
    structuredText: structuredToText(detail.structured)
  };
}

/** 标签输入：逗号（中英文）或换行分隔，去空去重（保持输入顺序） */
export function parseDraftTags(text: string): string[] {
  return [...new Set(text.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean))];
}

export function isDraftDirty(draft: DetailDraft, detail: KnowledgeEntryDetail): boolean {
  return draft.title !== detail.title
    || parseDraftTags(draft.tagsText).join('\n') !== detail.tags.join('\n')
    || draft.originalText !== detail.original_text
    || draft.structuredText !== structuredToText(detail.structured);
}

function DetailPanel({ detail, loading, onClose, onToggleFavorite, onOpenAgentJobs, actions, promoteNotice, onPromoted, editing, draft, saving, saveError, saveNotice, onStartEdit, onCancelEdit, onDraftChange, onSave }: {
  detail: KnowledgeEntryDetail | null;
  loading: boolean;
  onClose: () => void;
  onToggleFavorite: (detail: KnowledgeEntryDetail) => void;
  /** 接口契约 §5.7.2：以当前条目发起库务任务 */
  onOpenAgentJobs: (entryId: string) => void;
  actions: DetailActions;
  /** RA-4 T05：角色提升成功提示（跨详情刷新保留） */
  promoteNotice: string | undefined;
  /** RA-4 T05：角色提升成功后刷新条目/角色状态 */
  onPromoted: (message: string) => void;
  editing: boolean;
  draft: DetailDraft | null;
  saving: boolean;
  saveError: string | undefined;
  saveNotice: string | undefined;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onDraftChange: (patch: Partial<DetailDraft>) => void;
  onSave: () => void;
}): JSX.Element {
  // P1-14 粘性详情头：按右栏滚动位置在展开/压缩态间切换（设计 §2.2 / §2.6）
  const scrollRef = useRef<HTMLElement | null>(null);
  const [stickyState, setStickyState] = useState<KnowledgeStickyHeaderState>('expanded');
  const detailId = detail?.id ?? null;

  // 切换条目：回到新条目顶部并恢复展开态，避免沿用上一条的滚动位置
  useEffect(() => {
    setStickyState('expanded');
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [detailId]);

  // 编辑标题时强制展开（压缩态下不塞输入框），退出编辑后按当前滚动位置收敛
  useEffect(() => {
    if (editing) {
      setStickyState('expanded');
      return;
    }
    setStickyState((current) => nextKnowledgeStickyHeaderState(current, scrollRef.current?.scrollTop ?? 0));
  }, [editing]);

  const handleDetailScroll = useCallback((event: UIEvent<HTMLElement>) => {
    // 编辑态始终展开：压缩头不塞标题输入框
    if (editing) {
      setStickyState('expanded');
      return;
    }
    const top = event.currentTarget.scrollTop;
    setStickyState((current) => nextKnowledgeStickyHeaderState(current, top));
  }, [editing]);

  if (loading) {
    return (
      <aside className="kb-mgr__detail" aria-label="知识条目详情">
        <div className="kb-mgr__detail-state" role="status"><Spinner label="正在加载详情…" /></div>
      </aside>
    );
  }
  if (!detail) {
    return (
      <aside className="kb-mgr__detail" aria-label="知识条目详情">
        <div className="kb-mgr__detail-state">从左侧列表选择条目查看详情</div>
      </aside>
    );
  }

  const meta = TYPE_META[detail.entry_type];
  const referencedRefId = actions.referencedRefId;
  const editDraft = editing ? draft : null;
  return (
    <aside
      className="kb-mgr__detail"
      aria-label="知识条目详情"
      ref={scrollRef}
      onScroll={handleDetailScroll}
    >
      <div
        className={`kb-mgr__detail-head${stickyState === 'compressed' ? ' kb-mgr__detail-head--compressed' : ''}`}
        data-sticky-state={stickyState}
      >
        {editDraft ? (
          <input
            className="kb-mgr__detail-title-input"
            aria-label="条目标题"
            value={editDraft.title}
            onChange={(event) => onDraftChange({ title: event.target.value })}
          />
        ) : (
          <h3 className="kb-mgr__detail-title" title={detail.title}>{detail.title}</h3>
        )}
        <div className="kb-mgr__detail-head-actions">
          {editDraft ? null : (
            <button type="button" className="kb-mgr__detail-edit" onClick={onStartEdit}>编辑</button>
          )}
          <button type="button" className="kb-mgr__detail-close" aria-label="关闭详情" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="kb-mgr__detail-body">
        <div className="kb-mgr__meta-row">
          <Badge variant="accent">{meta.label}</Badge>
          <span>创建 {formatTime(detail.created_at)}</span>
          <span>更新 {formatTime(detail.updated_at)}</span>
          <span>v{detail.version}</span>
          {detail.favorite && <span className="kb-mgr__flag">★ 已收藏</span>}
          {detail.pinned && <span className="kb-mgr__flag">📌 置顶</span>}
        </div>

        {!editDraft && saveNotice ? (
          <p className="kb-mgr__editor-notice" role="status">{saveNotice}</p>
        ) : null}

        {editDraft ? (
          <div className="kb-mgr__detail-editor">
            {saveError ? <p className="kb-mgr__editor-error" role="alert">{saveError}</p> : null}
            {saveNotice ? <p className="kb-mgr__editor-notice" role="status">{saveNotice}</p> : null}
            <label className="kb-mgr__editor-field">
              标签
              <input
                aria-label="条目标签"
                value={editDraft.tagsText}
                onChange={(event) => onDraftChange({ tagsText: event.target.value })}
              />
              <span className="kb-mgr__editor-hint">用逗号或换行分隔，最多 20 个</span>
            </label>
            <label className="kb-mgr__editor-field">
              原文
              <textarea
                aria-label="条目原文"
                rows={8}
                value={editDraft.originalText}
                onChange={(event) => onDraftChange({ originalText: event.target.value })}
              />
            </label>
            <label className="kb-mgr__editor-field">
              结构化内容
              <textarea
                aria-label="结构化内容（JSON）"
                rows={12}
                value={editDraft.structuredText}
                onChange={(event) => onDraftChange({ structuredText: event.target.value })}
              />
              <span className="kb-mgr__editor-hint">按条目类型的结构化字段填写 JSON；保存前会按契约校验</span>
            </label>
          </div>
        ) : (
          <>
            {refsFeatureEnabled() && <DetailReferences detail={detail} />}

            {/* W18 T04：服务端预览（仅在开关开启且服务端返回时渲染，前端不重算） */}
            {detail.preview && detail.preview.lines.length > 0 && (
              <DetailBlock title="预览">
                <ul className="kb-mgr__detail-preview">
                  {detail.preview.lines.map((line, index) => (
                    <li key={`${index}-${line}`}>{line}</li>
                  ))}
                </ul>
                {detail.preview.badge && <span className="kb-mgr__card-badge">{detail.preview.badge}</span>}
              </DetailBlock>
            )}

            <DetailBlock title="标签">
              <TagChips tags={detail.tags} max={20} />
            </DetailBlock>

            <DetailBlock title="原文" defaultOpen={false}>
              <p className="kb-mgr__field kb-mgr__field--secondary" style={{ maxHeight: 240, overflowY: 'auto' }}>
                {detail.original_text || '（空）'}
              </p>
            </DetailBlock>

            <DetailBlock title="结构化内容">
              {detail.structure_status === 'failed' && (
                <p className="kb-mgr__field kb-mgr__field--secondary" role="alert">
                  结构化处理失败，已降级为仅原文展示（原因见状态字段）。
                </p>
              )}
              {detail.structured
                ? (
                  <StructuredTemplate
                    entryType={detail.entry_type}
                    structured={detail.structured}
                    {...(detail.entry_type === 'novel'
                      ? { novelPromote: { novelId: detail.id, onPromoted } }
                      : {})}
                  />
                )
                : <p className="kb-mgr__field kb-mgr__field--secondary">尚无结构化内容，状态：{detail.structure_status}。</p>}
            </DetailBlock>

            {promoteNotice ? <p className="kb-mgr__promote-notice" role="status">{promoteNotice}</p> : null}

            {detail.entry_type === 'novel' && detail.outline && <OutlineTree outline={detail.outline} />}

            {/* 引用结果回显（成功 / 失败）*/}
            {(actions.notice || actions.error) && (
              <p
                className={`kb-mgr__refer-feedback${actions.error ? ' kb-mgr__refer-feedback--error' : ''}`}
                role={actions.error ? 'alert' : 'status'}
              >
                {actions.error ?? actions.notice}
              </p>
            )}
          </>
        )}
      </div>
      <div className="kb-mgr__actions">
        {editDraft ? (
          <>
            <Button variant="primary" size="sm" onClick={onSave} loading={saving}>保存</Button>
            <Button variant="secondary" size="sm" onClick={onCancelEdit}>取消</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={() => onToggleFavorite(detail)}>
              {detail.favorite ? '取消收藏' : '收藏'}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onOpenAgentJobs(detail.id)}>
              AI 库务
            </Button>
            <Button variant="secondary" size="sm" onClick={actions.onExportMarkdown} loading={actions.exporting}>
              导出 Markdown
            </Button>
            {referencedRefId ? (
              <>
                <Badge variant="accent">已引用</Badge>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => actions.onCancelReference({ refId: referencedRefId, title: detail.title })}
                >
                  取消引用
                </Button>
              </>
            ) : (
              <Button variant="primary" size="sm" onClick={() => actions.onReference(detail.id)} loading={actions.referring}>
                引用到作品
              </Button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

// ───────────────────────── 子组件：列表卡片 ─────────────────────────

function EntryCard({ item, selected, checked, density, previewEnabled, onSelect, onToggleCheck }: {
  item: KnowledgeEntrySummary;
  selected: boolean;
  checked: boolean;
  density: KnowledgeDensity;
  previewEnabled: boolean;
  onSelect: () => void;
  onToggleCheck: () => void;
}): JSX.Element {
  const meta = TYPE_META[item.entry_type];
  const limits = densityLimits(density);
  const flags = previewEnabled && item.flags ? item.flags.slice(0, limits.flags) : [];
  const previewLines = previewEnabled && limits.preview && item.preview ? item.preview.lines : [];
  const badge = previewEnabled && limits.preview ? item.preview?.badge : undefined;
  // D-1 裁决 B：作品库列表的引用行（kind='reference'）id 是引用行 id，不能作为条目 id 收录，
  // 故不参与勾选；引用行的取消引用走「引用」页签。
  const selectable = item.kind !== 'reference';
  return (
    // role 无法升级为 button（卡内含 checkbox，嵌套交互违反 ARIA）；键盘选择已补全：
    // Enter/Space 选中（target 守卫不干扰卡内 checkbox），勾选走卡内 checkbox（Tab 可达）
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 同上：受 role 限制保留豁免，键盘路径已提供
    <article
      id={`kb-entry-${item.id}`}
      className={`kb-mgr__card${selected ? ' kb-mgr__card--selected' : ''}${checked ? ' kb-mgr__card--checked' : ''}`}
      data-entry-id={item.id}
      data-density={density}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 同上：卡片需可聚焦作为键盘选择入口，受 role 限制无法成为交互元素
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      aria-current={selected ? 'true' : undefined}
    >
      <div className="kb-mgr__card-top">
        <input
          type="checkbox"
          className="kb-mgr__card-check"
          checked={checked}
          onChange={onToggleCheck}
          onClick={(e) => e.stopPropagation()}
          disabled={!selectable}
          title={selectable ? undefined : '引用行不参与勾选，请在「引用」页签处理'}
          aria-label={selectable ? `选中 ${item.title}` : `引用行不可勾选 ${item.title}`}
        />
        <TypeIcon type={item.entry_type} />
        <span className={`kb-mgr__card-title${density === 'comfortable' ? ' kb-mgr__card-title--wrap' : ''}`}>{item.title}</span>
        {/* D-1 裁决 B：作品库列表按分区展示，「自有 ∪ 引用」并集中引用条目标来源角标，同名不合并 */}
        {item.kind === 'reference' && (
          <span className="kb-mgr__card-source">
            <Badge variant="accent">引用</Badge>
          </span>
        )}
        {(item.favorite || item.pinned) && (
          <span className="kb-mgr__card-flags">
            {item.favorite && <span className="kb-mgr__flag">★</span>}
            {item.pinned && <span className="kb-mgr__flag">📌</span>}
          </span>
        )}
      </div>
      {limits.flags > 0 && (
        <div className="kb-mgr__card-meta">
          <Badge variant="accent">{meta.label}</Badge>
          <span>{formatTime(item.updated_at)}</span>
          {/* M3c-5 T13（02 §6.4）：被 2 个以上作品引用时在卡片提示「另有 N-1 处」 */}
          {refsFeatureEnabled() && item.ref_work_count !== undefined && item.ref_work_count > 1 && (
            <span className="kb-mgr__card-refs">· 另有 {item.ref_work_count - 1} 处</span>
          )}
          {/* W18 T04：状态簇由服务端 flags 驱动（关闭开关时回退旧的结构化状态文案） */}
          {previewEnabled ? (
            flags.map((flag) => (
              <span key={flag} className={`kb-mgr__card-status kb-mgr__card-status--${flag}`}>
                {FLAG_LABELS[flag]}
              </span>
            ))
          ) : (
            <>
              {item.structure_status === 'ready' && <span>✓ 已结构化</span>}
              {item.structure_status === 'pending' && <span>⏳ 待结构化</span>}
              {item.structure_status === 'failed' && <span>⚠ 结构化失败</span>}
            </>
          )}
          {badge && <span className="kb-mgr__card-badge">{badge}</span>}
        </div>
      )}
      {limits.tags > 0 && <TagChips tags={item.tags} max={limits.tags} />}
      {previewLines.length > 0 ? (
        <div className="kb-mgr__card-preview">
          {previewLines.map((line, index) => (
            <span key={`${index}-${line}`} className="kb-mgr__card-preview-line">{line}</span>
          ))}
        </div>
      ) : limits.preview && item.excerpt ? (
        <p className="kb-mgr__card-excerpt">{item.excerpt}</p>
      ) : null}
    </article>
  );
}

// ───────────────────────── 子组件：引用分区卡片 ─────────────────────────

/**
 * 作品库「引用」分区卡片（D-1 裁决 B）：
 * 数据源 GET /works/:workId/knowledge/refs，`id`/`ref_id` 为引用行 id，不能当条目 id 打开详情，
 * 因此卡片不参与勾选与批量操作，只回显来源角标、收藏/置顶（API 现有字段）与取消引用。
 */
function RefCard({ item, onCancel }: {
  item: KnowledgeEntrySummary;
  onCancel: (ref: { refId: string; title: string }) => void;
}): JSX.Element {
  const meta = TYPE_META[item.entry_type];
  const refId = item.ref_id ?? item.id;
  return (
    <article className="kb-mgr__card kb-mgr__card--reference" data-ref-id={refId} data-testid="kb-ref-card">
      <div className="kb-mgr__card-top">
        <TypeIcon type={item.entry_type} />
        <span className="kb-mgr__card-title kb-mgr__card-title--wrap">{item.title || '未命名条目'}</span>
        <span className="kb-mgr__card-source"><Badge variant="accent">引用</Badge></span>
        {(item.favorite || item.pinned) && (
          <span className="kb-mgr__card-flags">
            {item.favorite && <span className="kb-mgr__flag">★</span>}
            {item.pinned && <span className="kb-mgr__flag">📌</span>}
          </span>
        )}
      </div>
      <div className="kb-mgr__card-meta">
        <Badge variant="accent">{meta.label}</Badge>
        <span>{formatTime(item.updated_at)}</span>
        {item.origin === 'citation' && <span>正文引用收录</span>}
        {item.ref_status === 'source_deleted' && <span className="kb-mgr__card-status">来源已删除</span>}
        {item.ref_status === 'invalid' && <span className="kb-mgr__card-status">引用失效</span>}
      </div>
      <TagChips tags={item.tags} max={3} />
      <div className="kb-mgr__card-actions">
        <Button variant="ghost" size="sm" onClick={() => onCancel({ refId, title: item.title })}>
          取消引用
        </Button>
      </div>
    </article>
  );
}

// ───────────────────────── 主组件 ─────────────────────────

export function KnowledgeManager(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  // 当前作品 id：来自 URL 查询参数 `?work_id=xxx`（方案 C §3.5「当前作品」库需已选中作品，
  // 从工作台/抽屉「全屏管理」跳转携带）。无 work_id 时禁用「当前作品」库。
  const urlWorkId = searchParams.get('work_id') ?? undefined;
  // 从抽屉（方案 D）「全屏管理 →」跳转携带的筛选：?q= 关键词 / ?type=a,b 类型 / ?entry= 选中条目
  const urlKeyword = searchParams.get('q') ?? '';
  const urlType = searchParams.get('type') ?? '';
  const urlEntry = searchParams.get('entry') ?? '';
  const urlTimeRange = searchParams.get('time_range') ?? '';
  // A-11：筛选状态 URL 记忆——标签、排序、自定义时间范围同样支持直达还原
  const urlTag = searchParams.get('tag') ?? '';
  const urlSort = searchParams.get('sort') ?? '';
  const urlTimeFrom = searchParams.get('time_from') ?? '';
  const urlTimeTo = searchParams.get('time_to') ?? '';
  const [state, dispatch] = useReducer(knowledgeReducer, knowledgeInitialState, (init) => {
    if (!urlWorkId) return init;
    const next: KnowledgeState = { ...init, scope: 'work', workId: urlWorkId };
    return next;
  });
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [detailCollapsed, setDetailCollapsed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => (urlEntry ? urlEntry : null));
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  // T1.1：类型 / 标签筛选为多值数组，前缀解析出的多个条件全部生效（面板点击仍单选 / 逐个切换）
  const [activeTypes, setActiveTypes] = useState<KnowledgeEntryType[]>(() =>
    urlType
      .split(',')
      .map((value) => value.trim())
      .filter((value): value is KnowledgeEntryType => isEntryType(value))
  );
  const [tags, setTags] = useState<KnowledgeTag[]>([]);
  const [keyword, setKeyword] = useState(() => urlKeyword);
  const [sortField, setSortField] = useState<SortField>(() => (isSortField(urlSort) ? urlSort : 'updated_at'));
  // R14：时间范围（服务端 time_from/time_to；'today'|'7d'|'30d'|'custom'|undefined）与标签云点击筛选
  const [timeRange, setTimeRange] = useState<TimeRange | undefined>(() => (isTimeRange(urlTimeRange) ? urlTimeRange : undefined));
  const [activeTagIds, setActiveTagIds] = useState<string[]>(() =>
    urlTag
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0)
  );
  // T1.1：当前筛选是否由检索前缀写入——清空 / 改写检索框时只撤前缀筛选，不动面板手选
  const prefixFilterAppliedRef = useRef(false);
  // F-03 口径收敛：管理页与抽屉共用 interface.knowledge_list_limit（默认 50），不再各自写死/各读一份
  const listLimit = useFeatureSettingNumber('interface.knowledge_list_limit', 50);
  const [customFrom, setCustomFrom] = useState(() => (urlTimeRange === 'custom' ? urlTimeFrom : ''));
  const [customTo, setCustomTo] = useState(() => (urlTimeRange === 'custom' ? urlTimeTo : ''));
  // R14：批量收藏进度与逐条结果提示
  const [batchBusy, setBatchBusy] = useState<false | 'favorite' | 'delete' | 'export' | 'reference'>(false);
  // M3c-5 T08：标签管理面板开关与标签云强制重取计数
  const [tagMgrOpen, setTagMgrOpen] = useState(false);
  const [tagCloudTick, setTagCloudTick] = useState(0);
  const tagGovernanceEnabled = readFeatureFlag('knowledge-tag-v2');
  // W18 T04-T05：可扫读（preview/状态簇）与三档密度；开关关闭时沿用旧卡片与舒适行高
  const previewEnabled = readFeatureFlag('knowledge.preview');
  const [density, setDensity] = useState<KnowledgeDensity>(() => readKnowledgeDensity());
  const effectiveDensity: KnowledgeDensity = previewEnabled ? density : 'comfortable';
  const handleDensityChange = useCallback((next: KnowledgeDensity) => {
    setDensity(next);
    writeKnowledgeDensity(next);
  }, []);
  // F-04（D-3=B）：管理页列表固定行高窗口化；localStorage 写 off 回退整批渲染（与改造前 DOM 一致）
  const virtualEnabled = useMemo(() => readKnowledgeListVirtualization(), []);
  const cardRowHeight = KNOWLEDGE_CARD_ROW_HEIGHT[effectiveDensity];
  const listRef = useRef<HTMLDivElement | null>(null);
  const [listScrollTop, setListScrollTop] = useState(0);
  const [listViewport, setListViewport] = useState(0);
  const listWindow = virtualEnabled
    ? knowledgeListWindow(
        state.items.length,
        listScrollTop,
        listViewport || KNOWLEDGE_LIST_FALLBACK_VIEWPORT,
        cardRowHeight
      )
    : null;
  const visibleItems = listWindow ? state.items.slice(listWindow.start, listWindow.end) : state.items;
  const selectedIndex = selectedId ? state.items.findIndex((item) => item.id === selectedId) : -1;
  const [batchResult, setBatchResult] = useState<BatchResultMessage | undefined>(undefined);

  // 录入 / 导入导出 / 备份 弹窗（方案 C §3.5）
  const [createOpen, setCreateOpen] = useState(false);
  const [ioOpen, setIoOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  // 库务任务面板（接口契约 §5.7.2）：打开时快照条目（详情=单条 / 勾选=批量）
  const [jobOpen, setJobOpen] = useState(false);
  const [jobEntryIds, setJobEntryIds] = useState<string[]>([]);
  // apply 落库后刷新列表（条目的类型/标签/结构化可能变化）
  const [refreshTick, setRefreshTick] = useState(0);
  const [ioLoading, setIoLoading] = useState(false);
  const [ioError, setIoError] = useState<string | undefined>(undefined);
  const [ioPreview, setIoPreview] = useState<KnowledgeImportPreviewResponse | undefined>(undefined);
  const [ioCommitting, setIoCommitting] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupError, setBackupError] = useState<string | undefined>(undefined);
  const [backupPreview, setBackupPreview] = useState<KnowledgeRestorePreviewResponse | undefined>(undefined);
  const [backupCommitting, setBackupCommitting] = useState(false);

  // 批量删除确认（方案 C §3.4：多选批量操作流程完整，无死状态）
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  // M3c-5 T13：打开弹窗时快照选中条目（id + 标题），供引用预检稳定订阅与展示（D16）
  const [deleteCandidates, setDeleteCandidates] = useState<Array<{ id: string; title: string }>>([]);

  // ── D-1 裁决 B：作品库「私有 ∪ 引用」双层模型的前端落地 ──
  // 作品库一级分区（仅在作品上下文出现）：'library' = 现有列表（服务端返回自有 ∪ 引用），'refs' = 引用集
  const [activePane, setActivePane] = useState<'library' | 'refs'>('library');
  // 引用分区数据源 GET /works/:workId/knowledge/refs（无游标，一次返回全部）
  const [workRefs, setWorkRefs] = useState<KnowledgeEntrySummary[]>([]);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | undefined>(undefined);
  const [refsTick, setRefsTick] = useState(0);
  // 本次会话内新建的引用（entryId → refId）：引用成功后立即可回显「已引用 / 取消引用」
  const [createdRefs, setCreatedRefs] = useState<Record<string, string>>({});
  const [referBusy, setReferBusy] = useState<string | undefined>(undefined);
  const [referenceNotice, setReferenceNotice] = useState<string | undefined>(undefined);
  const [referenceError, setReferenceError] = useState<string | undefined>(undefined);
  // RA-4 T05：角色提升成功提示（详情刷新后仍保留，切换条目时清空）
  const [promoteNotice, setPromoteNotice] = useState<string | undefined>(undefined);
  // 不在作品上下文时先选作品（作品列表来自 listWorks）
  const [workPickerOpen, setWorkPickerOpen] = useState(false);
  const [pendingReferEntryId, setPendingReferEntryId] = useState<string | undefined>(undefined);
  const [works, setWorks] = useState<Work[]>([]);
  const [worksLoading, setWorksLoading] = useState(false);
  const [worksError, setWorksError] = useState<string | undefined>(undefined);
  // 取消引用（二次确认）
  const [cancelRef, setCancelRef] = useState<{ refId: string; title: string } | undefined>(undefined);
  const [cancelRefBusy, setCancelRefBusy] = useState(false);
  const [cancelRefError, setCancelRefError] = useState<string | undefined>(undefined);
  // 详情「导出 Markdown」进度与提示
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | undefined>(undefined);
  // 详情编辑（方案 C §3.4 / 卷 C §3.4「所有结构化字段支持事后编辑」）：走既有 PATCH + CSRF
  const [detailDraft, setDetailDraft] = useState<DetailDraft | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftError, setDraftError] = useState<string | undefined>(undefined);
  const [draftNotice, setDraftNotice] = useState<string | undefined>(undefined);
  /** 有脏草稿时点击其他条目：挂起目标，先三选一（保存 / 不保存 / 取消） */
  const [pendingEntryId, setPendingEntryId] = useState<string | null>(null);

  // 真实作品上下文：唯一来源是 URL `?work_id=`（方案 C §3.5「当前作品」库需已选中作品）。
  // 按钮可用性取决于 urlWorkId；数据请求的 work_id 仅在 work scope 时由 state.workId 携带。
  const workId = state.scope === 'work' ? state.workId : undefined;
  const effectiveScope: KnowledgeScope = state.scope === 'work' && !workId ? 'global' : state.scope;

  // 加载标签云
  useEffect(() => {
    let cancelled = false;
    knowledgeClient.listTags({ scope: effectiveScope, work_id: workId }).then((list) => {
      if (!cancelled) setTags(list);
    }).catch(() => {
      if (!cancelled) setTags([]);
    });
    return () => { cancelled = true; };
  }, [effectiveScope, workId, tagCloudTick]);

  // 引用分区数据（GET /works/:workId/knowledge/refs）：作品上下文下常驻加载，
  // 供分区页签计数、列表刷新与引用/取消引用后的同步（listRefs 无游标，一次全量）。
  useEffect(() => {
    if (!workId) {
      setWorkRefs([]);
      setRefsError(undefined);
      return;
    }
    let cancelled = false;
    setRefsLoading(true);
    knowledgeClient.listRefs(workId).then((list) => {
      if (cancelled) return;
      setWorkRefs(list);
      setRefsError(undefined);
    }).catch((cause) => {
      if (cancelled) return;
      setWorkRefs([]);
      setRefsError(knowledgeErrorMessage(cause));
    }).finally(() => {
      if (!cancelled) setRefsLoading(false);
    });
    return () => { cancelled = true; };
  }, [workId, refreshTick, refsTick]);

  // 选择作品弹窗：仅在关闭作品上下文时打开，按需拉取作品列表
  useEffect(() => {
    if (!workPickerOpen) return;
    let cancelled = false;
    setWorksLoading(true);
    setWorksError(undefined);
    listWorks().then((list) => {
      if (!cancelled) setWorks(list);
    }).catch((cause) => {
      if (!cancelled) {
        setWorks([]);
        setWorksError(knowledgeErrorMessage(cause));
      }
    }).finally(() => {
      if (!cancelled) setWorksLoading(false);
    });
    return () => { cancelled = true; };
  }, [workPickerOpen]);

  // R14：关键词 300ms 防抖（useDeferredValue 延迟触发，筛选 effect 只依赖防抖值）
  const deferredKeyword = useDeferredValue(keyword);

  // 列表查询条件（首屏与续页共用，避免两处参数漂移导致游标错页）
  const listFilters = useMemo(() => {
    const types = activeTypes.length > 0 ? activeTypes : undefined;
    return {
      types,
      timeFrom: timeRangeFrom(timeRange, customFrom),
      timeTo: timeRangeTo(timeRange, customTo)
    };
  }, [activeTypes, timeRange, customFrom, customTo]);
  const listCacheKey = [
    effectiveScope,
    workId ?? '',
    deferredKeyword,
    listFilters.types?.join(',') ?? '',
    activeTagIds.join(','),
    listFilters.timeFrom ?? ''
  ].join('|');

  // 续页状态：loadingMore 只影响底部，不整屏替换；loadMoreError 保留游标供重试
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | undefined>(undefined);
  // 筛选代次：筛选变化后丢弃过期的续页响应（避免把旧页拼到新筛选结果上）
  const listGenerationRef = useRef(0);
  const loadingMoreRef = useRef(false);

  // 加载列表（筛选变化即时请求；关键词经防抖，时间范围/标签作为服务端参数）
  useEffect(() => {
    let cancelled = false;
    const generation = ++listGenerationRef.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoadMoreError(undefined);
    dispatch({ type: 'LIST_LOADING' });
    knowledgeClient.listEntries({
      scope: effectiveScope,
      work_id: workId,
      keyword: deferredKeyword || undefined,
      types: listFilters.types,
      tag_ids: activeTagIds.length > 0 ? activeTagIds : undefined,
      time_field: sortField === 'title' ? 'updated_at' : sortField,
      ...(listFilters.timeFrom !== undefined ? { time_from: listFilters.timeFrom } : {}),
      ...(listFilters.timeTo !== undefined ? { time_to: listFilters.timeTo } : {}),
      limit: listLimit
    }).then((res) => {
      if (cancelled || generation !== listGenerationRef.current) return;
      dispatch({ type: 'LIST_LOADED', items: res.items, nextCursor: res.next_cursor, total: res.total, cacheKey: listCacheKey });
    }).catch(() => {
      if (!cancelled && generation === listGenerationRef.current) dispatch({ type: 'LIST_ERROR', message: '加载失败' });
    });
    return () => { cancelled = true; };
  }, [effectiveScope, workId, activeTypes, deferredKeyword, sortField, activeTagIds, timeRange, customFrom, customTo, refreshTick, listFilters, listCacheKey, listLimit]);

  // 游标续页：按当前筛选条件取下一页，拼接去重后保持服务端顺序
  const loadMore = useCallback(() => {
    const cursor = state.nextCursor;
    if (!cursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(undefined);
    const generation = listGenerationRef.current;
    knowledgeClient.listEntries({
      scope: effectiveScope,
      work_id: workId,
      keyword: deferredKeyword || undefined,
      types: listFilters.types,
      tag_ids: activeTagIds.length > 0 ? activeTagIds : undefined,
      time_field: sortField === 'title' ? 'updated_at' : sortField,
      ...(listFilters.timeFrom !== undefined ? { time_from: listFilters.timeFrom } : {}),
      ...(listFilters.timeTo !== undefined ? { time_to: listFilters.timeTo } : {}),
      cursor,
      limit: listLimit
    }).then((res) => {
      if (generation !== listGenerationRef.current) return;
      dispatch({
        type: 'LIST_LOADED',
        items: appendKnowledgeEntries(state.items, res.items),
        nextCursor: res.next_cursor,
        total: res.total,
        cacheKey: listCacheKey
      });
    }).catch((cause: unknown) => {
      if (generation !== listGenerationRef.current) return;
      setLoadMoreError(knowledgeErrorMessage(cause));
    }).finally(() => {
      loadingMoreRef.current = false;
      if (generation === listGenerationRef.current) setLoadingMore(false);
    });
  }, [state.nextCursor, state.items, effectiveScope, workId, deferredKeyword, sortField, activeTagIds, listFilters, listCacheKey, listLimit]);

  // R14：筛选状态写入 URL（q/type/time_range/tag），支持直达还原与分享；不残留脏参数
  // A-11：补排序与自定义时间范围（time_from/time_to），刷新/回退后与当前筛选一致
  useEffect(() => {
    const params = new URLSearchParams(searchParams);
    const nextKeyword = keyword.trim();
    if (nextKeyword) params.set('q', nextKeyword);
    else params.delete('q');
    if (activeTypes.length > 0) params.set('type', activeTypes.join(','));
    else params.delete('type');
    if (timeRange) params.set('time_range', timeRange);
    else params.delete('time_range');
    if (activeTagIds.length > 0) params.set('tag', activeTagIds.join(','));
    else params.delete('tag');
    if (sortField !== 'updated_at') params.set('sort', sortField);
    else params.delete('sort');
    if (timeRange === 'custom' && customFrom) params.set('time_from', customFrom);
    else params.delete('time_from');
    if (timeRange === 'custom' && customTo) params.set('time_to', customTo);
    else params.delete('time_to');
    if (params.toString() !== searchParams.toString()) {
      setSearchParams(params, { replace: true });
    }
  }, [keyword, activeTypes, timeRange, activeTagIds, sortField, customFrom, customTo, searchParams, setSearchParams]);

  // 选中条目加载详情
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    dispatch({ type: 'DETAIL_LOADING' });
    knowledgeClient.fetchEntry(selectedId).then((detail) => {
      if (!cancelled) dispatch({ type: 'DETAIL_LOADED', detail });
    }).catch(() => {
      if (!cancelled) dispatch({ type: 'DETAIL_ERROR', message: '详情加载失败' });
    });
    return () => { cancelled = true; };
  }, [selectedId, refreshTick]);

  // W18 T05：切换密度后保持选中条目在视口内（设计 §1.4 可接受降级）
  useEffect(() => {
    if (!selectedId) return;
    const el = document.querySelector(`[data-entry-id="${selectedId}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [effectiveDensity, selectedId]);

  // F-04：窗口化需要列表可视高度；容器尺寸变化（切密度/窗口缩放）时重测
  useEffect(() => {
    if (!virtualEnabled) return undefined;
    const el = listRef.current;
    if (!el) return undefined;
    const measure = (): void => setListViewport(el.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [virtualEnabled, state.items.length]);

  const handleListScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    if (!virtualEnabled) return;
    setListScrollTop(event.currentTarget.scrollTop);
  }, [virtualEnabled]);

  // 窗口化下 j / k 选中项可能落在窗口外：先把容器滚到选中行，再由上面的 scrollIntoView 兜底
  useEffect(() => {
    if (!virtualEnabled || !selectedId) return;
    const container = listRef.current;
    const index = state.items.findIndex((item) => item.id === selectedId);
    if (!container || index < 0) return;
    const viewport = listViewport || KNOWLEDGE_LIST_FALLBACK_VIEWPORT;
    const top = index * cardRowHeight;
    if (top >= container.scrollTop && top + cardRowHeight <= container.scrollTop + viewport) return;
    const nextTop = Math.max(0, top - cardRowHeight);
    container.scrollTop = nextTop;
    setListScrollTop(nextTop);
  }, [virtualEnabled, selectedId, state.items, listViewport, cardRowHeight]);

  // 切换选中条目后清掉上一条的引用/导出回显，避免误读为当前条目状态
  useEffect(() => {
    setReferenceNotice(undefined);
    setReferenceError(undefined);
    setExportError(undefined);
    setPromoteNotice(undefined);
  }, [selectedId]);

  const handleScopeChange = useCallback((next: KnowledgeScope) => {
    dispatch({ type: 'SCOPE_SET', scope: next, ...(next === 'work' && urlWorkId ? { workId: urlWorkId } : {}) });
    setSelectedId(null);
    setCheckedIds(new Set());
    setActiveTypes([]);
    setKeyword('');
    setTimeRange(undefined);
    setActiveTagIds([]);
    prefixFilterAppliedRef.current = false;
    setCustomFrom('');
    setCustomTo('');
    // 引用分区只在作品上下文存在，切库时回到默认分区
    setActivePane('library');
    setReferenceNotice(undefined);
    setReferenceError(undefined);
  }, [urlWorkId]);

  // T1.1 检索语法：前缀解析结果整体落到筛选状态（types / tag_ids 多值全量生效）。
  // 清空检索框或改写为纯关键词 / 非法前缀时撤掉前缀带来的筛选，避免筛选残留；
  // 面板手选的筛选不受影响（面板操作会清掉前缀标记，继续保留）。
  const applyPanelTypes = useCallback((next: KnowledgeEntryType[]) => {
    prefixFilterAppliedRef.current = false;
    setActiveTypes(next);
  }, []);
  const togglePanelTag = useCallback((tagId: string) => {
    prefixFilterAppliedRef.current = false;
    setActiveTagIds((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
  }, []);
  const clearPanelTags = useCallback(() => {
    prefixFilterAppliedRef.current = false;
    setActiveTagIds([]);
  }, []);
  const handleSearchQuery = useCallback((query: ResolvedKnowledgeQuery) => {
    setKeyword(query.keyword);
    if (query.parsed) {
      prefixFilterAppliedRef.current = true;
      setActiveTypes(query.types);
      setActiveTagIds(query.tagIds);
      return;
    }
    if (prefixFilterAppliedRef.current) {
      prefixFilterAppliedRef.current = false;
      setActiveTypes([]);
      setActiveTagIds([]);
    }
  }, []);

  const handleToggleFavorite = useCallback((detail: KnowledgeEntryDetail) => {
    knowledgeClient.setEntryFlags(detail.id, { favorite: !detail.favorite }).catch(() => {
      // 静默失败，保持一致性由下次加载修正
    });
  }, []);

  // ── 详情编辑（方案 C §3.4）：标题 / 标签 / 原文 / 结构化，保存走 PATCH（CsrfGuard）+ 乐观锁 ──

  const handleStartEdit = useCallback(() => {
    if (!state.detail) return;
    setDetailDraft(toDetailDraft(state.detail));
    setDraftError(undefined);
    setDraftNotice(undefined);
  }, [state.detail]);

  const handleCancelEdit = useCallback(() => {
    setDetailDraft(null);
    setDraftError(undefined);
    setDraftNotice(undefined);
  }, []);

  const handleDraftChange = useCallback((patch: Partial<DetailDraft>) => {
    setDetailDraft((current) => (current ? { ...current, ...patch } : current));
    setDraftNotice(undefined);
  }, []);

  const saveDetailDraft = useCallback(async (): Promise<boolean> => {
    const current = detailDraft;
    const detail = state.detail;
    if (!current || !detail || current.entryId !== detail.id) return false;

    let structured: KnowledgeEntryStructured | undefined;
    if (current.structuredText.trim() !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(current.structuredText);
      } catch {
        setDraftError('结构化内容不是合法 JSON');
        return false;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        setDraftError('结构化内容必须是 JSON 对象');
        return false;
      }
      const typed = 'entry_type' in parsed
        ? parsed
        : { ...(parsed as Record<string, unknown>), entry_type: detail.entry_type };
      const result = knowledgeStructuredSchema.safeParse(typed);
      if (!result.success) {
        setDraftError(`结构化内容校验未通过：${result.error.issues[0]?.message ?? '字段不符'}`);
        return false;
      }
      structured = result.data;
    }

    setDraftSaving(true);
    setDraftError(undefined);
    try {
      const saved = await knowledgeClient.patchEntry(detail.id, {
        title: current.title.trim(),
        tags: parseDraftTags(current.tagsText),
        original_text: current.originalText,
        ...(structured !== undefined ? { structured } : {}),
        expected_version: detail.version
      });
      dispatch({ type: 'DETAIL_LOADED', detail: saved });
      setDetailDraft(null);
      setDraftNotice('已保存');
      setRefreshTick((tick) => tick + 1);
      return true;
    } catch (cause) {
      setDraftError(knowledgeErrorMessage(cause));
      return false;
    } finally {
      setDraftSaving(false);
    }
  }, [detailDraft, state.detail]);

  const handleSelectEntry = useCallback((entryId: string) => {
    if (entryId === selectedId) return;
    if (detailDraft && state.detail && detailDraft.entryId === state.detail.id && isDraftDirty(detailDraft, state.detail)) {
      setPendingEntryId(entryId);
      return;
    }
    setDetailDraft(null);
    setDraftError(undefined);
    setDraftNotice(undefined);
    setSelectedId(entryId);
    setDetailCollapsed(false);
  }, [detailDraft, selectedId, state.detail]);

  // T2.2（D-3=B）j / k 导航：仅在列表容器内生效；输入类元素内直接放行，不与页签方向键、
  // Delete 删除确认冲突（列表不接管 Delete）。
  const handleListKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target && target !== event.currentTarget && target.closest('input, textarea, select, [contenteditable="true"]')) {
      return;
    }
    if (event.key === 'j' || event.key === 'k') {
      if (state.items.length === 0) return;
      event.preventDefault();
      const current = selectedId ? state.items.findIndex((item) => item.id === selectedId) : -1;
      const next = event.key === 'j'
        ? Math.min(state.items.length - 1, current + 1)
        : Math.max(0, current < 0 ? 0 : current - 1);
      const item = state.items[next];
      if (item) handleSelectEntry(item.id);
      return;
    }
    if (event.key === 'Enter') {
      const item = selectedId
        ? state.items.find((candidate) => candidate.id === selectedId)
        : state.items[0];
      if (!item) return;
      event.preventDefault();
      handleSelectEntry(item.id);
      return;
    }
    if (event.key === 'Escape') {
      if (!selectedId) return;
      event.preventDefault();
      setSelectedId(null);
    }
  }, [handleSelectEntry, selectedId, state.items]);

  const handleSaveAndSwitch = useCallback(async () => {
    const next = pendingEntryId;
    if (!next) return;
    const saved = await saveDetailDraft();
    if (!saved) return;
    setPendingEntryId(null);
    setDraftError(undefined);
    setSelectedId(next);
    setDetailCollapsed(false);
  }, [pendingEntryId, saveDetailDraft]);

  const handleDiscardAndSwitch = useCallback(() => {
    const next = pendingEntryId;
    setPendingEntryId(null);
    setDetailDraft(null);
    setDraftError(undefined);
    setDraftNotice(undefined);
    if (next) {
      setSelectedId(next);
      setDetailCollapsed(false);
    }
  }, [pendingEntryId]);

  // 外部切换（删除 / 切库 / 深链）时丢弃不再属于当前条目的草稿
  useEffect(() => {
    setDetailDraft((current) => (current && current.entryId !== selectedId ? null : current));
  }, [selectedId]);

  // RA-4 T05：角色提升成功后刷新详情与列表（小说快照 linked_character_id / 新档案状态），并跨刷新保留提示
  const handlePromoted = useCallback((message: string) => {
    setPromoteNotice(message);
    setRefreshTick((tick) => tick + 1);
  }, []);

  // 库务任务（接口契约 §5.7.2）：条目来源为详情单条或勾选批量，工具与范围在面板内选择
  const handleOpenAgentJobs = useCallback((ids: string[]) => {
    setJobEntryIds(ids);
    setJobOpen(true);
  }, []);

  // ── 「引用到作品」（复用手册：复用引用 API createRefs / removeRef） ──
  // entryId → refId：作品库列表里的引用行（kind='reference'）与本次会话新建的引用
  const referencedRefIds = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of state.items) {
      if (item.kind === 'reference') map.set(item.id, item.ref_id ?? item.id);
    }
    for (const [entryId, refId] of Object.entries(createdRefs)) map.set(entryId, refId);
    return map;
  }, [state.items, createdRefs]);

  const referToWork = useCallback(async (targetWorkId: string, entryId: string, workLabel?: string) => {
    setReferBusy(entryId);
    setReferenceError(undefined);
    setReferenceNotice(undefined);
    try {
      const created = await knowledgeClient.createRefs(targetWorkId, { entry_ids: [entryId] });
      const ref = created[0];
      if (!ref) {
        // 服务端对不可引用条目（已删除 / 作品私有）静默跳过，返回空数组
        setReferenceError('该条目当前不可引用（可能已删除或为本作品私有）。');
        return;
      }
      setCreatedRefs((prev) => ({ ...prev, [entryId]: ref.ref_id ?? ref.id }));
      setReferenceNotice(workLabel ? `已引用到《${workLabel}》` : '已成功引用到当前作品');
      setWorkPickerOpen(false);
      setPendingReferEntryId(undefined);
      // 列表与引用分区同步刷新（引用行与计数由服务端返回）
      setRefreshTick((tick) => tick + 1);
      setRefsTick((tick) => tick + 1);
    } catch (cause) {
      setReferenceError(knowledgeErrorMessage(cause));
    } finally {
      setReferBusy(undefined);
    }
  }, []);

  /** 当前在作品上下文直接引用；否则先让用户选作品 */
  const handleReference = useCallback((entryId: string) => {
    if (workId) {
      void referToWork(workId, entryId);
      return;
    }
    setPendingReferEntryId(entryId);
    setReferenceError(undefined);
    setReferenceNotice(undefined);
    setWorkPickerOpen(true);
  }, [workId, referToWork]);

  const handlePickWork = useCallback((work: Work) => {
    if (!pendingReferEntryId) return;
    void referToWork(work.id, pendingReferEntryId, work.title);
  }, [pendingReferEntryId, referToWork]);

  const handleRequestCancelRef = useCallback((ref: { refId: string; title: string }) => {
    setCancelRefError(undefined);
    setCancelRef(ref);
  }, []);

  /** 取消引用（二次确认后 DELETE /works/:workId/knowledge/refs/:refId，仅解除引用不动原文） */
  const handleConfirmCancelRef = useCallback(async () => {
    if (!cancelRef || !workId) return;
    setCancelRefBusy(true);
    setCancelRefError(undefined);
    try {
      await knowledgeClient.removeRef(workId, cancelRef.refId);
      setCreatedRefs((prev) => {
        const next = { ...prev };
        for (const [entryId, refId] of Object.entries(next)) {
          if (refId === cancelRef.refId) delete next[entryId];
        }
        return next;
      });
      setCancelRef(undefined);
      setReferenceError(undefined);
      setReferenceNotice('已取消引用');
      setRefreshTick((tick) => tick + 1);
      setRefsTick((tick) => tick + 1);
    } catch (cause) {
      setCancelRefError(knowledgeErrorMessage(cause));
    } finally {
      setCancelRefBusy(false);
    }
  }, [cancelRef, workId]);

  // ── 详情「导出 Markdown」：有勾选导出勾选，有选中条目导出该条，否则导出当前库 ──
  const handleExportMarkdown = useCallback(async () => {
    const ids = checkedIds.size > 0
      ? [...checkedIds]
      : selectedId
        ? [selectedId]
        : state.items.map((item) => item.id);
    if (ids.length === 0) {
      setExportError('当前库暂无可导出的条目。');
      return;
    }
    setExportBusy(true);
    setExportError(undefined);
    setReferenceError(undefined);
    try {
      const entries = await Promise.all(ids.map(async (id) => {
        const cached = state.detail && state.detail.id === id ? state.detail : undefined;
        if (cached) return cached;
        const summary = state.items.find((item) => item.id === id);
        return await knowledgeClient.fetchEntry(id).catch(() => summary ?? null);
      }));
      const usable = entries.filter((entry): entry is KnowledgeEntryDetail | KnowledgeEntrySummary => entry !== null);
      if (usable.length === 0) {
        setExportError('导出失败：条目详情不可用。');
        return;
      }
      const fileName = exportFileName(effectiveScope);
      const markdown = `${usable.map(entryMarkdown).join('\n\n---\n\n')}\n`;
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      setReferenceNotice(`已导出 ${usable.length} 条到 ${fileName}`);
    } catch (cause) {
      setExportError(knowledgeErrorMessage(cause));
    } finally {
      setExportBusy(false);
    }
  }, [checkedIds, selectedId, state.items, state.detail, effectiveScope]);

  // 结果行标题回显：列表已加载的条目 + 当前详情
  const entryTitles = useMemo(() => {
    const titles: Record<string, string> = {};
    for (const item of state.items) titles[item.id] = item.title;
    if (state.detail) titles[state.detail.id] = state.detail.title;
    return titles;
  }, [state.items, state.detail]);

  // ── 录入：创建成功后刷新列表并选中新条目（方案 C §3.5） ──
  const handleCreated = useCallback((entryId: string) => {
    setCreateOpen(false);
    setSelectedId(entryId);
    dispatch({ type: 'CACHE_INVALIDATE' });
    // 触发列表重载（类型筛选归位后由筛选 effect 自动拉取）
    setActiveTypes([]);
  }, []);

  // ── 导入导出（方案 C §3.5「Markdown 导入导出：独立面板」） ──
  const handleExport = useCallback(async (range: ExportRange) => {
    setIoLoading(true);
    setIoError(undefined);
    setBatchBusy('export');
    setBatchResult(undefined);
    try {
      const res = await knowledgeClient.exportKnowledge({
        scope: effectiveScope,
        ...(effectiveScope === 'work' && workId ? { work_id: workId } : {}),
        ...(range === 'selection' ? { entry_ids: [...checkedIds] } : {}),
        format: 'markdown'
      });
      const blob = await knowledgeClient.downloadExport(res.job_id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `knowledge-export-${res.job_id}.md`;
      a.click();
      URL.revokeObjectURL(url);
      if (range === 'selection') {
        setBatchResult({ action: 'export', succeeded: checkedIds.size, failed: [] });
        setCheckedIds(new Set());
      }
    } catch (cause) {
      setIoError(knowledgeErrorMessage(cause));
      if (range === 'selection') {
        setBatchResult({ action: 'export', succeeded: 0, failed: [{ id: '', message: knowledgeErrorMessage(cause) }] });
      }
    } finally {
      setIoLoading(false);
      setBatchBusy(false);
    }
  }, [effectiveScope, workId, checkedIds]);

  const handleImportPreview = useCallback(async (files: File[]) => {
    setIoLoading(true);
    setIoError(undefined);
    try {
      const preview = await knowledgeClient.previewImport(files, {
        scope: effectiveScope,
        ...(effectiveScope === 'work' && workId ? { work_id: workId } : {})
      });
      setIoPreview(preview);
    } catch (cause) {
      setIoError(knowledgeErrorMessage(cause));
    } finally {
      setIoLoading(false);
    }
  }, [effectiveScope, workId]);

  const handleImportCommit = useCallback(async (opts: { preview_id: string; policy: KnowledgeConflictPolicy }) => {
    setIoCommitting(true);
    setIoError(undefined);
    try {
      await knowledgeClient.commitImport(opts);
      setIoOpen(false);
      setIoPreview(undefined);
      setSelectedId(null);
      dispatch({ type: 'CACHE_INVALIDATE' });
      setActiveTypes([]);
    } catch (cause) {
      setIoError(knowledgeErrorMessage(cause));
    } finally {
      setIoCommitting(false);
    }
  }, []);

  // ── 整库备份 / 恢复（方案 C §3.5） ──
  const handleBackup = useCallback(async () => {
    setBackupLoading(true);
    setBackupError(undefined);
    try {
      const res = await knowledgeClient.createBackup({
        scope: effectiveScope,
        ...(effectiveScope === 'work' && workId ? { work_id: workId } : {})
      });
      const blob = await knowledgeClient.downloadBackup(res.job_id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `knowledge-backup-${res.job_id}.json.gz`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setBackupError(knowledgeErrorMessage(cause));
    } finally {
      setBackupLoading(false);
    }
  }, [effectiveScope, workId]);

  const handleRestorePreview = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBackupLoading(true);
    setBackupError(undefined);
    try {
      const preview = await knowledgeClient.previewRestore(file);
      setBackupPreview(preview);
    } catch (cause) {
      setBackupError(knowledgeErrorMessage(cause));
    } finally {
      setBackupLoading(false);
    }
  }, []);

  const handleRestoreCommit = useCallback(async (opts: { preview_id: string; policy: KnowledgeConflictPolicy }) => {
    setBackupCommitting(true);
    setBackupError(undefined);
    try {
      await knowledgeClient.commitRestore(opts);
      setBackupOpen(false);
      setBackupPreview(undefined);
      setSelectedId(null);
      dispatch({ type: 'CACHE_INVALIDATE' });
      setActiveTypes([]);
    } catch (cause) {
      setBackupError(knowledgeErrorMessage(cause));
    } finally {
      setBackupCommitting(false);
    }
  }, []);

  // ── 批量删除：软删除选中条目（方案 C §3.4；R14 改用服务端批量端点，逐条结果 + rejected） ──
  const handleBatchDelete = useCallback(async () => {
    if (checkedIds.size === 0) return;
    setDeleteBusy(true);
    setDeleteError(undefined);
    setBatchBusy('delete');
    try {
      const res = await knowledgeClient.batchDelete({
        entry_ids: [...checkedIds],
        scope: effectiveScope,
        ...(effectiveScope === 'work' && workId ? { work_id: workId } : {})
      });
      const failedIds = new Set(res.rejected);
      const failed = [...res.rejected].map((id) => ({ id, message: '无权操作或条目不存在' }));
      if (failed.length > 0) {
        const firstMsg = failed[0]?.message ?? '未知错误';
        setDeleteError(`部分条目删除失败（${failed.length}/${checkedIds.size}）：${firstMsg}`);
        setCheckedIds(new Set(failedIds));
        setBatchResult({ action: 'delete', succeeded: res.deleted.length, failed });
        return;
      }
      setDeleteOpen(false);
      setCheckedIds(new Set());
      if (selectedId && res.deleted.includes(selectedId)) setSelectedId(null);
      dispatch({ type: 'CACHE_INVALIDATE' });
      setActiveTypes([]);
      setBatchResult({ action: 'delete', succeeded: res.deleted.length, failed: [] });
    } catch (cause) {
      setDeleteError(knowledgeErrorMessage(cause));
    } finally {
      setDeleteBusy(false);
      setBatchBusy(false);
    }
  }, [checkedIds, selectedId, effectiveScope, workId]);

  // ── 批量收藏：收藏选中条目（方案 C §3.4；R10 批量端点，逐条结果 + rejected） ──
  const handleBatchFavorite = useCallback(async () => {
    if (checkedIds.size === 0 || batchBusy) return;
    setBatchBusy('favorite');
    setBatchResult(undefined);
    try {
      const res = await knowledgeClient.batchFlags({
        entry_ids: [...checkedIds],
        scope: effectiveScope,
        ...(effectiveScope === 'work' && workId ? { work_id: workId } : {}),
        favorite: true
      });
      const failed = [...res.rejected].map((id) => ({ id, message: '无权操作或条目不存在' }));
      setBatchResult({ action: 'favorite', succeeded: res.updated.length, failed });
      setCheckedIds(new Set(res.rejected));
      dispatch({ type: 'CACHE_INVALIDATE' });
      setActiveTypes([]);
    } catch (cause) {
      setBatchResult({ action: 'favorite', succeeded: 0, failed: [{ id: '', message: knowledgeErrorMessage(cause) }] });
    } finally {
      setBatchBusy(false);
    }
  }, [checkedIds, effectiveScope, workId, batchBusy]);

  // ── 批量收录到当前作品（D-1 裁决 B 收尾：复用 POST /works/:workId/knowledge/refs，不新增端点） ──
  const handleBatchReference = useCallback(async () => {
    if (!workId || checkedIds.size === 0 || batchBusy) return;
    // 仅条目行参与收录：引用行的 id 是引用行 id，不能当条目 id 提交
    const requested: ReferenceCandidate[] = state.items
      .filter((item) => item.kind !== 'reference' && checkedIds.has(item.id))
      .map((item) => ({ id: item.id, title: item.title }));
    if (requested.length === 0) return;
    setBatchBusy('reference');
    setBatchResult(undefined);
    setReferenceNotice(undefined);
    setReferenceError(undefined);
    try {
      const created = await knowledgeClient.createRefs(workId, { entry_ids: requested.map((item) => item.id) });
      // 幂等：已存在的引用由服务端原样返回；不可引用的条目被服务端跳过（响应里没有）
      const { matched, skipped } = matchCreatedRefs(requested, created);
      if (matched.length > 0) {
        setCreatedRefs((prev) => {
          const next = { ...prev };
          for (const pair of matched) next[pair.entryId] = pair.refId;
          return next;
        });
      }
      // 列表引用状态与「引用」页签同步刷新（引用行与计数由服务端返回）
      setRefreshTick((tick) => tick + 1);
      setRefsTick((tick) => tick + 1);
      // 未收录的条目保留勾选，方便作者核对后重试或改选
      setCheckedIds(new Set(skipped.map((item) => item.id)));
      setBatchResult({
        action: 'reference',
        succeeded: matched.length,
        failed: skipped.map((item) => ({ id: item.id, message: '不可收录（可能已删除或为本作品私有）' }))
      });
    } catch (cause) {
      setBatchResult({ action: 'reference', succeeded: 0, failed: [{ id: '', message: knowledgeErrorMessage(cause) }] });
    } finally {
      setBatchBusy(false);
    }
  }, [checkedIds, workId, batchBusy, state.items]);

  const typeCounts = useMemo(() => {
    const counts = Object.fromEntries(ALL_TYPES.map((t) => [t, 0])) as Record<KnowledgeEntryType, number>;
    for (const item of state.items) counts[item.entry_type] += 1;
    return counts;
  }, [state.items]);

  // 引用分区只在作品上下文出现（D-1 裁决 B：作品库 = 私有库 + 引用集，一级页签不折叠）
  const showRefsPane = effectiveScope === 'work' && workId !== undefined;
  const paneIsLibrary = !showRefsPane || activePane === 'library';

  return (
    <main className="kb-mgr" aria-label="知识库管理中心">
      {/* Header */}
      <header className="kb-mgr__header">
        <h1 className="kb-mgr__title">知识库管理中心</h1>
        <div className="kb-mgr__header-spacer" />
        <div className="kb-mgr__scope" role="group" aria-label="库切换">
          <button
            type="button"
            className={`kb-mgr__scope-btn${effectiveScope === 'global' ? ' kb-mgr__scope-btn--active' : ''}`}
            onClick={() => handleScopeChange('global')}
          >
            全局库
          </button>
          <button
            type="button"
            className={`kb-mgr__scope-btn${effectiveScope === 'work' ? ' kb-mgr__scope-btn--active' : ''}`}
            onClick={() => handleScopeChange('work')}
            disabled={!urlWorkId}
          >
            当前作品
          </button>
        </div>
        <input
          type="search"
          className="kb-mgr__header-search"
          placeholder="全局搜索关键词…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索知识条目"
        />
        <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>录入</Button>
        <Button variant="secondary" size="sm" onClick={() => setIoOpen(true)}>导入/导出</Button>
        <Button variant="secondary" size="sm" onClick={() => setBackupOpen(true)}>整库备份</Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => handleOpenAgentJobs(checkedIds.size > 0 ? [...checkedIds] : selectedId ? [selectedId] : [])}
        >
          库务任务
        </Button>
      </header>

      {/* 录入弹窗（方案 C §3.5：统一录入弹窗） */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="录入知识条目">
        <EntryCreate scope={effectiveScope} {...(effectiveScope === 'work' && workId ? { workId } : {})} onCreated={handleCreated} />
      </Modal>

      {/* Markdown 导入导出面板（方案 C §3.5） */}
      <Modal open={ioOpen} onClose={() => setIoOpen(false)} title="导入 / 导出 Markdown">
        <ImportExport
          scope={effectiveScope}
          onExport={handleExport}
          onImportPreview={handleImportPreview}
          onImportCommit={handleImportCommit}
          loading={ioLoading}
          committing={ioCommitting}
          {...(ioPreview ? { preview: ioPreview } : {})}
          {...(ioError ? { error: ioError } : {})}
        />
      </Modal>

      {/* 整库备份 / 恢复面板（方案 C §3.5） */}
      <Modal open={backupOpen} onClose={() => setBackupOpen(false)} title="整库备份 / 恢复">
        <BackupPanel
          scope={effectiveScope}
          onBackup={handleBackup}
          onRestorePreview={handleRestorePreview}
          onRestoreCommit={handleRestoreCommit}
          loading={backupLoading}
          committing={backupCommitting}
          {...(backupPreview ? { restorePreview: backupPreview } : {})}
          {...(backupError ? { error: backupError } : {})}
        />
      </Modal>

      {/* 库务任务面板（接口契约 §5.7.2 / §5.7.5）：创建 / 进度 / 结果 / apply / dismiss */}
      <Modal open={jobOpen} onClose={() => setJobOpen(false)} title="AI 库务任务">
        <KnowledgeJobPanel
          scope={effectiveScope}
          {...(effectiveScope === 'work' && workId ? { workId } : {})}
          entryIds={jobEntryIds}
          entryTitles={entryTitles}
          onChanged={() => setRefreshTick((tick) => tick + 1)}
        />
      </Modal>

      {/* 批量删除确认（方案 C §3.4）+ 引用预检（M3c-5 T13 / D16） */}
      <Modal open={deleteOpen} onClose={() => !deleteBusy && setDeleteOpen(false)} title="确认删除选中条目">
        <div className="kb-mgr__delete-dialog">
          <p className="kb-mgr__delete-text">
            确定删除已选中的 <strong>{checkedIds.size}</strong> 条知识条目吗？
            删除为软删除，可在回收站恢复。
          </p>
          <DeleteReferencePreview open={deleteOpen} candidates={deleteCandidates} />
          {deleteError && <p className="kb-mgr__delete-error" role="alert">{deleteError}</p>}
          <div className="kb-mgr__delete-actions">
            <Button variant="ghost" size="sm" onClick={() => setDeleteOpen(false)} disabled={deleteBusy}>保留</Button>
            <Button variant="danger" size="sm" onClick={() => { void handleBatchDelete(); }} loading={deleteBusy}>
              {deleteBusy ? '删除中…' : '确认删除'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 取消引用二次确认（D-1 裁决 B：仅解除作品引用，不删知识库原文） */}
      <Modal open={cancelRef !== undefined} onClose={() => !cancelRefBusy && setCancelRef(undefined)} title="取消引用">
        <div className="kb-mgr__delete-dialog">
          <p className="kb-mgr__delete-text">
            确定从当前作品移除《{cancelRef?.title || '未命名条目'}》的引用吗？
            取消引用只解除本作品的引用关系，不会删除知识库中的原文。
          </p>
          {cancelRefError && <p className="kb-mgr__delete-error" role="alert">{cancelRefError}</p>}
          <div className="kb-mgr__delete-actions">
            <Button variant="ghost" size="sm" onClick={() => setCancelRef(undefined)} disabled={cancelRefBusy}>保留</Button>
            <Button variant="danger" size="sm" onClick={() => { void handleConfirmCancelRef(); }} loading={cancelRefBusy}>
              {cancelRefBusy ? '取消中…' : '确认取消引用'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* 当前不在作品上下文：先选作品再引用 */}
      <Modal
        open={workPickerOpen}
        onClose={() => !referBusy && setWorkPickerOpen(false)}
        title="选择要引用到的作品"
      >
        <div className="kb-mgr__work-picker">
          <p className="kb-mgr__delete-text">当前不在作品上下文，请选择要引用到的作品。</p>
          {worksLoading && <p role="status">正在加载作品…</p>}
          {worksError && <p className="kb-mgr__delete-error" role="alert">{worksError}</p>}
          {!worksLoading && !worksError && works.length === 0 && (
            <p className="kb-mgr__nav-empty">还没有作品，请先创建作品再引用。</p>
          )}
          <ul className="kb-mgr__work-list">
            {works.map((work) => (
              <li key={work.id}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={referBusy !== undefined}
                  onClick={() => handlePickWork(work)}
                >
                  {work.title || '未命名作品'}
                </Button>
              </li>
            ))}
          </ul>
          {referenceError && <p className="kb-mgr__delete-error" role="alert">{referenceError}</p>}
        </div>
      </Modal>

      {/* 标签管理面板（M3c-5 T08；仅在 knowledge-tag-v2 开关开启时可用） */}
      {tagGovernanceEnabled && (
        <Modal open={tagMgrOpen} onClose={() => setTagMgrOpen(false)} title="标签管理">
          <TagManager
            scope={effectiveScope}
            {...(workId ? { workId } : {})}
            onClose={() => setTagMgrOpen(false)}
            onTagsChanged={() => setTagCloudTick((tick) => tick + 1)}
          />
        </Modal>
      )}

      {/* 主体三栏 */}
      <div className="kb-mgr__body">
        {/* 左导航 */}
        <nav className={`kb-mgr__nav${navCollapsed ? ' kb-mgr__nav--collapsed' : ''}`} aria-label="知识库导航">
          <button
            type="button"
            className="kb-mgr__nav-toggle"
            onClick={() => setNavCollapsed((v) => !v)}
            aria-label={navCollapsed ? '展开导航' : '收起导航'}
          >
            {navCollapsed ? '»' : '«'}
          </button>
          {!navCollapsed && (
            <>
              <div className="kb-mgr__nav-section">
                <p className="kb-mgr__nav-heading">类型筛选</p>
                <div className="kb-mgr__type-list">
                  <button
                    type="button"
                    className={`kb-mgr__type-item${activeTypes.length === 0 ? ' kb-mgr__type-item--active' : ''}`}
                    onClick={() => applyPanelTypes([])}
                  >
                    全部 <span className="kb-mgr__type-count">{state.total}</span>
                  </button>
                  {ALL_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className={`kb-mgr__type-item${activeTypes.includes(type) ? ' kb-mgr__type-item--active' : ''}`}
                      onClick={() => applyPanelTypes([type])}
                    >
                      {TYPE_META[type].label}
                      <span className="kb-mgr__type-count">{typeCounts[type]}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="kb-mgr__nav-section">
                <div className="kb-mgr__nav-heading-row">
                  <p className="kb-mgr__nav-heading">标签</p>
                  {tagGovernanceEnabled && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="kb-mgr__nav-tag-mgr"
                      onClick={() => setTagMgrOpen(true)}
                      aria-label="管理标签"
                    >
                      管理
                    </Button>
                  )}
                </div>
                {tags.length > 0 ? (
                  <div className="kb-mgr__tag-cloud">
                    {tags.slice(0, 20).map((tag) => (
                      <button
                        key={tag.id}
                        type="button"
                        className={`kb-mgr__tag-chip${activeTagIds.includes(tag.id) ? ' kb-mgr__tag-chip--active' : ''}`}
                        title={`${tag.name} (${tag.entry_count})`}
                        aria-pressed={activeTagIds.includes(tag.id)}
                        onClick={() => togglePanelTag(tag.id)}
                      >
                        {tag.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="kb-mgr__nav-empty">暂无标签</p>
                )}
                {activeTagIds.length > 0 && (
                  <button type="button" className="kb-mgr__tag-clear" onClick={clearPanelTags}>
                    清除标签筛选
                  </button>
                )}
              </div>
              <div className="kb-mgr__nav-section">
                <p className="kb-mgr__nav-heading">收藏与置顶</p>
                <p className="kb-mgr__nav-empty">收藏与置顶条目将在此快捷展示</p>
              </div>
            </>
          )}
        </nav>

        {/* 中间列表 */}
        <section className="kb-mgr__list" aria-label="知识条目列表">
          {showRefsPane && (
            <div className="kb-mgr__panes" role="tablist" aria-label="作品库分区">
              <button
                type="button"
                role="tab"
                aria-selected={paneIsLibrary}
                className={`kb-mgr__pane-btn${paneIsLibrary ? ' kb-mgr__pane-btn--active' : ''}`}
                onClick={() => setActivePane('library')}
              >
                全部 <span className="kb-mgr__type-count">{state.total}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activePane === 'refs'}
                className={`kb-mgr__pane-btn${activePane === 'refs' ? ' kb-mgr__pane-btn--active' : ''}`}
                onClick={() => setActivePane('refs')}
              >
                引用 <span className="kb-mgr__type-count">{workRefs.length}</span>
              </button>
            </div>
          )}

          {paneIsLibrary ? (
            <>
              <div className="kb-mgr__toolbar">
                <KnowledgeSearchBar
                  key={`${effectiveScope}|${workId ?? ''}`}
                  inputId="kb-mgr-list-search"
                  label="列表关键词"
                  placeholder="关键词搜索…（支持 tag: / type:）"
                  inputClassName="kb-mgr__toolbar-search"
                  initialValue={keyword}
                  onSearch={handleSearchQuery}
                  scope={effectiveScope}
                  {...(workId !== undefined ? { workId } : {})}
                />
                <select
                  className="kb-mgr__select"
                  value={activeTypes.length === 1 ? (activeTypes[0] ?? 'all') : activeTypes.length > 1 ? '__multi__' : 'all'}
                  onChange={(e) => {
                    const value = e.target.value;
                    applyPanelTypes(isEntryType(value) ? [value] : []);
                  }}
                  aria-label="类型多选"
                >
                  <option value="all">全部类型</option>
                  {activeTypes.length > 1 && <option value="__multi__">已选 {activeTypes.length} 类</option>}
                  {ALL_TYPES.map((t) => <option key={t} value={t}>{TYPE_META[t].label}</option>)}
                </select>
                <select
                  className="kb-mgr__select"
                  value={sortField}
                  onChange={(e) => setSortField(e.target.value as SortField)}
                  aria-label="排序"
                >
                  <option value="updated_at">按更新时间</option>
                  <option value="created_at">按创建时间</option>
                  <option value="title">按标题</option>
                </select>
                <select
                  className="kb-mgr__select"
                  value={timeRange ?? ''}
                  onChange={(e) => setTimeRange(e.target.value ? (e.target.value as TimeRange) : undefined)}
                  aria-label="时间范围"
                >
                  <option value="">全部时间</option>
                  <option value="today">今天</option>
                  <option value="7d">近 7 天</option>
                  <option value="30d">近 30 天</option>
                  <option value="custom">自定义</option>
                </select>
                {timeRange === 'custom' && (
                  <>
                    <input
                      type="date"
                      className="kb-mgr__select"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      aria-label="自定义开始日期"
                    />
                    <span className="kb-mgr__type-count">至</span>
                    <input
                      type="date"
                      className="kb-mgr__select"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      aria-label="自定义结束日期"
                    />
                  </>
                )}
                {activeTagIds.length > 0 && (
                  <button type="button" className="kb-mgr__tag-clear" onClick={clearPanelTags}>
                    ✕ 标签筛选{activeTagIds.length > 1 ? `（${activeTagIds.length}）` : ''}
                  </button>
                )}
                {/* W18 T05：三档密度分段控件（作者本机记忆；切换不重新请求列表） */}
                {previewEnabled && (
                  <div className="kb-mgr__density" role="radiogroup" aria-label="列表密度">
                    {KNOWLEDGE_DENSITY_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={effectiveDensity === option.value}
                        className={`kb-mgr__density-btn${effectiveDensity === option.value ? ' kb-mgr__density-btn--active' : ''}`}
                        onClick={() => handleDensityChange(option.value)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
                <span className="kb-mgr__type-count">共 {state.total} 条</span>
              </div>

              {checkedIds.size > 0 && (
                <div className="kb-mgr__batch" role="toolbar" aria-label="批量操作">
                  <span className="kb-mgr__batch-count">已选 {checkedIds.size} 条</span>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => { void handleBatchReference(); }}
                    disabled={!workId || batchBusy !== false}
                    title={workId ? '把勾选条目收录到当前作品的引用集' : '全局库没有当前作品，无法收录'}
                  >
                    {batchBusy === 'reference' ? '收录中…' : '收录到当前作品'}
                  </Button>
                  {!workId && (
                    <span className="kb-mgr__batch-hint" data-testid="kb-batch-ref-hint">
                      全局库不关联作品，请从作品工作台进入本页后再收录。
                    </span>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => { void handleExport('selection'); }} disabled={batchBusy !== false}>
                    {batchBusy === 'export' ? '导出中…' : '导出选中'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => { void handleBatchFavorite(); }} disabled={batchBusy !== false}>
                    {batchBusy === 'favorite' ? '收藏中…' : '收藏'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleOpenAgentJobs([...checkedIds])}
                    disabled={batchBusy !== false}
                  >
                    库务任务
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => {
                    setDeleteCandidates(
                      state.items
                        .filter((item) => checkedIds.has(item.id))
                        .map((item) => ({ id: item.id, title: item.title }))
                    );
                    setDeleteError(undefined);
                    setDeleteOpen(true);
                  }} disabled={batchBusy !== false}>
                    删除
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setCheckedIds(new Set())}>取消</Button>
                </div>
              )}

              {batchResult && (
                <div className="kb-mgr__batch-result" role="status">
                  <p>
                    {batchResult.action === 'favorite' && `收藏完成：成功 ${batchResult.succeeded} 条`}
                    {batchResult.action === 'delete' && `删除完成：成功 ${batchResult.succeeded} 条`}
                    {batchResult.action === 'export' && `导出完成：成功 ${batchResult.succeeded} 条`}
                    {batchResult.action === 'reference' && `收录完成：成功 ${batchResult.succeeded} 条`}
                    {batchResult.failed.length > 0 &&
                      `${batchResult.action === 'reference' ? '，未收录' : '，失败'} ${batchResult.failed.length} 条`}
                  </p>
                  {batchResult.failed.length > 0 && (
                    <ul className="kb-mgr__batch-result-failed">
                      {batchResult.failed.map((f, i) => (
                        <li key={`${f.id}-${i}`}>{f.id ? (entryTitles[f.id] ?? f.id) : '请求'}：{f.message}</li>
                      ))}
                    </ul>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => setBatchResult(undefined)}>知道了</Button>
                </div>
              )}

              {state.loading ? (
                <div className="kb-mgr__state" role="status">
                  <Spinner label="正在加载知识条目…" />
                </div>
              ) : state.items.length === 0 ? (
                <div className="kb-mgr__state">
                  <p className="kb-mgr__state-text">还没有知识条目，点击「录入」开始。</p>
                </div>
              ) : (
                <div
                  className={`kb-mgr__cards kb-mgr__cards--${effectiveDensity}${virtualEnabled ? ' kb-mgr__cards--virtual' : ''}`}
                  ref={listRef}
                  onScroll={handleListScroll}
                  style={virtualEnabled ? ({ '--kb-row-height': `${cardRowHeight}px` } as CSSProperties) : undefined}
                >
                  {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 虚拟滚动列表的键盘导航容器：方向键滚动入口由该 group 承载 */}
                  <div
                    className="kb-mgr__listbox"
                    role="group"
                    aria-label="知识条目列表"
                    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 同上：group 容器需可聚焦作为键盘导航入口
                    tabIndex={0}
                    onKeyDown={handleListKeyDown}
                  >
                    {listWindow && listWindow.paddingTop > 0 && (
                      <div style={{ height: listWindow.paddingTop }} aria-hidden="true" />
                    )}
                    {visibleItems.map((item) => (
                      <EntryCard
                        key={item.id}
                        item={item}
                        selected={selectedId === item.id}
                        checked={checkedIds.has(item.id)}
                        density={effectiveDensity}
                        previewEnabled={previewEnabled}
                        onSelect={() => {
                          handleSelectEntry(item.id);
                          listRef.current?.querySelector<HTMLElement>('.kb-mgr__listbox')?.focus();
                        }}
                        onToggleCheck={() => {
                          setCheckedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          });
                        }}
                      />
                    ))}
                    {listWindow && listWindow.paddingBottom > 0 && (
                      <div style={{ height: listWindow.paddingBottom }} aria-hidden="true" />
                    )}
                  </div>
                  {/* T2.2：命中序号写入读屏文案（选中态同时由卡片的 aria-current 标记） */}
                  {selectedIndex >= 0 && (
                    <p className="kb-mgr__sr-only" role="status" aria-live="polite">
                      第 {selectedIndex + 1} / {state.items.length} 条：{state.items[selectedIndex]?.title ?? ''}
                    </p>
                  )}
                  <div className="kb-mgr__pager" data-testid="kb-pager">
                    {loadingMore ? (
                      <Spinner label="正在加载更多…" />
                    ) : loadMoreError ? (
                      <>
                        <p className="kb-mgr__pager-text kb-mgr__pager-text--error" role="alert">
                          加载更多失败：{loadMoreError}
                        </p>
                        <Button variant="secondary" size="sm" onClick={loadMore}>重试</Button>
                      </>
                    ) : state.nextCursor ? (
                      <Button variant="secondary" size="sm" onClick={loadMore}>加载更多</Button>
                    ) : (
                      <p className="kb-mgr__pager-text">已加载全部 {state.total} 条</p>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="kb-mgr__refs-pane" data-testid="kb-refs-pane">
              {refsLoading ? (
                <div className="kb-mgr__state" role="status">
                  <Spinner label="正在加载引用条目…" />
                </div>
              ) : refsError ? (
                <div className="kb-mgr__state">
                  <p className="kb-mgr__state-text" role="alert">{refsError}</p>
                </div>
              ) : workRefs.length === 0 ? (
                <div className="kb-mgr__state">
                  <p className="kb-mgr__state-text">
                    当前作品还没有引用条目，可在全局库条目详情里「引用到作品」。
                  </p>
                </div>
              ) : (
                <>
                  <div className="kb-mgr__toolbar">
                    <span className="kb-mgr__type-count">共 {workRefs.length} 条引用</span>
                  </div>
                  <div className="kb-mgr__cards kb-mgr__cards--comfortable">
                    {workRefs.map((ref) => (
                      <RefCard
                        key={ref.ref_id ?? ref.id}
                        item={ref}
                        onCancel={handleRequestCancelRef}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        {/* 右侧详情 */}
        {!detailCollapsed ? (
          <DetailPanel
            detail={state.detail}
            loading={state.detailLoading}
            onClose={() => setDetailCollapsed(true)}
            onToggleFavorite={handleToggleFavorite}
            onOpenAgentJobs={(entryId) => handleOpenAgentJobs([entryId])}
            actions={{
              exporting: exportBusy,
              referring: referBusy !== undefined,
              referencedRefId: state.detail ? referencedRefIds.get(state.detail.id) : undefined,
              notice: referenceNotice,
              error: referenceError ?? exportError,
              onExportMarkdown: () => { void handleExportMarkdown(); },
              onReference: handleReference,
              onCancelReference: handleRequestCancelRef
            }}
            promoteNotice={promoteNotice}
            onPromoted={handlePromoted}
            editing={detailDraft !== null && state.detail !== null && detailDraft.entryId === state.detail.id}
            draft={detailDraft}
            saving={draftSaving}
            saveError={draftError}
            saveNotice={draftNotice}
            onStartEdit={handleStartEdit}
            onCancelEdit={handleCancelEdit}
            onDraftChange={handleDraftChange}
            onSave={() => { void saveDetailDraft(); }}
          />
        ) : (
          <button
            type="button"
            className="kb-mgr__detail-toggle"
            onClick={() => setDetailCollapsed(false)}
            aria-label="展开详情"
            style={{ writingMode: 'vertical-rl', padding: 8 }}
          >
            « 详情
          </button>
        )}
      </div>

      {/* 未保存切换条目：保存 / 不保存 / 取消（方案 C §3.4 第 8 条） */}
      <Modal
        open={pendingEntryId !== null}
        onClose={() => setPendingEntryId(null)}
        title="未保存的修改"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setPendingEntryId(null)}>取消</Button>
            <Button variant="secondary" size="sm" onClick={handleDiscardAndSwitch}>不保存</Button>
            <Button variant="primary" size="sm" onClick={() => void handleSaveAndSwitch()} loading={draftSaving}>保存并切换</Button>
          </>
        }
      >
        <p>当前条目有未保存的修改，切换后将丢失。</p>
        {draftError ? <p role="alert">{draftError}</p> : null}
      </Modal>
    </main>
  );
}
