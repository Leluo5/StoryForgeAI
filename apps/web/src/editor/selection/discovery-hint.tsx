import { useState, type JSX } from 'react';
import {
  SELECTION_HINT_TEXT,
  dismissSelectionHint,
  isSelectionHintDismissed,
  type HintStorage
} from './discovery';

// W22 可发现性：首次使用一次轻提示（可关闭，不重复）。
// 只做渲染与本地标记；开关关闭时工作台不挂载本组件。

export interface SelectionDiscoveryHintProps {
  /** 本机存储（测试可注入）；缺省 localStorage */
  storage?: HintStorage | undefined;
  /** 关闭回调（宿主可记录灰点） */
  onDismiss?: (() => void) | undefined;
}

export function SelectionDiscoveryHint({ storage, onDismiss }: SelectionDiscoveryHintProps): JSX.Element | null {
  const [dismissed, setDismissed] = useState(() => isSelectionHintDismissed(storage));
  if (dismissed) return null;

  return (
    <div className="editor-selection-hint" role="note" aria-label="选区菜单提示">
      <span>{SELECTION_HINT_TEXT}</span>
      <button
        type="button"
        onClick={() => {
          dismissSelectionHint(storage);
          setDismissed(true);
          onDismiss?.();
        }}
      >
        知道了
      </button>
    </div>
  );
}
