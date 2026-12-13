// ============================================================================
// M-Rec-1 T05 · 推荐面板八态状态机（纯函数，无 IO / 无 React 依赖）
// 依据：docs/01-产品与设计/工作台推荐候选集与面板状态机.md §六
//       docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §四 §五 §六
//
// 职责：
//   - 八态迁移：collapsed / opening / loading / ready / stale / error /
//     empty_cold / empty_hint（契约 RECOMMEND_PANEL_STATES）
//   - reqId 竞态丢弃：返回时 reqId ≠ 最新则整条响应丢弃（技术方案 §四）
//   - 「换一批」exclude 策略：当前展示 ∪ 本批；连续 3 次清空防挖空（§6.3）
//   - 角标：ready 且存在 score>0.5 的新 id（相对上次 collapsed 快照）→ 数字；
//     打开面板后清角标（§6.4）
//   - CITE_SUCCESS 标已引用 / ADD_GENERATION 标「已加入」（任务卡 T05）
//
// 生命周期：会话内有效，组件卸载即丢弃。防抖计时在组件层（setTimeout），
// 本文件只做状态迁移，便于单测穷举迁移表。
// 依赖：仅 @storyforge/contracts 类型与常量。
// ============================================================================

import {
  RECOMMEND_DISPLAY_DEFAULT,
  type RecommendDegradeReason,
  type RecommendEmptyReason,
  type RecommendItem,
  type RecommendPanelState,
  type RecommendResponse
} from '@storyforge/contracts';

/** 文本上下文防抖（§6.3：文本 800ms） */
export const TEXT_DEBOUNCE_MS = 800;
/** 出场角色上下文防抖（§6.3：角色 300ms） */
export const CHARACTER_DEBOUNCE_MS = 300;
/** 角标分数阈值：score > 0.5 的新候选才计入角标（§6.4） */
export const BADGE_SCORE_THRESHOLD = 0.5;
/** 「换一批」连续次数达阈值后清空 exclude，避免候选池被挖空（§6.3） */
export const NEXT_BATCH_CLEAR_THRESHOLD = 3;

/** 卡片操作态：引用中 / 本会话已引用 / 已加入生成（§七） */
export type RecommendCardStatus = 'idle' | 'citing' | 'cited' | 'added' | 'fail';

export interface RecommendationPanelState {
  /** 八态 */
  status: RecommendPanelState;
  /** 面板是否处于打开态（决定背景刷新是否点亮角标） */
  open: boolean;
  /** 当前展示的候选（八态 ready/stale/empty_* 各自的 UI 数据源） */
  items: RecommendItem[];
  /** 上一版候选（CLOSE 保留 lastItems；失败时作为 stale 显示，§6.1） */
  cache: RecommendItem[];
  /** 最近一次响应回传的 req_id（契约原样回传） */
  lastResponseReqId: string | null;
  /** 最新一次发起的请求标识（FETCH_OK/FAIL 与之不等即丢弃） */
  reqId: string | null;
  /** 空面板原因（empty_cold / empty_hint 文案分流） */
  emptyReason: RecommendEmptyReason | null;
  /** 服务端降级标记与原因（一跳失败 / 行为库不可用） */
  degraded: boolean;
  degradeReasons: RecommendDegradeReason[];
  /** 「换一批」累计排除项 */
  excludeIds: string[];
  /** 连续「换一批」次数（达阈值归零并清空 exclude） */
  nextBatchCount: number;
  /** 上次 collapsed 时的 id 快照（角标「新候选」基准） */
  snapshotIds: string[];
  /** 角标数字（0 = 不显示） */
  badge: number;
  /** 本会话已引用（CITE_SUCCESS） */
  citedIds: string[];
  /** 引用请求进行中（按钮 loading） */
  citingIds: string[];
  /** 已加入生成（extras 视图） */
  addedIds: string[];
  /** 已展开理由的卡片 */
  reasonOpenIds: string[];
  /** 上下文变更后待刷新（防抖窗口内由组件决定是否发请求） */
  needsRefresh: boolean;
  /** 引用失败文案（不阻塞编辑器，§6.1 error 态口径） */
  citeError: string | null;
}

