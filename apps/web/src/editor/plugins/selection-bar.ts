import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

// ───────────────────────────── 划词浮条插件（T27） ─────────────────────────────
// 真源：交互细则 §3.1「划词浮条『更多』→ 同构菜单」+ D21（默认关，4 个高频动作）。
// 职责仅「选区变化 → 上报坐标」；渲染与命令执行由 selection-bar.tsx 负责（可单测）。

export interface SelectionBarCoords {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SelectionBarInfo {
  from: number;
  to: number;
  /** 选区末端视口坐标（浮条据此定位在选区上方） */
  coords: SelectionBarCoords;
}

export interface SelectionBarPluginOptions {
  /** 选区非空时上报；塌陷 / 失焦 / 卸载时上报 null */
  onSelectionChange: (info: SelectionBarInfo | null) => void;
}

export function createSelectionBarPlugin({ onSelectionChange }: SelectionBarPluginOptions): Plugin {
  return new Plugin({
    view(editorView: EditorView) {
      let lastSignature: string | null = null;
      let disposed = false;
      // TEMP-DIAG：浮条上报轨迹（定位 1024 档缺失，定位后移除）
      const diag = (entry: string): void => {
        if (typeof window === 'undefined') return;
        const w = window as unknown as { __sfBar?: string[] };
        const list = (w.__sfBar ??= []);
        list.push(entry);
        if (list.length > 80) list.shift();
      };

      const report = (): void => {
        if (disposed) return;
        const { selection } = editorView.state;
        if (selection.empty) {
          diag(`empty last=${lastSignature === null ? 'null' : 'set'}`);
          if (lastSignature !== null) {
            lastSignature = null;
            onSelectionChange(null);
          }
          return;
        }
        try {
          // AllSelection 的 to 可能落在文档末尾边界（doc.content.size），钳到最后一个可写位置再取坐标
          const probe = Math.min(selection.to, Math.max(0, editorView.state.doc.content.size - 1));
          const at = editorView.coordsAtPos(probe);
          const signature = `${selection.from}:${selection.to}:${at.top}:${at.left}`;
          if (signature === lastSignature) {
            diag(`dup:${signature}`);
            return;
          }
          lastSignature = signature;
          diag(`report:${signature}`);
          onSelectionChange({
            from: selection.from,
            to: selection.to,
            coords: { top: at.top, bottom: at.bottom, left: at.left, right: at.right }
          });
        } catch (error) {
          diag(`throw:${String(error).slice(0, 60)}`);
          // 视口尚未布局（隐藏页签/首帧）时静默跳过，下一次 update 再报
        }
      };

      return {
        update: report,
        destroy: () => {
          disposed = true;
          diag('destroy');
          onSelectionChange(null);
        }
      };
    },
    props: {
      handleDOMEvents: {
        // 编辑器失焦即收起；浮条自身 mousedown 已 preventDefault，不会触发这里
        blur: () => {
          if (typeof window !== 'undefined') {
            const w = window as unknown as { __sfBar?: string[] };
            (w.__sfBar ??= []).push('blur');
          }
          onSelectionChange(null);
          return false;
        }
      }
    }
  });
}
