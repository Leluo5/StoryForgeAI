// M-Ed-4 T04：联动事件总线。
// 真源：技术方案 §4.1 联动事件 —— 150ms 防抖；只广播类型；左右栏订阅，不直接互相调用；
//       不改变编辑器焦点；联动失败只记日志不阻断编辑。
// 模块级单例发布/订阅；防抖在发布端（emitSelectionContext），订阅端拿到的是最终防抖结果。
// 纯 TS，不依赖 React；时钟可注入便于单测。

import {
  LINKAGE_SELECTION_CLEAR,
  LINKAGE_SELECTION_CONTEXT,
  type LinkageEvent,
  type SelectionContext
} from './types';

export type LinkageListener = (event: LinkageEvent) => void;

/** 防抖延迟（技术方案 §4.1：150ms） */
export const LINKAGE_DEBOUNCE_MS = 150;

export interface LinkageBusOptions {
  /** 防抖延迟；缺省 150ms。测试可注入 0 或负值以立即触发。 */
  debounceMs?: number;
  /** 时钟（now / setTimeout / clearTimeout）；测试可注入假时钟。 */
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (handle: number) => void;
}

export interface LinkageBus {
  /** 发布选区上下文（防抖合并，只广播最终一次） */
  emitSelectionContext(context: SelectionContext): void;
  /** 发布选区清空（立即，不防抖：塌陷必须马上反映） */
  emitSelectionClear(): void;
  /** 订阅联动事件；返回取消订阅函数 */
  subscribe(listener: LinkageListener): () => void;
  /** 清空待发防抖（卸载时调用，避免发布到已卸载订阅者） */
  dispose(): void;
  /** 当前是否有待发的防抖事件（测试断言用） */
  hasPending(): boolean;
}

export function createLinkageBus(options: LinkageBusOptions = {}): LinkageBus {
  const debounceMs = options.debounceMs ?? LINKAGE_DEBOUNCE_MS;
  const nowFn = options.now ?? (() => Date.now());
  const setT = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms) as unknown as number);
  const clearT = options.clearTimeoutFn ?? ((h) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>));

  const listeners = new Set<LinkageListener>();
  let pendingContext: SelectionContext | null = null;
  let timer: number | null = null;
  let firstStamp = 0;

  const emit = (event: LinkageEvent): void => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // 联动失败只记日志，不阻断编辑（技术方案 §4.1）。
        // 无 console 环境（Node 极端）下静默。
        // eslint-disable-next-line no-console
        console.warn('[linkage] 联动订阅者执行失败，已跳过', event);
      }
    }
  };

  const firePending = (): void => {
    const ctx = pendingContext;
    pendingContext = null;
    timer = null;
    if (ctx) emit({ type: LINKAGE_SELECTION_CONTEXT, context: ctx });
  };

  return {
    emitSelectionContext(context) {
      // 首次触发启动计时；期间合并后续上下文，只保留最后一次（防抖尾沿）。
      pendingContext = context;
      if (timer !== null) return;
      firstStamp = nowFn();
      const delay = Math.max(0, debounceMs);
      timer = setT(firePending, delay);
      // 若 debounceMs 为 0，setT 可能同步执行（假时钟），此时 firePending 已清 timer。
      if (timer === null && pendingContext) firePending();
    },

    emitSelectionClear() {
      // 塌陷立即广播，取消任何待发防抖（避免 clear 后仍发出旧 context）。
      if (timer !== null) {
        clearT(timer);
        timer = null;
      }
      pendingContext = null;
      emit({ type: LINKAGE_SELECTION_CLEAR });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    dispose() {
      if (timer !== null) {
        clearT(timer);
        timer = null;
      }
      pendingContext = null;
      listeners.clear();
    },

    hasPending() {
      return pendingContext !== null && timer !== null;
    }
  };
}

/**
 * 模块级单例总线（应用进程内一个）。
 * 左右栏与编辑器通过 import 同一实例通信；测试用 createLinkageBus 独立实例。
 */
let singleton: LinkageBus | null = null;

export function getLinkageBus(): LinkageBus {
  if (!singleton) {
    singleton = createLinkageBus();
  }
  return singleton;
}

/** 仅测试用：重置单例（避免跨用例状态泄漏）。 */
export function resetLinkageBusForTest(): void {
  singleton?.dispose();
  singleton = null;
}
