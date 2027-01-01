import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react';
import type {
  CharacterBoardResponse,
  CharacterGraphChangeEvent as CharacterGraphSseEvent,
  CharacterView,
  CharacterViewFilters
} from '@storyforge/contracts';
import { characterClient, type CharacterClient } from './character-client';
import {
  CharacterStoreContext,
  VIEW_FILTER_DEBOUNCE_MS,
  characterErrorMessage,
  filterCharacters,
  fromViewFilters,
  isApiConflict,
  normalizeViewFilters,
  toBoardData,
  toViewFilters,
  useCharacterStore,
  viewFiltersEqual,
  type CharacterBoardData,
  type CharacterFilters,
  type CharacterPositionUpdate,
  type CharacterRealtimeState,
  type CharacterTagFilterContext,
  type CharacterViewCreateInput
} from './character-state';
import { autoCharacterLayout, characterLayoutBounds, clampCharacterPosition } from './character-layout';
import { computeCharacterGraphLayout } from './character-graph-layout';
import {
  DEFAULT_FOCUS_HOPS,
  groupCharacterRelations,
  resolveEgoIds,
  type CharacterFocusHops
} from './character-graph';
import {
  characterBoardSignature,
  characterBoardVersion,
  mergeBoardSnapshot,
  toGraphChangeEvents,
  type CharacterGraphChangeEvent
} from './character-realtime';
import {
  subscribeCharacterGraphEvents,
  toNormalizedGraphEvent,
  type CharacterGraphEventStream
} from './character-sse';
import {
  CharacterToolbar,
  CHARACTER_FILTER_DIMENSIONS,
  type CharacterDimensionOption,
  type CharacterFilterDimension,
  type CharacterFocusControls,
  type CharacterViewMode
} from './character-toolbar';
import { CharacterCanvas } from './character-canvas';
import { CharacterList } from './character-list';
import { CharacterViewPanel } from './character-view-panel';
import { CharacterRelationTypePanel } from './character-relation-type-panel';
import { CharacterArchiveView } from './character-archive-view';
import { CharacterAnchorPanel } from './character-anchor-panel';
import { CharacterMapAi } from './character-map-ai';
import { CharacterSubgraphPreview } from './character-subgraph-preview';
import { readFeatureFlag } from '../editor/feature-flags';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import {
  characterTagLoader,
  EMPTY_CHARACTER_TAG_INDEX,
  type CharacterTagIndex,
  type CharacterTagLoader
} from './character-tags';

const ZOOM_MIN = 0.25;
/** 角色画布最大缩放：注册表 interface.character_zoom_max 的默认值，作者覆盖优先 */
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.1;
const DEFAULT_PAN = { x: 40, y: 40 };
/** 版图后台增量同步间隔：SSE 不可用时的轮询兜底 */
const DEFAULT_REALTIME_INTERVAL_MS = 30_000;
/** SSE 连续失败次数达到阈值后回落轮询（EventSource 自带重试，两次足矣） */
const SSE_MAX_FAILURES = 2;
/** 轮询期间尝试恢复 SSE 的间隔 */
const SSE_PROBE_INTERVAL_MS = 30_000;
/** 一批图事件合并为一次 board 拉取（避免逐帧请求） */
const SSE_FLUSH_DELAY_MS = 60;

interface ProviderProps {
  workId: string;
  enabled?: boolean;
  client?: CharacterClient;
  /** 标签索引加载器（测试注入；缺省走真实知识库标签） */
  tagLoader?: CharacterTagLoader;
  /** 后台增量同步间隔（毫秒）；0 关闭轮询，在线/可见性恢复仍会补齐 */
  realtimeIntervalMs?: number;
  children: ReactNode;
}

function clampZoom(value: number, zoomMax: number): number {
  if (value < ZOOM_MIN) return ZOOM_MIN;
  if (value > zoomMax) return zoomMax;
  return Number(value.toFixed(2));
}