export type RecommendationPanelAction =
  | { type: 'OPEN' }
  | { type: 'OPENING_DONE' }
  | { type: 'CLOSE' }
  | { type: 'FETCH_START'; reqId: string }
  | { type: 'FETCH_OK'; reqId: string; response: RecommendResponse }
  | { type: 'FETCH_FAIL'; reqId: string; message?: string }
  | { type: 'CONTEXT_CHANGED' }
  | { type: 'REFRESH' }
  | { type: 'NEXT_BATCH' }
  | { type: 'CITE_START'; id: string }
  | { type: 'CITE_SUCCESS'; id: string }
  | { type: 'CITE_FAIL'; id: string; message: string }
  | { type: 'ADD_GENERATION'; id: string }
  | { type: 'REMOVE_GENERATION'; id: string }
  | { type: 'TOGGLE_REASON'; id: string }
  | { type: 'RETRY' };

/** 初始态：折叠、无候选、无角标（工作台默认挂载形态） */
export function createRecommendationPanelState(): RecommendationPanelState {
  return {
    status: 'collapsed',
    open: false,
    items: [],
    cache: [],
    lastResponseReqId: null,
    reqId: null,
    emptyReason: null,
    degraded: false,
    degradeReasons: [],
    excludeIds: [],
    nextBatchCount: 0,
    snapshotIds: [],
    badge: 0,
    citedIds: [],
    citingIds: [],
    addedIds: [],
    reasonOpenIds: [],
    needsRefresh: false,
    citeError: null
  };
}

/** 角标候选数：score 超阈且不在上次折叠快照内（§6.4） */
function countBadge(items: RecommendItem[], snapshotIds: string[]): number {
  const snapshot = new Set(snapshotIds);
  return items.filter((item) => item.score > BADGE_SCORE_THRESHOLD && !snapshot.has(item.id)).length;
}

/** 面板默认展示条数：契约 RECOMMEND_DISPLAY_DEFAULT（5），展开看 8（§二 决策 2） */
export function visibleItems(state: RecommendationPanelState, expanded: boolean): RecommendItem[] {
  return expanded ? state.items : state.items.slice(0, RECOMMEND_DISPLAY_DEFAULT);
}

/** 卡片操作态：已加入 > 已引用 > 引用中 > 默认 */
export function cardStatusOf(state: RecommendationPanelState, id: string): RecommendCardStatus {
  if (state.citingIds.includes(id)) return 'citing';
  if (state.addedIds.includes(id)) return 'added';
  if (state.citedIds.includes(id)) return 'cited';
  return 'idle';
}

/** 是否已展开该卡片理由 */
export function isReasonOpen(state: RecommendationPanelState, id: string): boolean {
  return state.reasonOpenIds.includes(id);
}

function addIdOnce(list: string[], id: string): string[] {
  return list.includes(id) ? list : [...list, id];
}

function removeId(list: string[], id: string): string[] {
  return list.filter((item) => item !== id);
}

/**
 * 八态 reducer。
 *
 * 迁移要点：
 *  - FETCH_OK 竞态：reqId 不等直接原样返回（不触碰任何字段）。
 *  - FETCH_FAIL 有缓存 → stale（展示缓存 + 弱提示），无缓存 → error（§6.1）。
 *  - CONTEXT_CHANGED 有缓存先保持 ready 显示旧数据再替换，避免闪空（§6.2）。
 *  - CLOSE 保留 lastItems 进 cache，并把当前展示 id 存为角标快照基准。
 */
