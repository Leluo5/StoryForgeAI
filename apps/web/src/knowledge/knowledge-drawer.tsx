// ============================================================================
// M3c-3 知识库 · 写作工作台抽屉（方案 D）
// 依据：docs/01-产品与设计/知识库工作台抽屉设计-方案D.md
//
// 职责：380px 左侧滑出抽屉，服务「边写边查、快速引用」——
//       头部（标题 + 全屏管理 →）/ 库切换（本作品·全局）/ 搜索（防抖）/
//       类型·标签 Chip 筛选 / 紧凑卡片列表 / 抽屉内简易详情 /
//       固定底部操作区（快速录入 + 导入 Markdown）。
// 与方案 C 协作：跳转全页携带 ?q=&type=&entry= 保留当前筛选；
//               两者共用 knowledgeClient 与列表缓存（CACHE_INVALIDATE 刷新）。
// 作品库隔离：workId 为唯一来源（工作台 URL 参数），scope=work 时按作品引用关系隔离。
// ============================================================================

import { forwardRef, useCallback, useEffect, useImperativeHandle, useReducer, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Modal } from '@storyforge/ui';
import type {
  KnowledgeEntryType,
  KnowledgeImportPreviewResponse,
  KnowledgeScope,
  KnowledgeTag
} from '@storyforge/contracts';
import type { KnowledgeImportCommitResult } from './knowledge-client';
import {
  knowledgeInitialState,
  knowledgeReducer,
  knowledgeCacheKey,
  knowledgeErrorMessage,
  type KnowledgeState
} from './knowledge-state';
import { knowledgeClient } from './knowledge-client';
import { KnowledgeSearchBar } from './knowledge-search-bar';
import type { ResolvedKnowledgeQuery } from './knowledge-query';
import { EntryCreate } from './entry-create';
import { ImportExport } from './import-export';
import { DrawerEntryCard } from './drawer-entry-card';
import { DrawerEntryPreview } from './drawer-entry-preview';
import { generationSelectionStore } from '../workbench/generation-selection';
import {
  RecommendationPanel,
  type RecommendationContextSource
} from '../workbench/recommendation/recommendation-panel';
import { readAllFeatureFlags } from '../editor/feature-flags';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import './knowledge-drawer.css';

/** 搜索防抖时长（方案 D §3.2 关键词即时搜索） */
const SEARCH_DEBOUNCE_MS = 300;
/** 引用成功高亮时长 */
const HIGHLIGHT_MS = 1800;
/** 列表单次条数：注册表 interface.knowledge_list_limit 的默认值，作者覆盖优先 */
const LIST_LIMIT = 50;

// R15：抽屉宽度可配置（方案 D §5.4）——360~420px 可调，localStorage 持久化
const DRAWER_WIDTH_MIN = 360;
const DRAWER_WIDTH_MAX = 420;
const DRAWER_WIDTH_DEFAULT = 380;
const DRAWER_WIDTH_STORAGE_KEY = 'kb-drawer-width';

function clampDrawerWidth(value: number): number {
  if (!Number.isFinite(value)) return DRAWER_WIDTH_DEFAULT;
  return Math.min(DRAWER_WIDTH_MAX, Math.max(DRAWER_WIDTH_MIN, Math.round(value)));
}

function loadDrawerWidth(fallback: number): number {
  const stored = readStoredDrawerWidth();
  return clampDrawerWidth(stored ?? fallback);
}

/** 读取本机拖拽记忆；没有则返回 null，交给设置面板默认宽度 */
function readStoredDrawerWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(DRAWER_WIDTH_STORAGE_KEY);
    if (raw === null || raw === '') return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const TYPE_CHIPS: Array<{ value: KnowledgeEntryType; label: string }> = [
  { value: 'article', label: '文章' },
  { value: 'paper', label: '论文' },
  { value: 'novel', label: '小说' },
  { value: 'inspiration', label: '灵感' },
  { value: 'setting', label: '设定集' }
];

// R15：类型 Chip 合法值集合（用于 URL ?type= 直达还原的过滤）
const TYPE_CHIP_VALUES = TYPE_CHIPS.map((chip) => chip.value);

type PanelMode = 'create' | 'import';