/** 角色版图状态容器：board 一次读全 + 筛选 + 批量布局提交 + 409 冲突提示（T33） */
export function CharacterStoreProvider({
  workId,
  enabled = true,
  client = characterClient,
  tagLoader = characterTagLoader,
  realtimeIntervalMs = DEFAULT_REALTIME_INTERVAL_MS,
  children
}: ProviderProps): JSX.Element {
  const [board, setBoard] = useState<CharacterBoardData | null>(null);
  const [views, setViews] = useState<CharacterView[]>([]);
  const [viewId, setViewIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filters, setFilters] = useState<CharacterFilters>({});
  const [tagIndex, setTagIndex] = useState<CharacterTagIndex>(EMPTY_CHARACTER_TAG_INDEX);
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null);
  const [selectedRelationId, setSelectedRelationId] = useState<string | null>(null);
  const [lastLayoutSnapshot] = useState<CharacterPositionUpdate[] | null>(null);
  // 卷 S3 前端落地：SSE 推送（主）+ 轮询（降级）、增量同步状态与领域事件
  const [realtime, setRealtime] = useState<CharacterRealtimeState>({
    status: 'idle',
    transport: 'idle',
    lastSyncedAt: null,
    version: null
  });
  const [graphEvents, setGraphEvents] = useState<CharacterGraphChangeEvent[]>([]);

  const viewIdRef = useRef<string | null>(null);
  viewIdRef.current = viewId;
  const loadedRef = useRef(false);
  /** 已应用的最新版图（异步合并以 ref 为准，避免闭包拿到旧 board） */
  const boardRef = useRef<CharacterBoardData | null>(null);
  /** 同步令牌：并发轮询/切视图/拖拽保存时只接受最后一次请求的结果 */
  const syncSeqRef = useRef(0);
  const busyRef = useRef(false);
  const offlineRef = useRef(typeof navigator !== 'undefined' && navigator.onLine === false);
  /** SSE 订阅与游标（lastSeq 用于 since_seq 重连补齐） */
  const sseRef = useRef<CharacterGraphEventStream | null>(null);
  const sseFailuresRef = useRef(0);
  const lastSeqRef = useRef(0);
  /** 一批领域事件与合并刷新定时器 */
  const eventQueueRef = useRef<CharacterGraphChangeEvent[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const refreshPendingRef = useRef(false);
  const transportRef = useRef<CharacterRealtimeState['transport']>('idle');
  /** 视图版本与「最近一次保存成功」的筛选：筛选自动保存的乐观基线（T2.3） */
  const viewVersionRef = useRef(new Map<string, number>());
  const savedViewFiltersRef = useRef(new Map<string, CharacterViewFilters>());
  /** 待落盘的视图筛选（防抖窗口内）；切换视图/成员操作前强制 flush */
  const pendingViewFiltersRef = useRef<{ viewId: string; filters: CharacterViewFilters } | null>(null);
  const filterTimerRef = useRef<number | null>(null);
  /** 筛选保存序号：并发保存只接受最后一次响应，过期响应直接丢弃 */
  const filterSaveSeqRef = useRef(0);
  const persistViewFiltersRef = useRef<(viewId: string, filters: CharacterViewFilters, retry: boolean) => Promise<void>>(
    async () => {}
  );

  const commitBoard = useCallback((next: CharacterBoardData | null) => {
    boardRef.current = next;
    setBoard(next);
  }, []);

  const setTransport = useCallback((next: CharacterRealtimeState['transport']) => {
    transportRef.current = next;
    setRealtime((current) => (current.transport === next ? current : { ...current, transport: next }));
  }, []);

  const markSynced = useCallback((nextBoard: CharacterBoardData) => {
    const signature = characterBoardSignature(nextBoard);
    setRealtime((current) => ({
      status: offlineRef.current ? 'offline' : 'live',
      transport: current.transport,
      lastSyncedAt: Date.now(),
      version: characterBoardVersion(signature)
    }));
  }, []);

  /** 记住视图版本与已保存筛选（自动保存的乐观基线） */
  const rememberViewMeta = useCallback((list: CharacterView[]) => {
    for (const view of list) {
      viewVersionRef.current.set(view.id, view.version);
      savedViewFiltersRef.current.set(view.id, normalizeViewFilters(view.filters));
    }
  }, []);

  /** 拉取视图列表并同步版本/基线（视图管理与 409 重试用） */
  const syncViews = useCallback(async (): Promise<CharacterView[]> => {
    const list = await client.listViews(workId);
    setViews(list);
    rememberViewMeta(list);
    return list;
  }, [client, workId, rememberViewMeta]);

  /**
   * 保存视图筛选（T2.3 / D-2）：
   * - 成功：推进本地版本与基线，视图列表与当前 board.view 同步；
   * - 409：先刷新版本，再重试一次（只重试一次，避免请求风暴）；
   * - 序号过期（期间又改了筛选或切了视图）：丢弃该响应，不回写任何状态。
   */
  const persistViewFilters = useCallback(async (
    targetViewId: string,
    nextFilters: CharacterViewFilters,
    retry: boolean
  ): Promise<void> => {
    const seq = ++filterSaveSeqRef.current;
    const version = viewVersionRef.current.get(targetViewId);
    try {
      const saved = await client.updateView(workId, targetViewId, {
        filters: nextFilters,
        ...(version !== undefined ? { expected_version: version } : {})
      });
      if (seq !== filterSaveSeqRef.current) return;
      viewVersionRef.current.set(targetViewId, saved.version);
      savedViewFiltersRef.current.set(targetViewId, normalizeViewFilters(saved.filters));
      setViews((current) => current.map((view) => (view.id === saved.id ? saved : view)));
      const current = boardRef.current;
      if (current && current.view.id === targetViewId) {
        commitBoard({ ...current, view: { ...current.view, filters: saved.filters, version: saved.version } });
      }
    } catch (cause) {
      if (seq !== filterSaveSeqRef.current) return;
      if (retry && isApiConflict(cause)) {
        try {
          const list = await syncViews();
          if (seq !== filterSaveSeqRef.current) return;
          if (!list.some((view) => view.id === targetViewId)) return;
          await persistViewFiltersRef.current(targetViewId, nextFilters, false);
        } catch (retryCause) {
          if (seq !== filterSaveSeqRef.current) return;
          setError(characterErrorMessage(retryCause));
        }
        return;
      }
      setError(characterErrorMessage(cause));
    }
  }, [client, workId, commitBoard, syncViews]);

  useEffect(() => {
    persistViewFiltersRef.current = persistViewFilters;
  }, [persistViewFilters]);

  const clearFilterTimer = useCallback(() => {
    if (filterTimerRef.current === null) return;
    window.clearTimeout(filterTimerRef.current);
    filterTimerRef.current = null;
  }, []);

  /** 强制落盘待保存筛选（切换视图 / 成员操作 / 卸载前） */
  const flushViewFilters = useCallback(async (): Promise<void> => {
    clearFilterTimer();
    const pending = pendingViewFiltersRef.current;
    pendingViewFiltersRef.current = null;
    if (!pending) return;
    await persistViewFilters(pending.viewId, pending.filters, true);
  }, [clearFilterTimer, persistViewFilters]);

  /** 600 ms 防抖自动保存；与已保存筛选一致（含仅标签/聚焦变化）时不发请求 */
  const scheduleFilterSave = useCallback((next: CharacterFilters) => {
    const targetViewId = viewIdRef.current;
    if (!targetViewId) return;
    const payload = toViewFilters(next);
    if (viewFiltersEqual(savedViewFiltersRef.current.get(targetViewId) ?? {}, payload)) {
      pendingViewFiltersRef.current = null;
      clearFilterTimer();
      return;
    }
    pendingViewFiltersRef.current = { viewId: targetViewId, filters: payload };
    clearFilterTimer();
    filterTimerRef.current = window.setTimeout(() => {
      filterTimerRef.current = null;
      void flushViewFilters();
    }, VIEW_FILTER_DEBOUNCE_MS);
  }, [clearFilterTimer, flushViewFilters]);

  /** 筛选变更：更新本地渲染态并排入自动保存（标签过滤不进 view.filters） */
  const applyFilters = useCallback((next: CharacterFilters) => {
    setFilters(next);
    scheduleFilterSave(next);
  }, [scheduleFilterSave]);

  /** 全量替换（首次进入 / 切视图 / 显式刷新）：不产生领域事件，避免把整图当成一次变更 */
  const fetchBoard = useCallback(async (targetViewId: string) => {
    const token = ++syncSeqRef.current;
    const response = await client.getBoard(workId, targetViewId);
    if (token !== syncSeqRef.current) return;
    const next = toBoardData(response);
    commitBoard(next);
    setViewIdState(targetViewId);
    viewVersionRef.current.set(targetViewId, response.view.version);
    savedViewFiltersRef.current.set(targetViewId, normalizeViewFilters(response.view.filters));
    // T2.3：筛选以 board.view.filters 为准回填；标签过滤仅当前渲染，保留本地状态
    setFilters((current) => fromViewFilters(response.view.filters, current));
    setGraphEvents([]);
    markSynced(next);
  }, [client, workId, commitBoard, markSynced]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // 重新拉取前先落盘，避免用服务端旧筛选覆盖作者刚输入的筛选
      await flushViewFilters();
      const allViews = await syncViews();
      const target = viewIdRef.current ?? allViews.find((view) => view.is_default)?.id ?? allViews[0]?.id ?? null;
      if (!target) {
        commitBoard(null);
        setGraphEvents([]);
        setRealtime((current) => ({ status: 'live', transport: current.transport, lastSyncedAt: Date.now(), version: null }));
        return;
      }
      await fetchBoard(target);
    } catch (cause) {
      setError(characterErrorMessage(cause));
      setRealtime((current) => ({ ...current, status: offlineRef.current ? 'offline' : 'error' }));
    } finally {
      setLoading(false);
    }
  }, [flushViewFilters, syncViews, fetchBoard, commitBoard]);

  useEffect(() => {
    if (!enabled || loadedRef.current) return;
    loadedRef.current = true;
    void reload();
  }, [enabled, reload]);

  /**
   * 增量补齐（卷 S3 §6）：拉取当前视图 board 后按 id 合并，未变化对象保留引用；
   * 签名一致即短路（重复事件幂等）。返回是否发生变更，供 AI 建图完成提示使用。
   */
  const refreshBoard = useCallback(async (): Promise<boolean> => {
    const targetViewId = viewIdRef.current;
    if (!targetViewId || busyRef.current) return false;
    const token = ++syncSeqRef.current;
    setRealtime((current) => (current.status === 'offline' ? current : { ...current, status: 'syncing' }));
    try {
      const response = await client.getBoard(workId, targetViewId);
      if (token !== syncSeqRef.current) return false;
      const next = toBoardData(response);
      const { board: merged, diff } = mergeBoardSnapshot(boardRef.current, next);
      if (diff.changed) {
        commitBoard(merged);
        // SSE 通道下领域事件以帧为准（按 seq 去重保序）；轮询/手动刷新才由 diff 派生
        if (transportRef.current !== 'sse') {
          const events = toGraphChangeEvents(diff, workId);
          if (events.length > 0) setGraphEvents(events);
        }
      }
      markSynced(merged);
      return diff.changed;
    } catch {
      if (token !== syncSeqRef.current) return false;
      setRealtime((current) => ({ ...current, status: offlineRef.current ? 'offline' : 'error' }));
      return false;
    }
  }, [client, workId, commitBoard, markSynced]);

  /** 关闭当前 SSE；主动关闭不触发通道回落 */
  const closeSse = useCallback(() => {
    const current = sseRef.current;
    sseRef.current = null;
    current?.close();
  }, []);

  const clearFlushTimer = useCallback(() => {
    if (flushTimerRef.current === null) return;
    window.clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;
  }, []);

  /** 一批图事件 → 一次 board 拉取；拖拽保存期间顺延，避免覆盖乐观布局 */
  const scheduleGraphRefresh = useCallback(() => {
    const flush = (): void => {
      flushTimerRef.current = null;
      const pending = eventQueueRef.current;
      eventQueueRef.current = [];
      const shouldRefresh = refreshPendingRef.current;
      refreshPendingRef.current = false;
      if (pending.length > 0) setGraphEvents(pending);
      if (!shouldRefresh) return;
      if (busyRef.current) {
        refreshPendingRef.current = true;
        flushTimerRef.current = window.setTimeout(flush, 250);
        return;
      }
      void refreshBoard();
    };
    refreshPendingRef.current = true;
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(flush, SSE_FLUSH_DELAY_MS);
  }, [refreshBoard]);

  /**
   * SSE 帧处理：按 seq 去重后归一为领域事件，批量触发 board 增量合并。
   * snapshot（连接基线）/resync（重放窗口失效）只推进游标并重拉 board：
   * 重拉结果已包含该 seq 之前的全部变更，因此随后到达的重放帧会被去重。
   */
  const handleSseEvent = useCallback((event: CharacterGraphSseEvent) => {
    sseFailuresRef.current = 0;
    setTransport('sse');
    if (event.type === 'snapshot' || event.type === 'resync') {
      if (event.type === 'resync') eventQueueRef.current = [];
      lastSeqRef.current = Math.max(lastSeqRef.current, event.seq);
      scheduleGraphRefresh();
      return;
    }
    if (event.seq <= lastSeqRef.current) return;
    lastSeqRef.current = event.seq;
    const normalized = toNormalizedGraphEvent(event, workId);
    if (normalized) eventQueueRef.current.push(normalized);
    scheduleGraphRefresh();
  }, [workId, scheduleGraphRefresh, setTransport]);

  /** 建立/重建 SSE：手动重连用 since_seq=lastSeq，EventSource 自动重连则带 Last-Event-ID */
  const openSse = useCallback(() => {
    const targetViewId = viewIdRef.current;
    if (!enabled || !targetViewId) return;
    if (typeof EventSource === 'undefined') {
      setTransport('polling');
      return;
    }
    closeSse();
    sseFailuresRef.current = 0;
    const since = lastSeqRef.current;
    const stream = subscribeCharacterGraphEvents(workId, targetViewId, {
      ...(since > 0 ? { sinceSeq: since } : {}),
      onEvent: handleSseEvent,
      onStateChange: (state) => {
        if (state === 'open') {
          sseFailuresRef.current = 0;
          setTransport('sse');
        } else if (state === 'closed' && sseRef.current === stream) {
          setTransport('polling');
        }
      },
      onError: () => {
        if (sseRef.current !== stream) return;
        sseFailuresRef.current += 1;
        if (sseFailuresRef.current >= SSE_MAX_FAILURES) {
          closeSse();
          setTransport('polling');
        }
      }
    });
    sseRef.current = stream;
  }, [enabled, workId, closeSse, handleSseEvent, setTransport]);

  // 订阅生命周期：进入版图/切视图建连，离开/切走关闭；切视图重置游标与待合并事件
  useEffect(() => {
    if (!enabled) {
      closeSse();
      return;
    }
    if (!viewId) return;
    lastSeqRef.current = 0;
    eventQueueRef.current = [];
    refreshPendingRef.current = false;
    clearFlushTimer();
    closeSse();
    sseFailuresRef.current = 0;
    if (typeof EventSource === 'undefined') {
      setTransport('polling');
      return;
    }
    setTransport('idle');
    openSse();
    return () => { closeSse(); };
  }, [enabled, viewId, openSse, closeSse, clearFlushTimer, setTransport]);

  // 在线/离线：断线只标记状态并关流；恢复后立即补齐并用最后 seq 重连
  useEffect(() => {
    if (!enabled) return;
    const handleOnline = () => {
      offlineRef.current = false;
      setRealtime((current) => (current.status === 'offline' ? { ...current, status: 'syncing' } : current));
      if (transportRef.current === 'polling') void refreshBoard();
      openSse();
    };
    const handleOffline = () => {
      offlineRef.current = true;
      setRealtime((current) => ({ ...current, status: 'offline' }));
      closeSse();
      setTransport('polling');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [enabled, refreshBoard, openSse, closeSse, setTransport]);

  // 标签页重新可见：轮询通道先补齐，非 idle 的 SSE 用最后 seq 重连
  useEffect(() => {
    if (!enabled) return;
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible' || offlineRef.current) return;
      if (transportRef.current === 'polling') void refreshBoard();
      if (transportRef.current !== 'idle') openSse();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [enabled, refreshBoard, openSse]);

  // 轮询仅在 SSE 不可用/连续失败时运行（降级兜底）
  useEffect(() => {
    if (!enabled || realtime.transport !== 'polling' || realtimeIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !offlineRef.current && !busyRef.current) {
        void refreshBoard();
      }
    }, realtimeIntervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, realtime.transport, realtimeIntervalMs, refreshBoard]);

  // 轮询期间定期探测 SSE，恢复后自动切回
  useEffect(() => {
    if (!enabled || realtime.transport !== 'polling' || typeof EventSource === 'undefined') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !offlineRef.current) openSse();
    }, SSE_PROBE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, realtime.transport, openSse]);

  // 卸载：关闭连接、清定时器，并让在途请求的结果失效；待保存筛选先落盘
  useEffect(() => () => {
    syncSeqRef.current += 1;
    closeSse();
    clearFlushTimer();
    void flushViewFilters();
  }, [closeSse, clearFlushTimer, flushViewFilters]);

  // 标签过滤数据（卷 S2 §六）：仅版图成员变化时重取，布局保存等不重复请求。
  // 加载失败降级为空索引（控件提示暂无标签），不阻断版图。
  const boardCharacters = board?.characters;
  useEffect(() => {
    if (!enabled || !boardCharacters || boardCharacters.length === 0) {
      setTagIndex(EMPTY_CHARACTER_TAG_INDEX);
      return;
    }
    let cancelled = false;
    void tagLoader(workId, boardCharacters)
      .then((index) => { if (!cancelled) setTagIndex(index); })
      .catch(() => { if (!cancelled) setTagIndex(EMPTY_CHARACTER_TAG_INDEX); });
    return () => { cancelled = true; };
  }, [enabled, workId, boardCharacters, tagLoader]);

  const tagContext = useMemo<CharacterTagFilterContext | undefined>(() => {
    if (!board) return undefined;
    return {
      tagsByCharacter: tagIndex.byCharacter,
      relations: board.relations,
      relationTypes: board.relation_types
    };
  }, [board, tagIndex]);

  const setViewId = useCallback((next: string | null) => {
    viewIdRef.current = next;
    setViewIdState(next);
    // 直接切视图（含实时测试注入）时丢弃待保存筛选，避免写进别的视图
    pendingViewFiltersRef.current = null;
    clearFilterTimer();
    if (!next) {
      syncSeqRef.current += 1;
      commitBoard(null);
      setGraphEvents([]);
      setRealtime((current) => ({ status: 'live', transport: current.transport, lastSyncedAt: null, version: null }));
      return;
    }
    setLoading(true);
    setError('');
    void fetchBoard(next)
      .catch((cause) => setError(characterErrorMessage(cause)))
      .finally(() => setLoading(false));
  }, [fetchBoard, commitBoard, clearFilterTimer]);

  const saveLayout = useCallback(async (updates: CharacterPositionUpdate[]): Promise<boolean> => {
    const targetViewId = viewIdRef.current;
    if (updates.length === 0 || !targetViewId) return false;
    setBusy(true);
    busyRef.current = true;
    // 使在途轮询失效：避免旧坐标响应覆盖拖拽后的乐观更新
    syncSeqRef.current += 1;
    setError('');
    try {
      const positions = updates.map((update) => ({
        character_id: update.character_id,
        x: clampCharacterPosition(update.x),
        y: clampCharacterPosition(update.y),
        arranged: true as const
      }));
      await client.updateLayout(workId, targetViewId, positions);
      const current = boardRef.current;
      // 保存期间切换了视图：不回写到新视图的 board
      if (current && viewIdRef.current === targetViewId) {
        const byId = new Map(updates.map((update) => [update.character_id, update]));
        const nextLayout = current.layout.map((entry) => {
          const update = byId.get(entry.character_id);
          return update
            ? { ...entry, x: clampCharacterPosition(update.x), y: clampCharacterPosition(update.y), arranged: true }
            : entry;
        });
        for (const update of updates) {
          if (!current.layout.some((entry) => entry.character_id === update.character_id)) {
            nextLayout.push({
              character_id: update.character_id,
              x: clampCharacterPosition(update.x),
              y: clampCharacterPosition(update.y),
              arranged: true,
              sort_index: current.layout.length
            });
          }
        }
        const nextBoard = { ...current, layout: nextLayout };
        commitBoard(nextBoard);
        markSynced(nextBoard);
      }
      return true;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [client, workId, commitBoard, markSynced]);

  // ─────────────────── 视图管理（批次 2 T2.2 / T2.4） ───────────────────

  /** 切换视图：先强制 flush 待保存筛选，再按新视图拉 board（D-2） */
  const switchView = useCallback(async (next: string): Promise<void> => {
    if (!next || next === viewIdRef.current) return;
    await flushViewFilters();
    if (next === viewIdRef.current) return;
    setViewId(next);
  }, [flushViewFilters, setViewId]);

  /** 新建视图并切过去（按当前筛选新建时传 members + auto_add_active=false） */
  const createView = useCallback(async (input: CharacterViewCreateInput): Promise<CharacterView | null> => {
    setBusy(true);
    setError('');
    try {
      await flushViewFilters();
      const created = await client.createView(workId, input);
      await syncViews();
      setNotice(`已创建视图：${created.name}`);
      setViewId(created.id);
      return created;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      return null;
    } finally {
      setBusy(false);
    }
  }, [client, workId, flushViewFilters, syncViews, setViewId]);

  const renameView = useCallback(async (targetViewId: string, name: string): Promise<boolean> => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('视图名称不能为空');
      return false;
    }
    setBusy(true);
    setError('');
    try {
      const version = viewVersionRef.current.get(targetViewId);
      const saved = await client.updateView(workId, targetViewId, {
        name: trimmed,
        ...(version !== undefined ? { expected_version: version } : {})
      });
      viewVersionRef.current.set(targetViewId, saved.version);
      savedViewFiltersRef.current.set(targetViewId, normalizeViewFilters(saved.filters));
      setViews((current) => current.map((view) => (view.id === saved.id ? saved : view)));
      const current = boardRef.current;
      if (current && current.view.id === targetViewId) {
        commitBoard({ ...current, view: { ...current.view, name: saved.name, version: saved.version } });
      }
      setNotice(`已将视图重命名为：${saved.name}`);
      return true;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      // 409 或同名冲突：刷新视图列表，避免界面继续停留在过期版本
      await syncViews().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }, [client, workId, commitBoard, syncViews]);

  const deleteView = useCallback(async (targetViewId: string): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      await client.deleteView(workId, targetViewId);
      const list = await syncViews();
      if (viewIdRef.current === targetViewId) {
        const fallback = list.find((view) => view.is_default) ?? list[0];
        setViewId(fallback ? fallback.id : null);
      }
      setNotice('视图已删除');
      return true;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      await syncViews().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }, [client, workId, syncViews, setViewId]);

  /** 成员操作：先 flush 筛选，再增量补齐 board（不重拉视图列表） */
  const addViewMembers = useCallback(async (characterIds: string[]): Promise<number> => {
    const targetViewId = viewIdRef.current;
    if (!targetViewId || characterIds.length === 0) return 0;
    setBusy(true);
    setError('');
    try {
      await flushViewFilters();
      const { added } = await client.addViewMembers(workId, targetViewId, characterIds.slice(0, 500));
      if (added > 0) {
        await refreshBoard();
        setNotice(`已加入 ${added} 个成员`);
      } else {
        setNotice('所选角色已在当前视图中');
      }
      return added;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      return -1;
    } finally {
      setBusy(false);
    }
  }, [client, workId, flushViewFilters, refreshBoard]);

  const removeViewMember = useCallback(async (characterId: string): Promise<boolean> => {
    const targetViewId = viewIdRef.current;
    if (!targetViewId) return false;
    setBusy(true);
    setError('');
    try {
      await flushViewFilters();
      const { removed } = await client.removeViewMember(workId, targetViewId, characterId);
      if (removed > 0) {
        await refreshBoard();
        setNotice('已移出当前视图');
      }
      return removed > 0;
    } catch (cause) {
      setError(characterErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }, [client, workId, flushViewFilters, refreshBoard]);

  const filterBoardCharacters = useCallback((): CharacterBoardResponse['characters'] => {
    return board ? filterCharacters(board.characters, filters, tagContext) : [];
  }, [board, filters, tagContext]);

  const store = {
    workId,
    client,
    viewId,
    board,
    views,
    loading,
    busy,
    error,
    notice,
    realtime,
    graphEvents,
    filters,
    tagIndex,
    tagContext,
    selectedCharacterId,
    selectedRelationId,
    lastLayoutSnapshot,
    setError,
    setNotice,
    setFilters: applyFilters,
    selectCharacter: (characterId: string | null) => {
      setSelectedCharacterId(characterId);
      setSelectedRelationId(null);
    },
    selectRelation: (relationId: string | null) => {
      setSelectedRelationId(relationId);
      setSelectedCharacterId(null);
    },
    setViewId,
    reload,
    refreshBoard,
    filterBoardCharacters,
    saveLayout,
    switchView,
    createView,
    renameView,
    deleteView,
    addViewMembers,
    removeViewMember,
    flushViewFilters
  };

  return <CharacterStoreContext.Provider value={store}>{children}</CharacterStoreContext.Provider>;
}

function deriveDimensionOptions(
  characters: CharacterBoardResponse['characters']
): Record<CharacterFilterDimension, CharacterDimensionOption[]> {
  const buckets: Record<CharacterFilterDimension, Set<string>> = {
    country_region: new Set(),
    faith: new Set(),
    faction: new Set(),
    race: new Set(),
    occupation: new Set(),
    age_band: new Set()
  };
  for (const character of characters) {
    for (const dim of CHARACTER_FILTER_DIMENSIONS) {
      const value = character.six_dim[dim.key];
      if (value) buckets[dim.key].add(value);
    }
  }
  const result = {} as Record<CharacterFilterDimension, CharacterDimensionOption[]>;
  for (const dim of CHARACTER_FILTER_DIMENSIONS) {
    result[dim.key] = [...buckets[dim.key]].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value }));
  }
  return result;
}

