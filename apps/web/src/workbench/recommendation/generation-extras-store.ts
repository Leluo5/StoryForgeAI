// ============================================================================
// M-Rec-1 T05 · 契约版 GenerationExtras 单例 store（「将带入生成」会话态）
// 依据：packages/contracts/src/recommendation.ts §GenerationExtras
//       docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §五 双向同步
//
// 职责：
//   - 唯一事实来源：面板「加入生成」与生成前确认条（generation-bar.tsx）
//     都是它的视图。
//   - extra_focus_ids / extra_entry_ids / extra_context_tags / labels 四字段，
//     上限取契约 RECOMMEND_EXTRAS_MAX（3），不硬编码。
//   - 与 generation-selection.ts（M3c-5 确认条「已选待带入条目」）双向协调：
//     加入推荐条目同步写入 generationSelectionStore；移除时同步清掉对应 entry。
//
// 生命周期：会话内有效，页面刷新即自然清空（refresh 可丢，契约注释）。
// 依赖：仅 @storyforge/contracts 常量与函数，不触碰 UI / 网络层。
// ============================================================================

import {
  RECOMMEND_EXTRAS_MAX,
  emptyGenerationExtras,
  hasGenerationExtras
} from '@storyforge/contracts';
import type { GenerationExtras, RecommendItem } from '@storyforge/contracts';
import { generationSelectionStore } from '../generation-selection';

/** 可带入上限：直接取契约常量（3），不硬编码 */
export const GENERATION_EXTRAS_LIMIT = RECOMMEND_EXTRAS_MAX;

export interface GenerationExtrasState {
  extras: GenerationExtras;
  /** 因超限被拒绝的条目 id（供面板提示「已达上限」） */
  rejected: string[];
}

export type GenerationExtrasAction =
  | { type: 'ADD_ENTRY'; item: RecommendItem }
  | { type: 'ADD_FOCUS'; id: string; label: string }
  | { type: 'ADD_TAG'; tag: string }
  | { type: 'REMOVE'; id: string }
  | { type: 'CLEAR' };

export interface GenerationExtrasStore {
  getState: () => GenerationExtrasState;
  dispatch: (action: GenerationExtrasAction) => void;
  subscribe: (listener: () => void) => () => void;
}

/** 空态 */
function emptyState(): GenerationExtrasState {
  return { extras: emptyGenerationExtras(), rejected: [] };
}

/** 是否已达条数上限（entry 与 focus 共用 RECOMMEND_EXTRAS_MAX，§五） */
export function isExtrasFull(extras: GenerationExtras): boolean {
  return extras.extra_entry_ids.length + extras.extra_focus_ids.length >= GENERATION_EXTRAS_LIMIT;
}

/** 该 id 是否已在 extras（entry 或 focus） */
export function isInExtras(extras: GenerationExtras, id: string): boolean {
  return extras.extra_entry_ids.includes(id) || extras.extra_focus_ids.includes(id);
}

/** 加入一条推荐条目（entry）：同步写 generationSelectionStore 确认条 */
function addEntry(extras: GenerationExtras, item: RecommendItem): GenerationExtras {
  if (isInExtras(extras, item.id)) return extras;
  if (isExtrasFull(extras)) return extras;

  const next: GenerationExtras = {
    ...extras,
    extra_entry_ids: [...extras.extra_entry_ids, item.id],
    labels: { ...extras.labels, [item.id]: item.title }
  };
  // 双向协调：同步到 M3c-5 确认条（entry_id 复用 item.id，避免超限被拒）
  generationSelectionStore.dispatch({
    type: 'ADD',
    items: [{ entry_id: item.id, title: item.title, entry_type: item.type }]
  });
  return next;
}

/** 加入焦点（character）：只进 extra_focus_ids，不写确认条（focus 不入生成载荷） */
function addFocus(extras: GenerationExtras, id: string, label: string): GenerationExtras {
  if (isInExtras(extras, id)) return extras;
  if (isExtrasFull(extras)) return extras;
  return {
    ...extras,
    extra_focus_ids: [...extras.extra_focus_ids, id],
    labels: { ...extras.labels, [id]: label }
  };
}

