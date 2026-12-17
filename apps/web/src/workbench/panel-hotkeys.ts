// W20 T07 · 面板快捷键（右侧面板强化设计 §八；口径：Ctrl+Alt+方向键，默认开启、可关闭）
// ← / → 在五个固定身份间切换；↑ / ↓ 展开、折叠右栏。
// 输入框、文本域、下拉与 contenteditable 聚焦时不拦截，避免抢编辑器与表单输入。

export const PANEL_HOTKEY_STORAGE_KEY = 'workbench.panelHotkeys';

export interface HotkeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type PanelHotkeyAction = 'next' | 'prev' | 'expand' | 'collapse';

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  target?: EventTarget | null;
}

function defaultStorage(): HotkeyStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** 默认开启；只认显式关闭（'0' / 'false' / 'off' / 'no'） */
export function isPanelHotkeyEnabled(storage?: HotkeyStorage): boolean {
  const store = storage ?? defaultStorage();
  if (!store) return true;
  const raw = store.getItem(PANEL_HOTKEY_STORAGE_KEY)?.trim().toLowerCase();
  if (raw == null || raw === '') return true;
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function setPanelHotkeyEnabled(enabled: boolean, storage?: HotkeyStorage): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  store.setItem(PANEL_HOTKEY_STORAGE_KEY, enabled ? '1' : '0');
}

/** 可编辑目标：输入类控件或 contenteditable 内不触发面板快捷键 */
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

export function resolvePanelHotkey(event: KeyLike, enabled: boolean): PanelHotkeyAction | null {
  if (!enabled) return null;
  if (!event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey) return null;
  if (isEditableTarget(event.target)) return null;
  switch (event.key) {
    case 'ArrowRight': return 'next';
    case 'ArrowLeft': return 'prev';
    case 'ArrowUp': return 'expand';
    case 'ArrowDown': return 'collapse';
    default: return null;
  }
}
