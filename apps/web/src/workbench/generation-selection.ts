// ============================================================================
// M3c-5 T10 · 生成前知识注入 · 本轮会话「已选待带入条目」状态层
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.3
//
// 职责：
//   - GenerationSelectionItem：抽屉「加入生成」选中的条目标识（id / 标题 / 类型）
//   - GENERATION_SELECTION_LIMIT：可带入上限，直接取契约常量 KNOWLEDGE_INJECTION_MAX_ENTRIES（不硬编码 8）
//   - addSelectionItems：纯函数，按 entry_id 去重 + 超限截断（被丢弃的进 rejected）
//   - createGenerationSelectionStore：极简 store（getState / dispatch / subscribe），
//     形态与 ../knowledge/knowledge-state.ts 的 createKnowledgeStore 一致（无框架依赖）
//
// 生命周期：本轮会话内有效，生成成功由工作台 dispatch CLEAR；页面刷新即自然清空。
// 依赖：仅 @storyforge/contracts 常量，不触碰任何 UI 组件与网络层。
// ============================================================================

import { KNOWLEDGE_INJECTION_MAX_ENTRIES } from '@storyforge/contracts';

/** 本轮待带入条目（只保留确认条与生成所需的最小字段） */
export interface GenerationSelectionItem {
  entry_id: string;
  title: string;
  entry_type: string;
}

/** 待带入条目上限：与服务端注入上限（KNOWLEDGE_INJECTION_MAX_ENTRIES）同源 */
export const GENERATION_SELECTION_LIMIT = KNOWLEDGE_INJECTION_MAX_ENTRIES;

export interface GenerationSelectionState {
  /** 已选待带入条目（按加入顺序，已按 entry_id 去重） */
  items: GenerationSelectionItem[];
  /** 因超过上限而被移除的条目（供确认条提示「已移除 N 条」） */
  rejected: GenerationSelectionItem[];
}

export type GenerationSelectionAction =
  | { type: 'ADD'; items: GenerationSelectionItem[] }
  | { type: 'REMOVE'; entryId: string }
  | { type: 'CLEAR' };

export interface GenerationSelectionStore {
  getState: () => GenerationSelectionState;
  dispatch: (action: GenerationSelectionAction) => void;
  subscribe: (listener: () => void) => () => void;
}

const emptyState: GenerationSelectionState = { items: [], rejected: [] };

/** 去重 + 截断（纯函数）：已存在的 entry_id 不重复添加且保持原顺序；超出上限的进 rejected */
export function addSelectionItems(
  items: GenerationSelectionItem[],
  incoming: GenerationSelectionItem[]
): { items: GenerationSelectionItem[]; rejected: GenerationSelectionItem[] } {
  const next = items.slice();
  const rejected: GenerationSelectionItem[] = [];

  for (const candidate of incoming) {
    if (next.some((item) => item.entry_id === candidate.entry_id)) continue;
    if (next.length >= GENERATION_SELECTION_LIMIT) {
      rejected.push(candidate);
      continue;
    }
    next.push(candidate);
  }

  return { items: next, rejected };
}

/** reducer：ADD 走去重/截断并记录 rejected；REMOVE / CLEAR 时清空 rejected */
function generationSelectionReducer(
  state: GenerationSelectionState,
  action: GenerationSelectionAction
): GenerationSelectionState {
  switch (action.type) {
    case 'ADD': {
      const { items, rejected } = addSelectionItems(state.items, action.items);
      return { items, rejected };
    }
    case 'REMOVE':
      return {
        items: state.items.filter((item) => item.entry_id !== action.entryId),
        rejected: []
      };
    case 'CLEAR':
      return emptyState;
    default:
      return state;
  }
}

/** 极简受控 store：dispatch 后通知全部订阅者，subscribe 返回退订函数 */
export function createGenerationSelectionStore(): GenerationSelectionStore {
  let state = emptyState;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch: (action) => {
      const next = generationSelectionReducer(state, action);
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

/** 工作台与抽屉共用的单例（同一轮会话内共享选择） */
export const generationSelectionStore = createGenerationSelectionStore();