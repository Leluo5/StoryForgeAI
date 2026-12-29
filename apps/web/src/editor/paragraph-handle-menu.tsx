import type { JSX } from 'react';
import { SELECTION_COST_LABEL, type SelectionCost } from '@storyforge/contracts';
import './paragraph-handle.css';

export interface ParagraphMenuItem {
  id: string;
  label: string;
  cost: SelectionCost;
  disabled: boolean;
  run: () => void;
}

interface Props {
  items: readonly ParagraphMenuItem[];
  left: number;
  top: number;
  onClose: () => void;
}

/** 段落把手菜单：与章节树/剧情节点右键菜单同一视觉与耗时标签口径 */
export function ParagraphHandleMenu({ items, left, top, onClose }: Props): JSX.Element {
  return (
    <div
      className="paragraph-handle-menu"
      role="menu"
      aria-label="段落操作"
      tabIndex={-1}
      style={{ left, top }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <button
          type="button"
          key={item.id}
          role="menuitem"
          disabled={item.disabled}
          aria-label={item.cost ? `${item.label}（预计耗时${SELECTION_COST_LABEL[item.cost]}）` : item.label}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          {item.label}
          <span className="paragraph-handle-cost" aria-hidden="true">{SELECTION_COST_LABEL[item.cost]}</span>
        </button>
      ))}
    </div>
  );
}
