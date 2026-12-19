import { useEffect, useState } from 'react';

// W3 · 6f 纸感主题：只影响正文编辑区（背景/字色/行高/字体），不改全局浅色/深色。
// 偏好按设备保存在 localStorage；editor.paperTheme 关闭时不应用、不展示入口。

export type EditorTheme = 'default' | 'paper' | 'night';

export const EDITOR_THEME_KEY = 'editor.appearance.theme';
export const EDITOR_THEME_EVENT = 'storyforge:editor-theme';

export function readEditorTheme(): EditorTheme {
  try {
    const stored = localStorage.getItem(EDITOR_THEME_KEY);
    return stored === 'paper' || stored === 'night' ? stored : 'default';
  } catch {
    return 'default';
  }
}

export function writeEditorTheme(theme: EditorTheme): void {
  try { localStorage.setItem(EDITOR_THEME_KEY, theme); } catch { /* noop */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(EDITOR_THEME_EVENT, { detail: { theme } }));
  }
}

export function resetEditorThemeForTest(): void {
  try { localStorage.removeItem(EDITOR_THEME_KEY); } catch { /* noop */ }
}

export function useEditorTheme(enabled: boolean): [EditorTheme, (theme: EditorTheme) => void] {
  const [theme, setTheme] = useState<EditorTheme>(() => (enabled ? readEditorTheme() : 'default'));
  useEffect(() => {
    if (!enabled) { setTheme('default'); return; }
    const sync = (): void => setTheme(readEditorTheme());
    sync();
    window.addEventListener(EDITOR_THEME_EVENT, sync);
    return () => window.removeEventListener(EDITOR_THEME_EVENT, sync);
  }, [enabled]);
  return [enabled ? theme : 'default', (next) => { writeEditorTheme(next); setTheme(next); }];
}
