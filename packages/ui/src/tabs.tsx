import { useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TabItem {
  key: string;
  label: ReactNode;
  /** 禁用该页签 */
  disabled?: boolean;
  /** W20：页签角标（只提示数量，不自动抢占内容）；0 或未传不渲染 */
  badge?: number;
  /** 角标的无障碍文案（缺省「N 条」） */
  badgeLabel?: string;
}

export interface TabsProps {
  items: TabItem[];
  activeKey: string;
  onChange: (key: string) => void;
  /** 页签下方内容面板 */
  children?: ReactNode;
  /** 外层容器 className */
  className?: string;
  /** tablist 的无障碍名称（aria-label） */
  label?: string;
}

/**
 * 页签容器。受控组件：activeKey + onChange。
 * W3 T5 APG tabs：roving tabindex（激活页签 0，其余 -1）；←/→ 循环移动并自动激活
 * （跳过禁用项）；Home/End 首尾。tab 与 panel 经 aria-controls / aria-labelledby 关联。
 */
export function Tabs({ items, activeKey, onChange, children, className, label }: TabsProps) {
  const classes = ['sf-tabs', className ?? ''].filter(Boolean).join(' ');
  const baseId = useId();
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const enabledKeys = items.filter((item) => !item.disabled).map((item) => item.key);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentKey: string): void => {
    if (enabledKeys.length === 0) return;
    const currentIdx = enabledKeys.indexOf(currentKey);
    let nextIdx: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabledKeys.length;
        break;
      case 'ArrowLeft':
        nextIdx = currentIdx < 0 ? enabledKeys.length - 1 : (currentIdx - 1 + enabledKeys.length) % enabledKeys.length;
        break;
      case 'Home':
        nextIdx = 0;
        break;
      case 'End':
        nextIdx = enabledKeys.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextKey = enabledKeys[nextIdx]!;
    onChange(nextKey);
    tabRefs.current.get(nextKey)?.focus();
  };

  return (
    <div className={classes}>
      <div className="sf-tabs__list" role="tablist" aria-label={label}>
        {items.map((item) => {
          const active = item.key === activeKey;
          return (
            <button
              key={item.key}
              ref={(el) => {
                if (el) tabRefs.current.set(item.key, el);
                else tabRefs.current.delete(item.key);
              }}
              id={`${baseId}-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${baseId}-panel`}
              tabIndex={active ? 0 : -1}
              disabled={item.disabled}
              className={['sf-tabs__tab', active ? 'sf-tabs__tab--active' : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => onChange(item.key)}
              onKeyDown={(event) => handleTabKeyDown(event, item.key)}
            >
              {item.label}
              {typeof item.badge === 'number' && item.badge > 0 ? (
                <span className="sf-tabs__badge" aria-label={item.badgeLabel ?? `${item.badge} 条`}>
                  {item.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div
        id={`${baseId}-panel`}
        className="sf-tabs__panel"
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${activeKey}`}
      >
        {children}
      </div>
    </div>
  );
}
