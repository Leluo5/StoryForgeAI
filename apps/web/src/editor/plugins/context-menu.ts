import { Plugin as ProseMirrorPlugin, PluginKey } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { SelectionSnapshot } from '../types';

// ─────────────────────────── M-Ed-1 菜单插件（T08） ───────────────────────────
// 真源：交互细则 §5.1 打开菜单时序 + §2.2 EditorContextMenuHost。
// 本插件只负责「触发 + 采集快照与坐标」，不做任何渲染（技术方案 §三 决策 1）。
// 禁止 import React / ProseMirror 之外的 UI 库，保证可单测。

/** 菜单请求负载：插件上报给 host（细则 §5.1：snapshot + coords） */
export interface ContextMenuRequest {
  /** 打开瞬间的选区快照（C8 快照一致） */
  snapshot: SelectionSnapshot;
  /** 锚点坐标（选区末端，无选区取光标；§3.2-1） */
  coords: { top: number; bottom: number; left: number; right: number };
}

/** 打开途径（调试 / 播报区分） */
export type ContextMenuTrigger = 'contextmenu' | 'keyboard';

/** 插件配置：宿主注入 baseVersion 与上报回调 */
export interface ContextMenuPluginOptions {
  /** 打开瞬间读取章节版本（M1 保存控制器；快照一致 C8） */
  getBaseVersion: () => number;
  /** 上报菜单请求（host 渲染 portal） */
  onRequestMenu: (payload: ContextMenuRequest, trigger: ContextMenuTrigger) => void;
}

/** 从编辑器视口采集快照（§5.1：{from,to,text,baseVersion}） */
export function captureSnapshot(view: EditorView, baseVersion: number): SelectionSnapshot {
  const { from, to } = view.state.selection;
  const text = view.state.doc.textBetween(from, to, '\n', '\n');
  return { from, to, text, baseVersion };
}

/** 锚点坐标：有选区取选区末端，无选区取光标（§3.2-1） */
export function captureCoords(view: EditorView): { top: number; bottom: number; left: number; right: number } {
  const { from, to } = view.state.selection;
  const pos = from === to ? from : to;
  return view.coordsAtPos(pos);
}

/** 从右键事件采集坐标（右键菜单锚点即指针位置；§3.2） */
export function coordsFromEvent(
  clientX: number,
  clientY: number
): { top: number; bottom: number; left: number; right: number } {
  return { top: clientY, bottom: clientY, left: clientX, right: clientX };
}

export const contextMenuPluginKey = new PluginKey('m-ed-1-context-menu');

/**
 * 创建菜单插件。
 * - 右键：preventDefault，采集快照 + 指针坐标，上报（trigger=contextmenu）
 * - Shift+F10：无选区在光标处采集，有选区取选区末端（trigger=keyboard）
 * 插件不渲染、不 import React；菜单由 host 的 Portal 承载（§三决策 1）。
 */
export function createContextMenuPlugin(options: ContextMenuPluginOptions): ProseMirrorPlugin {
  const { getBaseVersion, onRequestMenu } = options;

  function requestAt(
    view: EditorView,
    coords: ContextMenuRequest['coords'],
    trigger: ContextMenuTrigger
  ): void {
    const snapshot = captureSnapshot(view, getBaseVersion());
    onRequestMenu({ snapshot, coords }, trigger);
  }

  return new ProseMirrorPlugin({
    key: contextMenuPluginKey,
    props: {
      handleDOMEvents: {
        contextmenu(view: EditorView, event: Event): boolean {
          const mouse = event as MouseEvent & { isComposing?: boolean };
          // IME 组合期间不打开菜单，也不让浏览器默认菜单打断组合（I-05）
          if (view.composing || mouse.isComposing) {
            event.preventDefault();
            return true;
          }
          // 统一 preventDefault，禁用浏览器默认菜单（§5.1）。
          event.preventDefault();
          requestAt(view, coordsFromEvent(mouse.clientX, mouse.clientY), 'contextmenu');
          return true;
        },
      },
      // 键盘触发：Shift+F10 打开菜单（等同右键）
      handleKeyDown(view: EditorView, event: KeyboardEvent): boolean {
        if (view.composing) return false;
        if (event.key === 'F10' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
          event.preventDefault();
          requestAt(view, captureCoords(view), 'keyboard');
          return true;
        }
        return false;
      },
    },
  });
}