/** 命令式句柄：工作台顶部「知识库」按钮用 ref.open() 滑出抽屉 */
export interface KnowledgeDrawerHandle {
  /** 打开抽屉；可选 entryId 定位到该条目（推荐面板「查看」用） */
  open: (entryId?: string) => void;
  close: () => void;
}

interface Props {
  /** 当前作品 id；为 null 时抽屉只允许全局素材库（无作品上下文） */
  workId: string | null;
  onClose?: () => void;
  /** W21 T03：作为左栏页签面板内嵌渲染（不弹 dialog，不显示宽度/关闭按钮） */
  embedded?: boolean;
  /**
   * D-5=A（T3.2）：抽屉内嵌推荐条。上下文由工作台按当前章节/场景角色下发，
   * 与右栏推荐共用同一 `RecommendationPanel` 与 `fetchRecommend` 数据层（surface='drawer'）。
   * 仅在抽屉打开且开关开启时挂载——关闭态零请求。
   */
  recommendation?: DrawerRecommendationSource;
}

/** 抽屉推荐条的数据来源（工作台注入，抽屉不自行拼请求） */
export interface DrawerRecommendationSource {
  enabled: boolean;
  chapterId: string | null;
  context: RecommendationContextSource;
  contextVersion: number;
}

/** 抽屉内部筛选（在 knowledgeReducer 之外，供 Chip 行即时切换） */
interface DrawerFilters {
  keyword: string;
  types: KnowledgeEntryType[];
  tagIds: string[];
}

/** 抽屉筛选 → 方案 C 全页 URL（尽量保留当前筛选状态，方案 D §7） */
function buildManageHref(filters: DrawerFilters, entryId: string | null): string {
  const params = new URLSearchParams();
  if (filters.keyword.trim()) params.set('q', filters.keyword.trim());
  if (filters.types.length > 0) params.set('type', filters.types.join(','));
  if (entryId) params.set('entry', entryId);
  const qs = params.toString();
  return qs ? `/knowledge?${qs}` : '/knowledge';
}

/**
 * 写作工作台知识库抽屉（方案 D）。
 *
 * 左缘 380px 滑出，主内容区不被替换；Esc / 关闭按钮归还焦点到「知识库」触发按钮。
 */