export function recommendationPanelReducer(
  state: RecommendationPanelState,
  action: RecommendationPanelAction
): RecommendationPanelState {
  switch (action.type) {
    case 'OPEN':
      // 打开面板即清角标（§6.4）
      if (state.status !== 'collapsed') return state;
      return { ...state, status: 'opening', open: true, badge: 0 };

    case 'OPENING_DONE':
      if (state.status !== 'opening') return state;
      return { ...state, status: 'loading' };

    case 'CLOSE':
      // 保留 lastItems：折叠后背景刷新据此算角标，失败时也能回到缓存
      return {
        ...state,
        status: 'collapsed',
        open: false,
        snapshotIds: state.items.length > 0 ? state.items.map((item) => item.id) : state.snapshotIds,
        cache: state.items.length > 0 ? state.items : state.cache,
        needsRefresh: false
      };

    case 'FETCH_START':
      // 有缓存时不闪空：仍走 loading，但 items 保留上一版供骨架期展示
      return { ...state, status: 'loading', reqId: action.reqId, needsRefresh: false };

    case 'FETCH_OK': {
      // reqId 竞态丢弃（技术方案 §四；G2）
      if (action.reqId !== state.reqId) return state;
      const { response } = action;
      const hasItems = response.items.length > 0;
      const status: RecommendPanelState = !hasItems
        ? (response.empty_reason === 'cold_start' ? 'empty_cold' : 'empty_hint')
        : 'ready';
      return {
        ...state,
        status,
        items: response.items,
        // 新一轮空列表不冲掉缓存，失败时仍能回到 stale
        cache: hasItems ? response.items : state.cache,
        lastResponseReqId: response.req_id,
        emptyReason: response.empty_reason,
        degraded: response.degraded,
        degradeReasons: response.reasons,
        // 仅折叠态（背景刷新）点亮角标；打开态不显示角标
        badge: state.open ? 0 : countBadge(response.items, state.snapshotIds),
        citeError: null
      };
    }

    case 'FETCH_FAIL': {
      if (action.reqId !== state.reqId) return state;
      // 有缓存 → stale（展示缓存 + 弱提示），无缓存 → error（§6.1）
      return state.cache.length > 0
        ? { ...state, status: 'stale', items: state.cache, needsRefresh: true }
        : { ...state, status: 'error', items: [], needsRefresh: true, citeError: action.message ?? null };
    }

    case 'CONTEXT_CHANGED':
      // 防抖窗口内先标记待刷新；有缓存保持 ready 显示旧数据，无缓存直接 loading（§6.2）
      if (state.cache.length > 0) return { ...state, status: 'ready', needsRefresh: true };
      return { ...state, status: 'loading', needsRefresh: true };

    case 'REFRESH':
      return { ...state, status: 'loading', needsRefresh: false };

    case 'NEXT_BATCH': {
      // exclude = 当前展示 ∪ 本批；连续 3 次清空防挖空（§6.3）
      const nextCount = state.nextBatchCount + 1;
      const reached = nextCount >= NEXT_BATCH_CLEAR_THRESHOLD;
      return {
        ...state,
        status: 'loading',
        excludeIds: reached ? [] : [...state.excludeIds, ...state.items.map((item) => item.id)],
        nextBatchCount: reached ? 0 : nextCount,
        needsRefresh: false
      };
    }

    case 'CITE_START':
      return state.citingIds.includes(action.id)
        ? state
        : { ...state, citingIds: addIdOnce(state.citingIds, action.id), citeError: null };

    case 'CITE_SUCCESS':
      // 标已引用（不移除列表，保留「可选补一条」的 UI 余地）
      return {
        ...state,
        citingIds: removeId(state.citingIds, action.id),
        citedIds: addIdOnce(state.citedIds, action.id),
        citeError: null
      };

    case 'CITE_FAIL':
      return {
        ...state,
        citingIds: removeId(state.citingIds, action.id),
        citeError: action.message
      };

    case 'ADD_GENERATION':
      return { ...state, addedIds: addIdOnce(state.addedIds, action.id) };

    case 'REMOVE_GENERATION':
      return { ...state, addedIds: removeId(state.addedIds, action.id) };

    case 'TOGGLE_REASON':
      return {
        ...state,
        reasonOpenIds: isReasonOpen(state, action.id)
          ? removeId(state.reasonOpenIds, action.id)
          : addIdOnce(state.reasonOpenIds, action.id)
      };

    case 'RETRY':
      // error / stale → loading；其余态忽略（§6.2）
      if (state.status !== 'error' && state.status !== 'stale') return state;
      return { ...state, status: 'loading', needsRefresh: false, citeError: null };

    default:
      return state;
  }
}