interface CharacterBoardProps {
  /** 列表/画布共用的「打开角色详情」回调，T35 起接入右侧角色面板 */
  onOpenCharacter?: ((characterId: string) => void) | undefined;
  /** 归档完成后同步深链（右侧面板跟随到该角色） */
  onArchiveRequest?: ((characterId: string) => void) | undefined;
  /** 章节列表：归档影响说明的命中段落按章节读取（T38） */
  chapters?: { id: string; title: string }[] | undefined;
}

interface ArchiveFlow {
  characterId: string;
  name: string;
  impact: { relations: number; growth_events: number; chapters: number; exclusive_plot_nodes: number };
  scan: { status: 'pending' | 'running' | 'succeeded' | 'failed'; total_chapters: number };
}

/** 角色版图主视图：工具栏 + 画布/列表/归档，持有缩放与平移本地状态（T33 / T34 / T38） */
function CharacterBoard(props: CharacterBoardProps): JSX.Element {
  const store = useCharacterStore();
  // W28 P1：画布最大缩放读运行时生效值（作者覆盖优先，未覆盖用注册表默认 2 倍）
  const zoomMax = useFeatureSettingNumber('interface.character_zoom_max', ZOOM_MAX);
  // M4-T8：AI 建图入口与面板由 character.map 控制（默认关；关闭时不渲染、不发 character-map 请求）
  const [mapAiEnabled] = useState(() => readFeatureFlag('character.map'));
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState(DEFAULT_PAN);
  const [viewMode, setViewMode] = useState<CharacterViewMode>('canvas');
  const [archiveFlow, setArchiveFlow] = useState<ArchiveFlow | null>(null);
  const [mapAiOpen, setMapAiOpen] = useState(false);
  // M3c-7：子图预览（只读，阵营切片多选 → 策略 D）
  const [subgraphOpen, setSubgraphOpen] = useState(false);
  // 批次 2 T2.2：视图管理面板（新建 / 重命名 / 删除 / 成员）
  const [viewPanelOpen, setViewPanelOpen] = useState(false);
  // 批次 3 T3.5：关系类型管理面板（停用 / 恢复 / 删除）
  const [relationTypePanelOpen, setRelationTypePanelOpen] = useState(false);
  // 卷 S4 · D-8 ego 聚焦：纯界面状态（不写回视图筛选、不加运行态开关）
  const [focusCenterId, setFocusCenterId] = useState<string | null>(null);
  const [focusHops, setFocusHops] = useState<CharacterFocusHops>(DEFAULT_FOCUS_HOPS);
  const viewportRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo<CharacterBoardResponse['characters']>(
    () => (store.board ? filterCharacters(store.board.characters, store.filters, store.tagContext) : []),
    [store.board, store.filters, store.tagContext]
  );
  const positions = useMemo(
    () => (store.board ? autoCharacterLayout(filtered, store.board.layout) : {}),
    [store.board, filtered]
  );
  // ego 邻域只在标签/关键词/六维过滤后的节点集上扩散：组合时以交集为准
  const egoIds = useMemo(
    () => (store.board ? resolveEgoIds(filtered, store.board.relations, focusCenterId, focusHops) : null),
    [store.board, filtered, focusCenterId, focusHops]
  );
  // 中心被过滤掉或角色消失时退出聚焦，避免停留在「中心不在图内」的空图
  useEffect(() => {
    if (focusCenterId && !filtered.some((character) => character.id === focusCenterId)) {
      setFocusCenterId(null);
    }
  }, [filtered, focusCenterId]);
  const focusCenterName = useMemo(
    () => (focusCenterId
      ? store.board?.characters.find((character) => character.id === focusCenterId)?.name ?? null
      : null),
    [focusCenterId, store.board]
  );
  const focusControls = useMemo<CharacterFocusControls>(() => ({
    centerName: focusCenterName,
    hops: focusHops,
    canFocus: Boolean(store.selectedCharacterId),
    onToggle: () => setFocusCenterId((current) => (current ? null : store.selectedCharacterId)),
    onHopsChange: setFocusHops
  }), [focusCenterName, focusHops, store.selectedCharacterId]);
  const handleSelectCharacter = useCallback((characterId: string) => {
    store.selectCharacter(characterId);
    // 聚焦中点击其它角色 = 切换焦点节点
    setFocusCenterId((current) => (current ? characterId : current));
  }, [store]);
  const dimensionOptions = useMemo(
    () => deriveDimensionOptions(store.board?.characters ?? []),
    [store.board]
  );

  const handleZoom = useCallback((direction: 1 | -1) => {
    setZoom((current) => clampZoom(current + direction * ZOOM_STEP, zoomMax));
  }, [zoomMax]);

  const handleFit = useCallback(() => {
    const bounds = characterLayoutBounds(positions);
    if (!bounds) return;
    const element = viewportRef.current;
    const width = element?.clientWidth || 900;
    const height = element?.clientHeight || 600;
    const padding = 80;
    const nextZoom = clampZoom(Math.min((width - padding) / bounds.width, (height - padding) / bounds.height), zoomMax);
    setZoom(nextZoom);
    setPan({
      x: (width - bounds.width * nextZoom) / 2 - bounds.minX * nextZoom,
      y: (height - bounds.height * nextZoom) / 2 - bounds.minY * nextZoom
    });
  }, [positions, zoomMax]);

  const handleReset = useCallback(() => {
    setZoom(1);
    setPan(DEFAULT_PAN);
  }, []);

  const handleKeyword = useCallback((value: string) => {
    store.setFilters({ ...store.filters, keyword: value });
  }, [store]);

  const handleDimensionChange = useCallback((dim: CharacterFilterDimension, value: string) => {
    const next: CharacterFilters = { ...store.filters };
    if (value === 'all') {
      delete next[dim];
    } else {
      next[dim] = value;
    }
    store.setFilters(next);
  }, [store]);

  // 标签过滤（卷 S2 §六）：仅影响当前视图渲染，不写回视图筛选、不改契约
  const handleTagAdd = useCallback((tag: string) => {
    const current = store.filters.tags ?? [];
    if (!tag || current.includes(tag)) return;
    store.setFilters({ ...store.filters, tags: [...current, tag] });
  }, [store]);

  const handleTagRemove = useCallback((tag: string) => {
    const next = (store.filters.tags ?? []).filter((item) => item !== tag);
    store.setFilters({ ...store.filters, tags: next });
  }, [store]);

  const handleTagModeChange = useCallback((mode: 'any' | 'all') => {
    store.setFilters({ ...store.filters, tag_mode: mode });
  }, [store]);

  const handleProtectNeighborsChange = useCallback((checked: boolean) => {
    store.setFilters({ ...store.filters, protect_hard_neighbors: checked });
  }, [store]);

  const handleClearTags = useCallback(() => {
    const next: CharacterFilters = { ...store.filters };
    delete next.tags;
    delete next.tag_mode;
    delete next.protect_hard_neighbors;
    store.setFilters(next);
  }, [store]);

  const handleMove = useCallback((updates: CharacterPositionUpdate[]) => {
    void store.saveLayout(updates);
  }, [store]);

  // M2：自动布局——可见节点 + 聚合无向对交给 d3-force，结果走既有布局保存路径
  // （store.saveLayout 内部钳制坐标并置 arranged；失败时它已 setError，这里只补提示）
  const [autoLayoutBusy, setAutoLayoutBusy] = useState(false);
  const [autoLayoutNotice, setAutoLayoutNotice] = useState('');

  const handleAutoLayout = useCallback(async () => {
    if (!store.board || autoLayoutBusy) return;
    const visibleIds = filtered.map((character) => character.id);
    if (visibleIds.length === 0) {
      setAutoLayoutNotice('当前没有可见角色，无需布局');
      return;
    }
    setAutoLayoutBusy(true);
    try {
      const startedAt = performance.now();
      const layout = computeCharacterGraphLayout({
        ids: visibleIds,
        edges: groupCharacterRelations(store.board.relations, new Set<string>(visibleIds))
      });
      const updates: CharacterPositionUpdate[] = [...layout.entries()].map(([character_id, point]) => ({
        character_id,
        x: point.x,
        y: point.y
      }));
      const saved = await store.saveLayout(updates);
      const elapsed = Math.max(1, Math.round(performance.now() - startedAt));
      setAutoLayoutNotice(saved
        ? `已为 ${updates.length} 个可见角色自动布局并保存（${elapsed} ms）`
        : '自动布局已生成，但保存失败，请重试');
    } finally {
      setAutoLayoutBusy(false);
    }
  }, [autoLayoutBusy, filtered, store]);

  const handleOpenCharacter = useCallback((characterId: string) => {
    // T34 仅占位：选中由 store 承担，详情面板留给 T35
    handleSelectCharacter(characterId);
    props.onOpenCharacter?.(characterId);
  }, [handleSelectCharacter, props.onOpenCharacter]);

  // 归档确认（T38）：先归档拿影响摘要与扫描作业，再在弹层展示关系 / 成长事件影响、扫描进度与命中段落
  const handleArchiveRequest = useCallback(async (characterId: string) => {
    const name = store.board?.characters.find((character) => character.id === characterId)?.name ?? '该角色';
    store.setError('');
    try {
      const result = await store.client.archiveCharacter(store.workId, characterId);
      setArchiveFlow({ characterId, name, impact: result.impact, scan: result.scan });
      props.onArchiveRequest?.(characterId);
      await store.reload();
    } catch (cause) {
      store.setError(characterErrorMessage(cause));
    }
  }, [props, store]);

  return (
    <section className="character-workspace" aria-label="角色版图">
      <CharacterToolbar
        view={viewMode}
        onView={setViewMode}
        workId={store.workId}
        client={store.client}
        onImported={() => void store.reload()}
        zoom={zoom}
        onZoomIn={() => handleZoom(1)}
        onZoomOut={() => handleZoom(-1)}
        onFit={handleFit}
        onReset={handleReset}
        autoLayout={{
          busy: autoLayoutBusy,
          notice: autoLayoutNotice,
          onRun: () => void handleAutoLayout()
        }}
        keyword={store.filters.keyword ?? ''}
        onKeyword={handleKeyword}
        filters={store.filters}
        dimensionOptions={dimensionOptions}
        onDimensionChange={handleDimensionChange}
        tagOptions={store.tagIndex.tags}
        onTagAdd={handleTagAdd}
        onTagRemove={handleTagRemove}
        onTagModeChange={handleTagModeChange}
        onProtectNeighborsChange={handleProtectNeighborsChange}
        onClearTags={handleClearTags}
        focus={focusControls}
        resultCount={filtered.length}
        busy={store.busy}
        viewControls={{
          views: store.views,
          viewId: store.viewId,
          memberCount: store.board?.characters.length ?? 0,
          busy: store.busy,
          onSwitch: (viewId) => void store.switchView(viewId),
          onOpenManager: () => setViewPanelOpen(true)
        }}
        characters={store.board?.characters ?? []}
        viewId={store.viewId}
        onCreated={() => void store.reload()}
        onOpenMapAi={() => setMapAiOpen(true)}
        mapAiEnabled={mapAiEnabled}
        onOpenSubgraphPreview={() => setSubgraphOpen(true)}
        onOpenRelationTypes={() => setRelationTypePanelOpen(true)}
      />
      <CharacterViewPanel
        open={viewPanelOpen}
        visibleCharacterIds={filtered.map((character) => character.id)}
        onClose={() => setViewPanelOpen(false)}
      />
      <CharacterRelationTypePanel
        workId={store.workId}
        client={store.client}
        open={relationTypePanelOpen}
        onClose={() => setRelationTypePanelOpen(false)}
        onChanged={() => void store.refreshBoard()}
      />
      {/* 关闭态不挂载面板：既不渲染，也不会因为残留状态触发 character-map 轮询。
          当前无深链入口；若后续加深链，需在打开处按同一开关给「未开启」提示。 */}
      {mapAiEnabled ? (
        <CharacterMapAi
          workId={store.workId}
          open={mapAiOpen}
          characters={store.board?.characters ?? []}
          client={store.client}
          onClose={() => setMapAiOpen(false)}
          onCompleted={() => {
            store.setNotice('AI 建图完成，版图已同步');
            return store.refreshBoard().then(() => undefined);
          }}
        />
      ) : null}
      <CharacterSubgraphPreview
        workId={store.workId}
        open={subgraphOpen}
        characters={store.board?.characters ?? []}
        onClose={() => setSubgraphOpen(false)}
      />
      {store.loading ? <p className="character-status" role="status">正在加载角色版图…</p> : null}
      {store.error ? <p className="character-error" role="alert">{store.error}</p> : null}
      {store.notice ? <p className="character-notice" role="status">{store.notice}</p> : null}
      {store.realtime.status === 'offline' ? (
        <p className="character-status" role="status" data-realtime-status="offline">
          网络已断开，角色版图自动同步暂停，恢复后将自动补齐
        </p>
      ) : store.realtime.status === 'error' ? (
        <p className="character-status" role="status" data-realtime-status="error">
          角色版图自动同步失败，将按间隔自动重试
        </p>
      ) : null}
      {store.realtime.transport === 'polling' && store.realtime.status !== 'offline' ? (
        <p className="character-status" role="status" data-realtime-transport="polling">
          实时推送暂不可用，已自动切换为轮询同步
        </p>
      ) : null}
      <div className="character-viewport" ref={viewportRef}>
        {viewMode === 'archive' ? (
          <CharacterArchiveView
            workId={store.workId}
            client={store.client}
            onSelect={handleOpenCharacter}
            onRestored={() => void store.reload()}
          />
        ) : store.board ? (
          viewMode === 'list' ? (
            <CharacterList
              onOpen={handleOpenCharacter}
              onRequestArchive={(characterId) => void handleArchiveRequest(characterId)}
            />
          ) : (
            <CharacterCanvas
              characters={filtered}
              relations={store.board.relations}
              positions={positions}
              zoom={zoom}
              pan={pan}
              selectedCharacterId={store.selectedCharacterId}
              selectedRelationId={store.selectedRelationId}
              egoIds={egoIds}
              focusedCharacterId={focusCenterId}
              onSelectCharacter={handleSelectCharacter}
              onSelectRelation={store.selectRelation}
              onMove={handleMove}
              onZoom={handleZoom}
              onPan={setPan}
            />
          )
        ) : !store.loading ? (
          <p className="character-empty" role="status">还没有角色，新建角色后将出现在版图中。</p>
        ) : null}
      </div>
      {archiveFlow ? (
        <div className="character-archive-dialog" role="dialog" aria-modal="true" aria-label={`归档确认：${archiveFlow.name}`}>
          <div className="character-archive-dialog__head">
            <h3>归档确认：{archiveFlow.name}</h3>
            <button type="button" onClick={() => setArchiveFlow(null)}>关闭归档确认</button>
          </div>
          <dl className="character-archive-impact">
            <div><dt>关系</dt><dd>{archiveFlow.impact.relations} 条</dd></div>
            <div><dt>成长事件</dt><dd>{archiveFlow.impact.growth_events} 条</dd></div>
            <div><dt>涉及章节</dt><dd>{archiveFlow.impact.chapters} 章</dd></div>
            <div><dt>专属剧情节点</dt><dd>{archiveFlow.impact.exclusive_plot_nodes} 个</dd></div>
          </dl>
          <p className="character-archive-scan" role="status">
            扫描{archiveFlow.scan.status === 'succeeded' ? '已完成' : archiveFlow.scan.status === 'failed' ? '失败，可在下方重试' : '进行中'}
            （共 {archiveFlow.scan.total_chapters} 章）
          </p>
          <CharacterAnchorPanel
            workId={store.workId}
            characterId={archiveFlow.characterId}
            client={store.client}
            impact={archiveFlow.impact}
            onDismissed={() => void store.reload()}
            {...(props.chapters ? { chapters: props.chapters, chapterIds: props.chapters.map((chapter) => chapter.id) } : {})}
          />
        </div>
      ) : null}
    </section>
  );
}

