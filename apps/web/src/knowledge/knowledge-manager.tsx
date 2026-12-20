import { useCallback, useDeferredValue, useEffect, useMemo, useReducer, useState, type JSX } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Badge, Spinner, Modal } from '@storyforge/ui';
import type {
  KnowledgeConflictPolicy,
  KnowledgeEntryDetail,
  KnowledgeEntryFlag,
  KnowledgeEntryOutline,
  KnowledgeEntrySummary,
  KnowledgeEntryType,
  KnowledgeImportPreviewResponse,
  KnowledgeRestorePreviewResponse,
  KnowledgeScope,
  KnowledgeTag
} from '@storyforge/contracts';
import {
  KNOWLEDGE_TYPE_GROUPS,
  knowledgeTypeLabel,
  type KnowledgeTypeGroup
} from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import { knowledgeInitialState, knowledgeReducer, knowledgeErrorMessage, type KnowledgeState } from './knowledge-state';
import { readFeatureFlag } from '../editor/feature-flags';
import { TagManager } from './tag-manager';
import { EntryCreate } from './entry-create';
import { ImportExport, type ExportRange } from './import-export';
import { BackupPanel } from './backup-panel';
import { KnowledgeJobPanel } from './knowledge-job-panel';
import { StructuredTemplate } from './structured-template';
import { useDeleteReferences, useEntryReferences, refsFeatureEnabled } from './entry-references';
import {
  KNOWLEDGE_DENSITY_OPTIONS,
  densityLimits,
  readKnowledgeDensity,
  writeKnowledgeDensity,
  type KnowledgeDensity
} from './knowledge-density';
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
  action: 'favorite' | 'delete' | 'export';
  succeeded: number;
  failed: Array<{ id: string; message: string }>;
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

