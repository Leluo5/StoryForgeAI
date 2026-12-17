import { describe, expect, it } from 'vitest';
import {
  SELECTION_HINT_STORAGE_KEY,
  SELECTION_HINT_TEXT,
  dismissSelectionHint,
  isSelectionHintDismissed,
  type HintStorage
} from './discovery';

function memoryStorage(): HintStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    }
  };
}

describe('W22 可发现性提示（只出现一次）', () => {
  it('首次未关闭；关闭后不再出现', () => {
    const storage = memoryStorage();
    expect(isSelectionHintDismissed(storage)).toBe(false);
    dismissSelectionHint(storage);
    expect(isSelectionHintDismissed(storage)).toBe(true);
    expect(storage.getItem(SELECTION_HINT_STORAGE_KEY)).toBe('1');
  });

  it('提示文案与产品口径一致', () => {
    expect(SELECTION_HINT_TEXT).toBe('右键或划词可调用 AI');
  });

  it('写入失败时仅本次会话生效（不抛错）', () => {
    const storage: HintStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    };
    expect(() => dismissSelectionHint(storage)).not.toThrow();
    expect(isSelectionHintDismissed(storage)).toBe(false);
  });
});
