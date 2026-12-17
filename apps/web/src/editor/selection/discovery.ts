// W22 可发现性（P2）· 一次性轻提示（设计 §5.1）
// 口径：首次使用提示一次「右键或划词可调用 AI」，可关闭，关闭后不再出现（作者维度本机持久化）。
// 纯函数 + 常量，不依赖 React，storage 可注入便于测试。

export const SELECTION_HINT_STORAGE_KEY = 'editor.selectionHintDismissed.v1';
export const SELECTION_HINT_TEXT = '右键或划词可调用 AI';

export interface HintStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storageOrDefault(storage?: HintStorage): HintStorage | undefined {
  if (storage) return storage;
  return typeof localStorage !== 'undefined' ? localStorage : undefined;
}

/** 是否已关闭过提示（缺省 false，即首次使用需要展示） */
export function isSelectionHintDismissed(storage?: HintStorage): boolean {
  const store = storageOrDefault(storage);
  if (!store) return true; // 无 storage 环境（SSR/单测）不展示，避免反复打扰
  try {
    return store.getItem(SELECTION_HINT_STORAGE_KEY) === '1';
  } catch {
    return true;
  }
}

/** 关闭提示：写入本机标记，之后不再出现 */
export function dismissSelectionHint(storage?: HintStorage): void {
  const store = storageOrDefault(storage);
  if (!store) return;
  try {
    store.setItem(SELECTION_HINT_STORAGE_KEY, '1');
  } catch {
    // 写入失败时仅本次会话生效（组件本地 state），不影响主路径
  }
}