function DetailPanel({ detail, loading, onClose, onToggleFavorite, onOpenAgentJobs }: {
  detail: KnowledgeEntryDetail | null;
  loading: boolean;
  onClose: () => void;
  onToggleFavorite: (detail: KnowledgeEntryDetail) => void;
  /** 接口契约 §5.7.2：以当前条目发起库务任务 */
  onOpenAgentJobs: (entryId: string) => void;
}): JSX.Element {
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
  return (
    <aside className="kb-mgr__detail" aria-label="知识条目详情">
      <div className="kb-mgr__detail-head">
        <h3 className="kb-mgr__detail-title">{detail.title}</h3>
        <button type="button" className="kb-mgr__detail-close" aria-label="关闭详情" onClick={onClose}>✕</button>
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
            ? <StructuredTemplate entryType={detail.entry_type} structured={detail.structured} />
            : <p className="kb-mgr__field kb-mgr__field--secondary">尚无结构化内容，状态：{detail.structure_status}。</p>}
        </DetailBlock>

        {detail.entry_type === 'novel' && detail.outline && <OutlineTree outline={detail.outline} />}
      </div>
      <div className="kb-mgr__actions">
        <Button variant="secondary" size="sm" onClick={() => onToggleFavorite(detail)}>
          {detail.favorite ? '取消收藏' : '收藏'}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => onOpenAgentJobs(detail.id)}>
          AI 库务
        </Button>
        <Button variant="secondary" size="sm">导出 Markdown</Button>
        <Button variant="primary" size="sm">引用到作品</Button>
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
  return (
    <article
      className={`kb-mgr__card${selected ? ' kb-mgr__card--selected' : ''}${checked ? ' kb-mgr__card--checked' : ''}`}
      data-entry-id={item.id}
      data-density={density}
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
    >
      <div className="kb-mgr__card-top">
        <input
          type="checkbox"
          className="kb-mgr__card-check"
          checked={checked}
          onChange={onToggleCheck}
          onClick={(e) => e.stopPropagation()}
          aria-label={`选中 ${item.title}`}
        />
        <TypeIcon type={item.entry_type} />
        <span className={`kb-mgr__card-title${density === 'comfortable' ? ' kb-mgr__card-title--wrap' : ''}`}>{item.title}</span>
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
  const [activeType, setActiveType] = useState<KnowledgeEntryType | 'all'>(() => {
    const first = urlType.split(',').filter((value) => value.length > 0)[0];
    return isEntryType(first) ? first : 'all';
  });
  const [tags, setTags] = useState<KnowledgeTag[]>([]);
  const [keyword, setKeyword] = useState(() => urlKeyword);
  const [sortField, setSortField] = useState<SortField>(() => (isSortField(urlSort) ? urlSort : 'updated_at'));
  // R14：时间范围（服务端 time_from/time_to；'today'|'7d'|'30d'|'custom'|undefined）与标签云点击筛选
  const [timeRange, setTimeRange] = useState<TimeRange | undefined>(() => (isTimeRange(urlTimeRange) ? urlTimeRange : undefined));
  const [activeTag, setActiveTag] = useState<string | undefined>(() => (urlTag ? urlTag : undefined));
  const [customFrom, setCustomFrom] = useState(() => (urlTimeRange === 'custom' ? urlTimeFrom : ''));
  const [customTo, setCustomTo] = useState(() => (urlTimeRange === 'custom' ? urlTimeTo : ''));
  // R14：批量收藏进度与逐条结果提示
  const [batchBusy, setBatchBusy] = useState<false | 'favorite' | 'delete' | 'export'>(false);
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

  // R14：关键词 300ms 防抖（useDeferredValue 延迟触发，筛选 effect 只依赖防抖值）
  const deferredKeyword = useDeferredValue(keyword);

  // 加载列表（筛选变化即时请求；关键词经防抖，时间范围/标签作为服务端参数）
  useEffect(() => {
    let cancelled = false;
    dispatch({ type: 'LIST_LOADING' });
    const types = activeType === 'all' ? undefined : [activeType];
    const timeFrom = timeRangeFrom(timeRange, customFrom);
    const timeTo = timeRangeTo(timeRange, customTo);
    knowledgeClient.listEntries({
      scope: effectiveScope,
      work_id: workId,
      keyword: deferredKeyword || undefined,
      types,
      tag_ids: activeTag ? [activeTag] : undefined,
      time_field: sortField === 'title' ? 'updated_at' : sortField,
      ...(timeFrom !== undefined ? { time_from: timeFrom } : {}),
      ...(timeTo !== undefined ? { time_to: timeTo } : {}),
      limit: 50
    }).then((res) => {
      if (cancelled) return;
      const cacheKey = [effectiveScope, workId ?? '', deferredKeyword, types?.join(',') ?? '', activeTag ?? '', timeFrom ?? ''].join('|');
      dispatch({ type: 'LIST_LOADED', items: res.items, nextCursor: res.next_cursor, total: res.total, cacheKey });
    }).catch(() => {
      if (!cancelled) dispatch({ type: 'LIST_ERROR', message: '加载失败' });
    });
    return () => { cancelled = true; };
  }, [effectiveScope, workId, activeType, deferredKeyword, sortField, activeTag, timeRange, customFrom, customTo, refreshTick]);

  // R14：筛选状态写入 URL（q/type/time_range/tag），支持直达还原与分享；不残留脏参数
  // A-11：补排序与自定义时间范围（time_from/time_to），刷新/回退后与当前筛选一致
  useEffect(() => {
    const params = new URLSearchParams(searchParams);
    const nextKeyword = keyword.trim();
    if (nextKeyword) params.set('q', nextKeyword);
    else params.delete('q');
    if (activeType !== 'all') params.set('type', activeType);
    else params.delete('type');
    if (timeRange) params.set('time_range', timeRange);
    else params.delete('time_range');
    if (activeTag) params.set('tag', activeTag);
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
  }, [keyword, activeType, timeRange, activeTag, sortField, customFrom, customTo, searchParams, setSearchParams]);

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

  const handleScopeChange = useCallback((next: KnowledgeScope) => {
    dispatch({ type: 'SCOPE_SET', scope: next, ...(next === 'work' && urlWorkId ? { workId: urlWorkId } : {}) });
    setSelectedId(null);
    setCheckedIds(new Set());
    setActiveType('all');
    setKeyword('');
    setTimeRange(undefined);
    setActiveTag(undefined);
    setCustomFrom('');
    setCustomTo('');
  }, [urlWorkId]);

  const handleToggleFavorite = useCallback((detail: KnowledgeEntryDetail) => {
    knowledgeClient.setEntryFlags(detail.id, { favorite: !detail.favorite }).catch(() => {
      // 静默失败，保持一致性由下次加载修正
    });
  }, []);

  // 库务任务（接口契约 §5.7.2）：条目来源为详情单条或勾选批量，工具与范围在面板内选择
  const handleOpenAgentJobs = useCallback((ids: string[]) => {
    setJobEntryIds(ids);
    setJobOpen(true);
  }, []);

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
    // 触发列表重载（activeType 归位后由筛选 effect 自动拉取）
    setActiveType('all');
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
      setActiveType('all');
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
      setActiveType('all');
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
      setActiveType('all');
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
      setActiveType('all');
    } catch (cause) {
      setBatchResult({ action: 'favorite', succeeded: 0, failed: [{ id: '', message: knowledgeErrorMessage(cause) }] });
    } finally {
      setBatchBusy(false);
    }
  }, [checkedIds, effectiveScope, workId, batchBusy]);

  const typeCounts = useMemo(() => {
    const counts = Object.fromEntries(ALL_TYPES.map((t) => [t, 0])) as Record<KnowledgeEntryType, number>;
    for (const item of state.items) counts[item.entry_type] += 1;
    return counts;
  }, [state.items]);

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
                    className={`kb-mgr__type-item${activeType === 'all' ? ' kb-mgr__type-item--active' : ''}`}
                    onClick={() => setActiveType('all')}
                  >
                    全部 <span className="kb-mgr__type-count">{state.total}</span>
                  </button>
                  {ALL_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className={`kb-mgr__type-item${activeType === type ? ' kb-mgr__type-item--active' : ''}`}
                      onClick={() => setActiveType(type)}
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
                        className={`kb-mgr__tag-chip${activeTag === tag.id ? ' kb-mgr__tag-chip--active' : ''}`}
                        title={`${tag.name} (${tag.entry_count})`}
                        aria-pressed={activeTag === tag.id}
                        onClick={() => setActiveTag((prev) => (prev === tag.id ? undefined : tag.id))}
                      >
                        {tag.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="kb-mgr__nav-empty">暂无标签</p>
                )}
                {activeTag && (
                  <button type="button" className="kb-mgr__tag-clear" onClick={() => setActiveTag(undefined)}>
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
          <div className="kb-mgr__toolbar">
            <input
              type="search"
              className="kb-mgr__toolbar-search"
              placeholder="关键词搜索…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              aria-label="列表关键词"
            />
            <select
              className="kb-mgr__select"
              value={activeType}
              onChange={(e) => setActiveType(e.target.value as KnowledgeEntryType | 'all')}
              aria-label="类型多选"
            >
              <option value="all">全部类型</option>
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
            {activeTag && (
              <button type="button" className="kb-mgr__tag-clear" onClick={() => setActiveTag(undefined)}>
                ✕ 标签筛选
              </button>
            )}
            {/* W18 T05：三档密度分段控件（作者本机记忆；切换不重新请求列表） */}
            {previewEnabled && (
              <div className="kb-mgr__density" role="group" aria-label="列表密度">
                {KNOWLEDGE_DENSITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`kb-mgr__density-btn${effectiveDensity === option.value ? ' kb-mgr__density-btn--active' : ''}`}
                    aria-pressed={effectiveDensity === option.value}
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
                {batchResult.failed.length > 0 && `，失败 ${batchResult.failed.length} 条`}
              </p>
              {batchResult.failed.length > 0 && (
                <ul className="kb-mgr__batch-result-failed">
                  {batchResult.failed.map((f, i) => (
                    <li key={`${f.id}-${i}`}>{f.id ? f.id : '请求'}: {f.message}</li>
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
            <div className={`kb-mgr__cards kb-mgr__cards--${effectiveDensity}`}>
              {state.items.map((item) => (
                <EntryCard
                  key={item.id}
                  item={item}
                  selected={selectedId === item.id}
                  checked={checkedIds.has(item.id)}
                  density={effectiveDensity}
                  previewEnabled={previewEnabled}
                  onSelect={() => { setSelectedId(item.id); setDetailCollapsed(false); }}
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
    </main>
  );
}