/** 移除：entry 与 focus 都可能命中，同步清确认条对应 entry */
function remove(extras: GenerationExtras, id: string): GenerationExtras {
  const next: GenerationExtras = {
    ...extras,
    extra_focus_ids: extras.extra_focus_ids.filter((item) => item !== id),
    extra_entry_ids: extras.extra_entry_ids.filter((item) => item !== id)
  };
  const labels = { ...next.labels };
  delete labels[id];
  // 双向协调：从确认条移除
  generationSelectionStore.dispatch({ type: 'REMOVE', entryId: id });
  return { ...next, labels };
}

/** reducer：ADD_ENTRY/ADD_FOCUS 走上限去重，rejected 记录超限；REMOVE/CLEAR 清 rejected */
function generationExtrasReducer(
  state: GenerationExtrasState,
  action: GenerationExtrasAction
): GenerationExtrasState {
  switch (action.type) {
    case 'ADD_ENTRY': {
      if (isInExtras(state.extras, action.item.id)) return state;
      if (isExtrasFull(state.extras)) {
        return { ...state, rejected: [...state.rejected, action.item.id] };
      }
      return { ...state, extras: addEntry(state.extras, action.item), rejected: [] };
    }
    case 'ADD_FOCUS': {
      if (isInExtras(state.extras, action.id)) return state;
      if (isExtrasFull(state.extras)) {
        return { ...state, rejected: [...state.rejected, action.id] };
      }
      return { ...state, extras: addFocus(state.extras, action.id, action.label), rejected: [] };
    }
    case 'ADD_TAG': {
      if (state.extras.extra_context_tags.includes(action.tag)) return state;
      return {
        ...state,
        extras: { ...state.extras, extra_context_tags: [...state.extras.extra_context_tags, action.tag] }
      };
    }
    case 'REMOVE':
      return { ...state, extras: remove(state.extras, action.id), rejected: [] };
    case 'CLEAR': {
      // 清空确认条
      generationSelectionStore.dispatch({ type: 'CLEAR' });
      return emptyState();
    }
    default:
      return state;
  }
}

/** 极简受控 store（形态与 createGenerationSelectionStore 一致，无框架依赖） */
export function createGenerationExtrasStore(): GenerationExtrasStore {
  let state = emptyState();
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = generationExtrasReducer(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

/** 模块级单例（工作台全局唯一事实来源） */
export const generationExtrasStore = createGenerationExtrasStore();

/** 是否已有内容（确认条显隐判定，复用契约函数） */
export function hasExtras(extras: GenerationExtras): boolean {
  return hasGenerationExtras(extras);
}

/** 生成载荷里的 extras 片段（字段名与 subgraphRequestSchema 一致） */
export interface GenerationExtrasPayload {
  extra_focus_ids?: string[];
  extra_entry_ids?: string[];
}

/** 去重保序并截断到上限（纯函数） */
function uniqueCapped(ids: string[]): string[] {
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    if (picked.length >= GENERATION_EXTRAS_LIMIT) break;
    seen.add(id);
    picked.push(id);
  }
  return picked;
}

/**
 * M-Rec-1 前端接线：把会话 extras 转成 createAiTask 的 input_summary 片段。
 * 服务端 read 点为 input_summary.extra_focus_ids / extra_entry_ids（apps/api 的 ai-task.service）。
 * 去重保序、各截断到 RECOMMEND_EXTRAS_MAX；空数组不出现在载荷里，保证无 extras 时与原载荷逐字节一致。
 */
export function buildGenerationExtrasPayload(extras: GenerationExtras): GenerationExtrasPayload {
  const focusIds = uniqueCapped(extras.extra_focus_ids);
  const entryIds = uniqueCapped(extras.extra_entry_ids);
  return {
    ...(focusIds.length > 0 ? { extra_focus_ids: focusIds } : {}),
    ...(entryIds.length > 0 ? { extra_entry_ids: entryIds } : {})
  };
}