interface WorkspaceProps {
  workId: string;
  client?: CharacterClient;
  enabled?: boolean;
  /** 标签索引加载器（测试注入；缺省走真实知识库标签） */
  tagLoader?: CharacterTagLoader;
  /** 后台增量同步间隔（毫秒）；0 关闭轮询，在线/可见性恢复仍会补齐 */
  realtimeIntervalMs?: number;
  /** 列表 Enter / 画布打开详情：接入右侧角色面板 */
  onOpenCharacter?: ((characterId: string) => void) | undefined;
  /** 归档完成后同步深链到该角色 */
  onArchiveRequest?: ((characterId: string) => void) | undefined;
  /** 章节列表：归档影响说明的命中段落按章节读取（T38） */
  chapters?: { id: string; title: string }[] | undefined;
}

/** 工作台中央「角色版图」页签内容（T32 壳子 → T33 画布 → T34 列表 → T38 归档视图） */
export function CharacterWorkspace({ workId, client, enabled, tagLoader, realtimeIntervalMs, onOpenCharacter, onArchiveRequest, chapters }: WorkspaceProps): JSX.Element {
  return (
    <CharacterStoreProvider
      workId={workId}
      client={client ?? characterClient}
      enabled={enabled ?? true}
      {...(tagLoader ? { tagLoader } : {})}
      {...(realtimeIntervalMs !== undefined ? { realtimeIntervalMs } : {})}
    >
      <CharacterBoard onOpenCharacter={onOpenCharacter} onArchiveRequest={onArchiveRequest} chapters={chapters} />
    </CharacterStoreProvider>
  );
}
