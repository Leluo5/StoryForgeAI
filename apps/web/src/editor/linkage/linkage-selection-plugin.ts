// M-Ed-4 T04：联动选区上报插件。
// 真源：技术方案 §4.1 —— 选区变化广播 selection:context / selection:clear；
//       150ms 防抖（总线侧）；只广播类型；不改变焦点。
// ProseMirror 插件：选区非空且文本有变化时上报上下文，塌陷/失焦/卸载上报 clear。
// 纯逻辑不涉及 React；防抖与广播由 linkage-bus 负责，本插件只做「选区 → 上下文」转换。

import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { buildSelectionContext, type SelectionContext } from './types';

export interface LinkageSelectionPluginOptions {
  /** 当前章节 id（注入上下文） */
  chapterId: string;
  /** 联动开关：关时插件不上报（行为与当前一致，D12） */
  enabled: boolean;
  /** 上报回调：context 或 null（表示 clear） */
  onContext: (context: SelectionContext | null) => void;
}

/**
 * 创建联动选区插件。
 * 选区非空且文本（含 from/to）变化时上报 context；塌陷/失焦/卸载上报 null。
 * 只负责转换，不做防抖（防抖在总线 publish 端）。
 */
export function createLinkageSelectionPlugin({
  chapterId,
  enabled,
  onContext
}: LinkageSelectionPluginOptions): Plugin {
  // 状态不能放在插件工厂作用域：编辑器实例会被重建（空文档 → 真实文档），
  // Plugin 对象在多次创建间共享，旧实例 destroy 会把 disposed 置真，新实例便永远不上报（联动失效）。
  // 因此每个 view 各自持有状态；工厂层只保留「当前活跃 view 状态」指针，供 props.blur 读取。
  let active: LinkageViewState | null = null;

  return new Plugin({
    view(editorView: EditorView) {
      const state: LinkageViewState = { signature: null, disposed: false };
      active = state;

      const report = (): void => {
        if (state.disposed || !enabled) return;
        const { selection, doc } = editorView.state;
        if (selection.empty) {
          if (state.signature !== null) {
            state.signature = null;
            onContext(null);
          }
          return;
        }
        try {
          const from = Math.max(0, Math.min(selection.from, doc.content.size));
          const to = Math.max(from, Math.min(selection.to, doc.content.size));
          const text = doc.textBetween(from, to, '\n');
          const signature = `${from}:${to}:${text}`;
          if (signature === state.signature) return;
          state.signature = signature;
          onContext(buildSelectionContext(text, from, to, chapterId));
        } catch {
          // 视口尚未布局/文档异常时静默跳过，下一帧再报。
        }
      };

      return {
        update: report,
        destroy: () => {
          state.disposed = true;
          if (active === state) active = null;
          if (enabled && state.signature !== null) {
            state.signature = null;
            onContext(null);
          }
        }
      };
    },
    props: {
      handleDOMEvents: {
        // 编辑器失焦即清空联动（不抢焦点，D10）。
        blur: () => {
          const current = active;
          if (current && !current.disposed && enabled && current.signature !== null) {
            current.signature = null;
            onContext(null);
          }
          return false;
        }
      }
    }
  });
}

/** 单个编辑器 view 的联动状态（随 view 创建/销毁） */
interface LinkageViewState {
  /** 最近一次上报的选区签名，用于去重 */
  signature: string | null;
  /** view 是否已销毁 */
  disposed: boolean;
}