export const KnowledgeDrawer = forwardRef<KnowledgeDrawerHandle, Props>(function KnowledgeDrawer(
  { workId, onClose, embedded = false, recommendation },
  ref
) {
  // R15：筛选状态 URL 记忆（方案 D §5.4）——打开时从 ?q=&type= 直达还原，变化写回
  const [searchParams, setSearchParams] = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const urlTypes = (searchParams.get('type') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is KnowledgeEntryType => TYPE_CHIP_VALUES.includes(s as KnowledgeEntryType));

  const [state, dispatch] = useReducer(knowledgeReducer, knowledgeInitialState, (init): KnowledgeState => ({
    ...init,
    // 有作品上下文时默认「本作品」库（方案 D §4.1），否则回退全局库
    scope: workId ? 'work' : 'global',
    ...(workId ? { workId } : {})
  }));

  // R15：宽度可配置 + localStorage 记忆（360~420 夹取）；
  // W28 T06：没有本机拖拽记忆时，以设置面板的默认宽度为准
  const configuredWidth = useFeatureSettingNumber('interface.knowledge_drawer_default_width', DRAWER_WIDTH_DEFAULT);
  const hasStoredWidth = useRef(readStoredDrawerWidth() !== null);
  const [width, setWidth] = useState<number>(() => loadDrawerWidth(configuredWidth));
  // W28 T06：搜索防抖由设置面板控制（interface.knowledge_search_debounce_ms），缺省 300ms
  const searchDebounceMs = useFeatureSettingNumber('interface.knowledge_search_debounce_ms', SEARCH_DEBOUNCE_MS);
  // W28 P1：列表单次条数读运行时生效值（作者覆盖优先，未覆盖用注册表默认 50 条）
  const listLimit = useFeatureSettingNumber('interface.knowledge_list_limit', LIST_LIMIT);

  const [filters, setFilters] = useState<DrawerFilters>({ keyword: urlQuery, types: urlTypes, tagIds: [] });
  const [tags, setTags] = useState<KnowledgeTag[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const [ioPreview, setIoPreview] = useState<KnowledgeImportPreviewResponse | null>(null);
  const [ioLoading, setIoLoading] = useState(false);
  const [ioError, setIoError] = useState<string | null>(null);
  const [ioCommitting, setIoCommitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [referencedId, setReferencedId] = useState<string | null>(null);
  const [referencingId, setReferencingId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** dialog 是否处于打开态（打开后才拉列表 / 标签，关闭后停止请求）；内嵌页签恒为打开 */
  const [opened, setOpened] = useState(embedded);

  // M3c-5 T10：生成前知识注入开关——关闭时抽屉卡片不渲染「加入生成」（D18，行为与改造前一致）
  const injectionEnabled = Boolean(workId) && readAllFeatureFlags()['knowledge-injection'];
  /** 卡片「加入生成」：条目标题/类型取自抽屉当前列表条目，写入本轮待带入条目 store */
  const handleAddToGeneration = useCallback(
    (entryId: string): void => {
      const entry = state.items.find((item) => item.id === entryId);
      generationSelectionStore.dispatch({
        type: 'ADD',
        items: [{ entry_id: entryId, title: entry?.title ?? '', entry_type: entry?.entry_type ?? '' }]
      });
    },
    [state.items]
  );

  const dialogRef = useRef<HTMLDialogElement>(null);
  const toastTimer = useRef<number | null>(null);
  const highlightTimer = useRef<number | null>(null);
  // 推荐面板「查看」：打开后要定位的条目 id（列表加载完成后消费）
  const pendingFocusId = useRef<string | null>(null);
  // M-Rec-1 T06：抽屉保活 —— 关闭时保存列表滚动位置，下次打开恢复（组件不卸载，列表/筛选本就保留）
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listScrollTopRef = useRef(0);

  useImperativeHandle(ref, () => ({
    open(entryId?: string) {
      if (embedded) {
        if (entryId) {
          pendingFocusId.current = entryId;
          setFilters((prev) => ({ ...prev, keyword: '', types: [], tagIds: [] }));
          setOpened(true);
        }
        return;
      }
      const dialog = dialogRef.current;
      if (!dialog) return;
      // 已打开且再次 open(entryId) 时直接定位
      if (dialog.open) {
        if (entryId) {
          pendingFocusId.current = entryId;
          setFilters((prev) => ({ ...prev, keyword: '', types: [], tagIds: [] }));
        }
        return;
      }
      if (entryId) pendingFocusId.current = entryId;
      dialog.showModal();
      setOpened(true);
      // M-Rec-1 T06：恢复上次滚动位置（组件不卸载，列表/筛选保留；仅恢复滚动）
      requestAnimationFrame(() => {
        if (listScrollRef.current) listScrollRef.current.scrollTop = listScrollTopRef.current;
      });
    },
    close() {
      if (embedded) return;
      dialogRef.current?.close();
    }
  }), [embedded]);

  const handleDialogClose = useCallback(() => {
    // M-Rec-1 T06：关闭时保存滚动位置（列表仍挂载，滚动值此刻有效）
    if (listScrollRef.current) listScrollTopRef.current = listScrollRef.current.scrollTop;
    setOpened(false);
    onClose?.();
  }, [onClose]);

  /** scope 回退口径与方案 C 一致：无作品上下文时 work 回退 global */
  const activeScope: KnowledgeScope = state.scope === 'work' && !workId ? 'global' : state.scope;

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  // R15：宽度持久化（localStorage，夹取 360~420）
  const handleWidthChange = useCallback((next: number) => {
    const clamped = clampDrawerWidth(next);
    // 用户手动调宽后，本机记忆优先于设置面板默认值
    hasStoredWidth.current = true;
    setWidth(clamped);
    try {
      window.localStorage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      /* localStorage 不可用时静默（偏好不持久化，不影响本次会话） */
    }
  }, []);

  // 设置加载完成或默认宽度变化时，仅在用户尚未手动调宽时同步
  useEffect(() => {
    if (hasStoredWidth.current) return;
    setWidth(clampDrawerWidth(configuredWidth));
  }, [configuredWidth]);

  // R15：筛选状态写回 URL（?q=&type=；仅抽屉打开时同步，不残留脏参数）
  useEffect(() => {
    if (!opened) return;
    const params = new URLSearchParams(searchParams);
    if (filters.keyword.trim()) params.set('q', filters.keyword.trim());
    else params.delete('q');
    if (filters.types.length > 0) params.set('type', filters.types.join(','));
    else params.delete('type');
    if (params.toString() !== searchParams.toString()) {
      setSearchParams(params, { replace: true });
    }
  }, [opened, filters.keyword, filters.types.join(','), searchParams, setSearchParams]);

  /** 按当前筛选加载列表（复用 T28 列表缓存，避免重复请求） */
  const loadList = useCallback((opts?: { append?: boolean; force?: boolean }) => {
    const cacheKey = knowledgeCacheKey({
      scope: activeScope,
      ...(workId ? { workId } : {}),
      keyword: filters.keyword,
      types: filters.types,
      tagIds: filters.tagIds
    });
    const cached = state.listCache[cacheKey];
    if (!opts?.append && !opts?.force && cached) {
      setListError(null);
      dispatch({ type: 'LIST_LOADED', items: cached.items, nextCursor: cached.nextCursor, total: cached.total, cacheKey });
      return;
    }
    dispatch({ type: 'LIST_LOADING' });
    setListError(null);
    knowledgeClient.listEntries({
      scope: activeScope,
      ...(activeScope === 'work' && workId ? { work_id: workId } : {}),
      ...(filters.keyword ? { keyword: filters.keyword } : {}),
      ...(filters.types.length > 0 ? { types: filters.types } : {}),
      ...(filters.tagIds.length > 0 ? { tag_ids: filters.tagIds } : {}),
      ...(opts?.append && state.nextCursor ? { cursor: state.nextCursor } : {}),
      limit: listLimit
    }).then((res) => {
      const items = opts?.append ? [...state.items, ...res.items] : res.items;
      dispatch({ type: 'LIST_LOADED', items, nextCursor: res.next_cursor, total: res.total, cacheKey });
    }).catch((cause: unknown) => {
      setListError(knowledgeErrorMessage(cause));
      dispatch({ type: 'LIST_LOADED', items: [], nextCursor: null, total: 0, cacheKey });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScope, workId, filters, state.listCache, state.nextCursor, state.items, listLimit]);

  // 首次打开或筛选变化时加载列表
  useEffect(() => {
    if (opened) loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, activeScope, workId, filters.keyword, filters.types.join(','), filters.tagIds.join(',')]);

  // 推荐面板「查看」定位：拿到目标条目后按标题检索，再选中并加载详情
  useEffect(() => {
    const focusId = pendingFocusId.current;
    if (!focusId) return;
    pendingFocusId.current = null;
    void knowledgeClient.fetchEntry(focusId, workId ? { workId } : {}).then((detail) => {
      if (detail.title) {
        setFilters((prev) => ({ ...prev, keyword: detail.title, types: [], tagIds: [] }));
      }
      setSelectedId(focusId);
      loadDetail(focusId);
    }).catch(() => {
      // 定位失败不阻断抽屉打开
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  // 标签云（Chip 行数据源；失败不阻断检索）
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    knowledgeClient.listTags({
      scope: activeScope,
      ...(activeScope === 'work' && workId ? { work_id: workId } : {})
    }).then((result) => {
      if (!cancelled) setTags(result);
    }).catch(() => {
      if (!cancelled) setTags([]);
    });
    return () => { cancelled = true; };
  }, [activeScope, workId]);

  const loadDetail = useCallback((entryId: string) => {
    dispatch({ type: 'DETAIL_LOADING' });
    knowledgeClient.fetchEntry(entryId, activeScope === 'work' && workId ? { workId } : {}).then((detail) => {
      dispatch({ type: 'DETAIL_LOADED', detail });
    }).catch((cause: unknown) => {
      dispatch({ type: 'DETAIL_ERROR', message: knowledgeErrorMessage(cause), cause });
    });
  }, [activeScope, workId]);

  /** 推荐条「查看」：抽屉内直接选中该条目并加载详情（不跳全页） */
  const focusRecommendEntry = useCallback((entryId: string) => {
    setSelectedId(entryId);
    loadDetail(entryId);
  }, [loadDetail]);

  /**
   * T1.1 / T1.3：抽屉与全页共用检索栏（`tag:` / `type:` 前缀解析 + 最近搜索）。
   * 识别出合法前缀时以解析结果为准（多值同时生效）；无前缀或整串回落时保留当前 Chip 筛选。
   */
  const handleSearchQuery = useCallback((query: ResolvedKnowledgeQuery) => {
    setFilters((prev) => ({
      keyword: query.keyword,
      types: query.parsed ? query.types : prev.types,
      tagIds: query.parsed ? query.tagIds : prev.tagIds
    }));
  }, []);

  const handleSelect = useCallback((entryId: string) => {
    setSelectedId(entryId);
    loadDetail(entryId);
  }, [loadDetail]);

  const closePreview = useCallback(() => {
    setSelectedId(null);
  }, []);

  /** 一键引用到当前作品（≤2 次点击）：成功后 Toast + 卡片短暂高亮 */
  const handleReference = useCallback((entryId: string) => {
    if (!workId) {
      setFormError('当前没有作品上下文，无法引用。');
      return;
    }
    setReferencingId(entryId);
    setFormError(null);
    knowledgeClient.createRefs(workId, { entry_ids: [entryId] }).then(() => {
      setReferencedId(entryId);
      showToast('已引用');
      if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
      highlightTimer.current = window.setTimeout(() => setReferencedId(null), HIGHLIGHT_MS);
    }).catch((cause: unknown) => {
      setFormError(knowledgeErrorMessage(cause));
    }).finally(() => {
      setReferencingId(null);
    });
  }, [workId, showToast]);

  const handleScopeChange = useCallback((scope: KnowledgeScope) => {
    if (scope === 'work' && !workId) return;
    dispatch({ type: 'SCOPE_SET', scope, ...(scope === 'work' && workId ? { workId } : {}) });
    setSelectedId(null);
    setFilters((prev) => ({ ...prev, tagIds: [] }));
  }, [workId]);

  const toggleType = useCallback((value: KnowledgeEntryType) => {
    setFilters((prev) => ({
      ...prev,
      types: prev.types.includes(value)
        ? prev.types.filter((item) => item !== value)
        : [...prev.types, value]
    }));
  }, []);

  const toggleTag = useCallback((tagId: string) => {
    setFilters((prev) => ({
      ...prev,
      tagIds: prev.tagIds.includes(tagId)
        ? prev.tagIds.filter((item) => item !== tagId)
        : [...prev.tagIds, tagId]
    }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilters({ keyword: '', types: [], tagIds: [] });
  }, []);

  const hasFilter = filters.types.length > 0 || filters.tagIds.length > 0 || filters.keyword !== '';

  const openPanel = useCallback((mode: PanelMode) => {
    setIoPreview(null);
    setIoError(null);
    setFormError(null);
    setPanel(mode);
  }, []);

  const closePanel = useCallback(() => {
    setPanel(null);
    setIoPreview(null);
    setIoError(null);
    setFormError(null);
  }, []);

  /** 录入 / 导入后刷新列表（清缓存 + 重拉） */
  const refreshAfterChange = useCallback(() => {
    dispatch({ type: 'CACHE_INVALIDATE' });
    // force: true 绕过 loadList 闭包里可能尚未失效的旧缓存：setTimeout(0) 触发时，
    // React 未必已完成失效后的重渲染，loadList 闭包读到的仍是失效前的 state（缓存还在），
    // 会命中旧空列表直接 return 而不重拉。force 强制走网络，确保新条目可见。
    window.setTimeout(() => loadList({ force: true }), 0);
  }, [loadList]);

  /** 跳转方案 C 全页（携带当前筛选；深度管理走全页） */
  const openFullManager = useCallback((entryId: string | null) => {
    onClose?.();
    window.open(buildManageHref(filters, entryId), '_blank');
  }, [filters, onClose]);

  const detailOpen = selectedId !== null && (state.detailLoading || state.detail !== null);
  const detailError = state.detailError instanceof Error ? state.detailError.message : null;

  const content = (
    <>
        {/* 头部：标题 + 宽度调节 + 关闭 + 全屏管理 → */}
        <div className="kb-drawer__header">
          <h2 id="kb-drawer-title" className="kb-drawer__title">知识库</h2>
          {!embedded && <div className="kb-drawer__width" aria-label="抽屉宽度">
            <button
              type="button"
              className="kb-drawer__width-btn"
              aria-label="调窄抽屉"
              disabled={width <= DRAWER_WIDTH_MIN}
              onClick={() => handleWidthChange(width - 20)}
            >
              −
            </button>
            <input
              type="range"
              className="kb-drawer__width-range"
              aria-label="抽屉宽度滑块"
              min={DRAWER_WIDTH_MIN}
              max={DRAWER_WIDTH_MAX}
              step={20}
              value={width}
              onChange={(e) => handleWidthChange(Number(e.target.value))}
            />
            <span className="kb-drawer__width-value">{width}px</span>
            <button
              type="button"
              className="kb-drawer__width-btn"
              aria-label="调宽抽屉"
              disabled={width >= DRAWER_WIDTH_MAX}
              onClick={() => handleWidthChange(width + 20)}
            >
              +
            </button>
          </div>}
          <div className="kb-drawer__actions">
            {!embedded && <Button variant="ghost" size="sm" onClick={() => dialogRef.current?.close()}>关闭知识库</Button>}
            <Button variant="ghost" size="sm" onClick={() => openFullManager(selectedId)}>全屏管理 →</Button>
          </div>
        </div>

        {/* D-5=A（T3.2）：推荐条——仅在抽屉打开且开关开启时挂载，关闭态零请求；surface='drawer' */}
        {recommendation?.enabled && opened && workId && (
          <div className="kb-drawer__recommend" data-testid="kb-drawer-recommend">
            <RecommendationPanel
              workId={workId}
              chapterId={recommendation.chapterId}
              surface="drawer"
              enabled={recommendation.enabled}
              context={recommendation.context}
              contextVersion={recommendation.contextVersion}
              autoOpen
              onOpen={focusRecommendEntry}
            />
          </div>
        )}

        {/* 库切换：本作品（当前作品引用关系）/ 全局素材库 */}
        <div className="kb-drawer__lib">
          <div className="kb-drawer__tabs" role="tablist" aria-label="知识库切换">
            {workId && (
              <button
                type="button"
                role="tab"
                className="kb-drawer__tab"
                aria-selected={activeScope === 'work'}
                onClick={() => handleScopeChange('work')}
              >
                本作品
              </button>
            )}
            <button
              type="button"
              role="tab"
              className="kb-drawer__tab"
              aria-selected={activeScope === 'global'}
              onClick={() => handleScopeChange('global')}
            >
              全局库
            </button>
          </div>
        </div>

        {/* 搜索（防抖 + tag:/type: 前缀解析 + 最近搜索，与全页同一检索栏） */}
        <div className="kb-drawer__search">
          <KnowledgeSearchBar
            inputId="kb-drawer-search"
            label="搜索知识条目"
            placeholder="搜索标题 / 正文 / 标签（支持 tag: / type:）"
            inputClassName="kb-drawer__search-field"
            debounceMs={searchDebounceMs}
            initialValue={filters.keyword}
            onSearch={handleSearchQuery}
            scope={activeScope}
            {...(workId !== null ? { workId } : {})}
            disabled={state.loading}
          />
        </div>

        {/* 类型 / 标签 Chip 筛选（可一键清除） */}
        <div className="kb-drawer__filters" role="group" aria-label="筛选条件">
          {TYPE_CHIPS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              className="kb-drawer__chip"
              aria-pressed={filters.types.includes(chip.value)}
              onClick={() => toggleType(chip.value)}
            >
              {chip.label}
            </button>
          ))}
          {tags.slice(0, 6).map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="kb-drawer__chip"
              aria-pressed={filters.tagIds.includes(tag.id)}
              onClick={() => toggleTag(tag.id)}
            >
              #{tag.name}
              <span className="kb-drawer__chip-count">{tag.entry_count}</span>
            </button>
          ))}
          {hasFilter && (
            <button type="button" className="kb-drawer__clear" onClick={clearFilters}>清除</button>
          )}
        </div>

        {/* 紧凑卡片列表 */}
        <div ref={listScrollRef} className="kb-drawer__list" data-work-id={workId ?? ''}>
          {state.loading ? (
            <>
              <div className="kb-drawer__skeleton" aria-hidden="true" />
              <div className="kb-drawer__skeleton" aria-hidden="true" />
              <div className="kb-drawer__state" role="status">正在加载…</div>
            </>
          ) : listError ? (
            <div className="kb-drawer__state" role="alert">
              <p>{listError}</p>
              <Button variant="secondary" size="sm" onClick={() => loadList()}>重试</Button>
            </div>
          ) : state.items.length === 0 ? (
            <div className="kb-drawer__state">
              <p>{activeScope === 'work' ? '本作品暂无引用知识' : '全局库为空'}</p>
              <p className="kb-drawer__state-role">用底部「快速录入」加一条素材。</p>
            </div>
          ) : (
            <>
              <div className="kb-drawer__list-head">
                <span>共 {state.total} 条</span>
                <span>最近更新优先</span>
              </div>
              {state.items.map((item) => (
                <DrawerEntryCard
                  key={item.id}
                  entry={item}
                  current={selectedId === item.id}
                  referenced={referencedId === item.id}
                  onSelect={handleSelect}
                  onReference={handleReference}
                  // M3c-5 T10：开关关闭时不传该回调，卡片 DOM 与改造前一致
                  {...(injectionEnabled ? { onAddToGeneration: handleAddToGeneration } : {})}
                />
              ))}
              {state.nextCursor && (
                <div className="kb-drawer__more">
                  <Button variant="ghost" size="sm" onClick={() => loadList({ append: true })}>加载更多</Button>
                </div>
              )}
            </>
          )}
          {formError && <p className="kb-drawer__state" role="alert">{formError}</p>}
        </div>

        {/* 抽屉内简易详情（不跳全页） */}
        {detailOpen && (
          <DrawerEntryPreview
            detail={state.detail}
            loading={state.detailLoading}
            error={detailError}
            canReference={Boolean(workId)}
            referencing={referencingId === selectedId}
            onClose={closePreview}
            onReference={() => selectedId && handleReference(selectedId)}
            onOpenFull={() => selectedId && openFullManager(selectedId)}
            onEdit={() => selectedId && openFullManager(selectedId)}
          />
        )}

        {/* 固定底部操作区 */}
        <div className="kb-drawer__footer">
          <Button variant="primary" size="sm" onClick={() => openPanel('create')}>+ 快速录入</Button>
          <Button variant="secondary" size="sm" onClick={() => openPanel('import')}>导入 Markdown</Button>
        </div>
    </>
  );

  return (
    <>
      {embedded ? (
        <section className="kb-drawer kb-drawer--embedded" aria-labelledby="kb-drawer-title" data-kb-embedded>
          {content}
        </section>
      ) : (
        <dialog ref={dialogRef} className="kb-drawer" style={{ width }} aria-labelledby="kb-drawer-title" onClose={handleDialogClose}>
          {content}
        </dialog>
      )}

      {/* 快速录入：轻量面板（粘贴文本 + 类型选择） */}
      {panel === 'create' && (
        <Modal open onClose={closePanel} title="快速录入知识">
          <EntryCreate
            scope={activeScope}
            {...(workId ? { workId } : {})}
            onCreated={() => {
              closePanel();
              showToast('已入库');
              refreshAfterChange();
            }}
            onError={setFormError}
          />
        </Modal>
      )}

      {/* 导入 Markdown：文件选择 → 预览（冲突策略） → 提交 */}
      {panel === 'import' && (
        <Modal open onClose={closePanel} title="导入 Markdown">
          <ImportExport
            scope={activeScope}
            {...(ioPreview !== null ? { preview: ioPreview } : {})}
            loading={ioLoading}
            {...(ioError ? { error: ioError } : {})}
            committing={ioCommitting}
            onImportPreview={(files) => {
              setIoLoading(true);
              setIoError(null);
              knowledgeClient.previewImport(files, {
                scope: activeScope,
                ...(activeScope === 'work' && workId ? { work_id: workId } : {})
              }).then((res) => {
                setIoPreview(res);
              }).catch((cause: unknown) => {
                setIoError(knowledgeErrorMessage(cause));
              }).finally(() => {
                setIoLoading(false);
              });
            }}
            onImportCommit={(opts) => {
              setIoCommitting(true);
              setIoError(null);
              knowledgeClient.commitImport(opts).then((res: KnowledgeImportCommitResult) => {
                showToast(`导入完成：新增 ${res.result.created} 条`);
                closePanel();
                refreshAfterChange();
              }).catch((cause: unknown) => {
                setIoError(knowledgeErrorMessage(cause));
              }).finally(() => {
                setIoCommitting(false);
              });
            }}
          />
        </Modal>
      )}

      {/* 引用成功 / 入库成功 Toast */}
      {toast && (
        <div className="kb-drawer__toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </>
  );
});