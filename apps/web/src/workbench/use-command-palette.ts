import { useCallback, useEffect, useState } from 'react';

// ───────────────────────────── 命令面板唤起（M3c-12 T01） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §二 §八 + 设计 §十一。
// 键位口径（已确认 v1.0）：
//   - 主键 Ctrl/Cmd+K；备用 Ctrl/Cmd+Shift+P（Ctrl+K 可能被浏览器地址栏抢占）。
//   - 只在页面聚焦时（window keydown）处理并 preventDefault；不注册全局键位、不写入 M-Ed-4 键位表。
//   - `palette.enabled` 关闭时不监听、不渲染入口（回滚只需关开关）。

/** 主键（展示用文案；不写入 M-Ed-4 键位表） */
export const PALETTE_PRIMARY_SHORTCUT = 'Ctrl/Cmd+K';
/** 备用键（Ctrl+K 被抢占时的退路） */
export const PALETTE_SECONDARY_SHORTCUT = 'Ctrl/Cmd+Shift+P';

/** 键盘事件最小形态（便于单测构造，不依赖真实 KeyboardEvent） */
export interface PaletteShortcutEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * 是否命令面板唤起键：Ctrl/Cmd+K 或 Ctrl/Cmd+Shift+P。
 * 明确排除 Alt 组合与 Ctrl+Shift+K（避免与其它编辑器键位混淆）。
 */
export function isPaletteShortcut(event: PaletteShortcutEvent): boolean {
  if (event.altKey) return false;
  if (!event.ctrlKey && !event.metaKey) return false;
  const key = event.key.toLowerCase();
  if (key === 'k') return !event.shiftKey;
  if (key === 'p') return event.shiftKey === true;
  return false;
}

export interface CommandPaletteState {
  /** 面板是否打开 */
  open: boolean;
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
}

/**
 * 命令面板唤起 hook：负责开关状态与键位监听。
 * 开关关闭时不挂监听（回滚口径：关闭 `palette.enabled` 即无监听、无入口）。
 * @param enabled `palette.enabled` 开关值
 */
export function useCommandPalette(enabled: boolean): CommandPaletteState {
  const [open, setOpen] = useState(false);

  const openPalette = useCallback((): void => { setOpen(true); }, []);
  const closePalette = useCallback((): void => { setOpen(false); }, []);
  const togglePalette = useCallback((): void => { setOpen((prev) => !prev); }, []);

  // 开关关闭时清空打开态，避免「开着面板时关开关」留下残留浮层
  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isPaletteShortcut(event)) return;
      // 页面聚焦时接管键位：主键可能对应浏览器地址栏搜索，必须阻止默认行为
      event.preventDefault();
      setOpen((prev) => !prev);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);

  return { open, openPalette, closePalette, togglePalette };
}
