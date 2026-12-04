// M-Ed-4 T04：联动事件 React 订阅 hook。
// 真源：技术方案 §4.1 —— 左栏/右栏订阅，不直接互相调用；不改变编辑器焦点。
// 订阅端（章节树 / 推荐面板 / 角色卡）用 useLinkage 读取选区上下文，
// 在 150ms 防抖后收到 selection:context 或 selection:clear。

import { useEffect, useRef, useState } from 'react';
import {
  LINKAGE_SELECTION_CLEAR,
  LINKAGE_SELECTION_CONTEXT,
  type LinkageEvent,
  type SelectionContext
} from './types';
import { getLinkageBus, type LinkageBus } from './linkage-bus';

export interface LinkageState {
  /** 最近一次选区上下文；clear 后为 null */
  context: SelectionContext | null;
  /** 是否处于「有选区」状态（区别于「从未收到事件」） */
  hasSelection: boolean;
}

const INITIAL: LinkageState = { context: null, hasSelection: false };

/**
 * 订阅联动事件。
 * @param bus 可注入测试总线；缺省用模块单例。
 * @returns 最近一次联动状态（选区上下文或已清空）
 */
export function useLinkage(bus?: LinkageBus): LinkageState {
  const [state, setState] = useState<LinkageState>(INITIAL);
  const busRef = useRef<LinkageBus | undefined>(bus);
  busRef.current = bus;

  useEffect(() => {
    const source = busRef.current ?? getLinkageBus();
    const onEvent = (event: LinkageEvent): void => {
      if (event.type === LINKAGE_SELECTION_CONTEXT) {
        setState({ context: event.context, hasSelection: true });
      } else if (event.type === LINKAGE_SELECTION_CLEAR) {
        setState({ context: null, hasSelection: false });
      }
    };
    const unsubscribe = source.subscribe(onEvent);
    return unsubscribe;
  }, []);

  return state;
}
