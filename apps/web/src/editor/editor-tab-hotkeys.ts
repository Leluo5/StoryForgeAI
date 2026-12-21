// ============================================================================
// M-Ed-5 · 多页签快捷键（设计：工作台壳层 · 卷 UI2 §七 交互细则）
// 键位：
//   - Ctrl/Cmd+Tab / Ctrl/Cmd+Shift+Tab：循环切换页签
//   - Ctrl/Cmd+W：关闭当前页签
//   - Ctrl/Cmd+T：打开章节选择器（新建页签）
//   - Alt+1..8：直达第 N 个页签
// 约束：
//   - 只识别上述组合，普通字符输入一律放行（不拦截正文输入）
//   - Alt+数字在部分键盘布局会输入字符，焦点在输入类控件时放行
//   - 浏览器会抢占 Ctrl+W / Ctrl+Tab / Ctrl+T，命中后由调用方 preventDefault
// ============================================================================

export type EditorTabHotkey =
  | { kind: 'cycle'; direction: 1 | -1 }
  | { kind: 'close' }
  | { kind: 'new' }
  | { kind: 'jump'; index: number };

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
}

/** 可编辑目标：输入框 / 文本域 / 下拉 / contenteditable（Alt+数字在其内不拦截） */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    closest?: (selector: string) => unknown;
  };
  if (element.isContentEditable === true) return true;
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof element.closest === 'function') {
    return Boolean(element.closest('[contenteditable="true"]'));
  }
  return false;
}

/** 解析页签快捷键；非页签组合返回 null（不消费事件） */
export function resolveEditorTabHotkey(event: KeyLike): EditorTabHotkey | null {
  if (event.isComposing) return null;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key;

  if (mod && !event.altKey && key === 'Tab') {
    return { kind: 'cycle', direction: event.shiftKey ? -1 : 1 };
  }
  if (mod && !event.altKey && !event.shiftKey) {
    const lower = key.toLowerCase();
    if (lower === 'w') return { kind: 'close' };
    if (lower === 't') return { kind: 'new' };
  }
  if (!mod && event.altKey && !event.shiftKey && /^[1-8]$/.test(key)) {
    // Alt+数字在输入控件内可能是字符输入，交给控件处理
    if (isEditableTarget(event.target)) return null;
    return { kind: 'jump', index: Number(key) - 1 };
  }
  return null;
}
