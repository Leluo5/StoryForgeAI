import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PALETTE_PRIMARY_SHORTCUT,
  PALETTE_SECONDARY_SHORTCUT,
} from './use-command-palette';
import {
  normalizeQuery,
  selectPaletteItems,
  type PaletteCommand,
  type PaletteGroupModel,
  type RecentEntry,
} from './commands/palette-items';
import './command-palette.css';

// ───────────────────────────── 命令面板（M3c-12 T02 / T05） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §四 §5.2 §7 + 03-任务规划 T02/T05。
// T02：640px 浮层、搜索输入、分组列表、空查询（最近 5 + 建议 6 + 最近 3 章）、鼠标与 Enter/Esc。
// T05：↑↓/Home/End、Tab 焦点陷阱、IME 组合保护、combobox/listbox/option 语义、aria-live、
//      关闭归还焦点（触发元素卸载时回编辑器）。面板只消费传入条目，不自行拉数据。

/** 关闭原因（埋点 palette_close 口径） */
export type PaletteCloseReason = 'esc' | 'execute' | 'outside';

export interface CommandPaletteProps {
  open: boolean;
  /** 已合成的条目（上层负责冻结上下文） */
  items: readonly PaletteCommand[];
  /** 最近使用（只含 id 与时间） */
  recent?: readonly RecentEntry[];
  onClose(reason: PaletteCloseReason): void;
  /** 执行条目：上层负责上下文校验、执行与写最近使用 */
  onExecute(item: PaletteCommand): void;
  /** 查询长度桶埋点（不上传查询文本） */
  onQueryBucket?(bucket: '0' | '1-3' | '4+'): void;
  placeholder?: string;
}

function bucketOf(length: number): '0' | '1-3' | '4+' {
  if (length === 0) return '0';
  return length <= 3 ? '1-3' : '4+';
}

/** 把分组拍平成可执行项（键盘导航与「首个可用」定位共用同一顺序） */
function flatten(groups: readonly PaletteGroupModel[]): PaletteCommand[] {
  return groups.flatMap((group) => group.items);
}

/** IME 组合中不处理（避免中文输入法确认候选时误执行） */
function isComposing(event: React.KeyboardEvent): boolean {
  const native = event.nativeEvent;
  return native.isComposing || native.keyCode === 229;
}

/** 编辑器兜底焦点：触发元素卸载时归还到这里 */
function focusEditor(): void {
  document.querySelector<HTMLElement>('.ProseMirror')?.focus();
}

/** 归还后焦点是否仍在弹层内或落到 body（关闭同帧 DOM 重建的典型表现） */
function isFocusLost(): boolean {
  const active = document.activeElement as HTMLElement | null;
  return !active || active === document.body || active.closest('.command-palette-overlay') !== null;
}

export function CommandPalette({
  open,
  items,
  recent = [],
  onClose,
  onExecute,
  onQueryBucket,
  placeholder = '搜索命令、章节或操作…',
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 打开前的焦点元素：关闭时优先归还（§3.4 / §5.2） */
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // 打开时重置查询、记录归还目标并聚焦输入框
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    returnFocusRef.current = typeof document === 'undefined'
      ? null
      : (document.activeElement as HTMLElement | null);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const result = useMemo(
    () => selectPaletteItems(items, { query, recent }),
    [items, query, recent]
  );
  const flat = useMemo(() => flatten(result.groups), [result.groups]);

  // 结果重建后把高亮钳制在有效范围
  useEffect(() => {
    if (flat.length === 0) { setActiveIndex(0); return; }
    setActiveIndex((prev) => Math.min(prev, flat.length - 1));
  }, [flat.length]);

  const activeItem = flat[activeIndex];

  // 高亮项滚动入视（长列表键盘导航不跑出视口）
  useEffect(() => {
    if (!open || !activeItem) return;
    const node = document.getElementById(`command-palette-option-${activeIndex}`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex, activeItem]);

  const restoreFocus = useCallback((): void => {
    if (typeof document === 'undefined') return;
    const target = returnFocusRef.current;
    if (target && target.isConnected) { target.focus(); return; }
    // 触发元素已卸载：回编辑器（无编辑器时焦点交回 body，不抛错）
    focusEditor();
  }, []);

  /** 关闭完成后再归还焦点：等弹层卸载/同帧 DOM 重建结束，失焦时逐帧重试编辑器（编辑器可能短暂 readOnly 不可聚焦） */
  const restoreFocusAfterClose = useCallback((target: HTMLElement | null): void => {
    if (typeof document === 'undefined') return;
    let attempts = 0;
    const tryFocus = (): void => {
      attempts += 1;
      if (target && target.isConnected) target.focus();
      if (isFocusLost()) focusEditor();
      if (!isFocusLost() || attempts >= 90) return;
      requestAnimationFrame(tryFocus);
    };
    requestAnimationFrame(tryFocus);
  }, []);

  const close = useCallback((reason: PaletteCloseReason): void => {
    // 先关闭、后归还：弹层仍挂载时聚焦会被随后的卸载/重建冲掉，activeElement 落回 body
    const target = returnFocusRef.current;
    onClose(reason);
    restoreFocusAfterClose(target);
  }, [onClose, restoreFocusAfterClose]);

  const handleQueryChange = useCallback((value: string): void => {
    setQuery(value);
    setActiveIndex(0);
    onQueryBucket?.(bucketOf(normalizeQuery(value).length));
  }, [onQueryBucket]);

  const execute = useCallback((item: PaletteCommand): void => {
    if (!item.availability.available) return;
    // §5.2：先归还焦点再执行（命令自带浮层时由浮层接管焦点）
    restoreFocus();
    onClose('execute');
    onExecute(item);
  }, [onClose, onExecute, restoreFocus]);

  const move = useCallback((next: number): void => {
    if (flat.length === 0) return;
    setActiveIndex(Math.max(0, Math.min(next, flat.length - 1)));
  }, [flat.length]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>): void => {
    // IME 组合中（isComposing / keyCode 229）不消费任何键，避免候选确认误触发
    if (isComposing(event)) return;

    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close('esc');
        return;
      case 'ArrowDown':
        event.preventDefault();
        move(activeIndex + 1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        move(activeIndex - 1);
        return;
      case 'Home':
        event.preventDefault();
        move(0);
        return;
      case 'End':
        event.preventDefault();
        move(flat.length - 1);
        return;
      case 'Tab':
        // 焦点陷阱：面板内没有第二个可聚焦元素，Tab 一律留在搜索框（不逃逸到背景页）
        event.preventDefault();
        inputRef.current?.focus();
        return;
      case 'Enter': {
        event.preventDefault();
        const item = flat[activeIndex];
        if (item) execute(item);
        return;
      }
      default:
    }
  }, [activeIndex, close, execute, flat, move]);

  if (!open) return null;

  return (
    <div
      className="command-palette-overlay"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close('outside'); }}
      onKeyDown={handleKeyDown}
    >
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
      >
        <div className="command-palette-search">
          <input
            ref={inputRef}
            className="command-palette-input"
            type="text"
            role="combobox"
            value={query}
            placeholder={placeholder}
            aria-label="搜索命令"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={activeItem ? `command-palette-option-${activeIndex}` : undefined}
            onChange={(event) => handleQueryChange(event.target.value)}
          />
          <kbd className="command-palette-key">{PALETTE_PRIMARY_SHORTCUT}</kbd>
        </div>

        <div className="command-palette-body" id="command-palette-list" role="listbox" aria-label="命令与章节">
          {result.groups.length === 0
            ? <p className="command-palette-empty" role="status">没有匹配的命令</p>
            : result.groups.map((group) => (
              <section key={group.id} className="command-palette-group" role="group" aria-label={group.label}>
                <h2 className="command-palette-group-title" aria-hidden="true">{group.label}</h2>
                <ul className="command-palette-items">
                  {group.items.map((item) => {
                    const index = flat.indexOf(item);
                    const active = index === activeIndex;
                    return (
                      <li
                        key={item.itemId}
                        id={`command-palette-option-${index}`}
                        role="option"
                        aria-selected={active}
                        aria-disabled={item.availability.available ? undefined : true}
                        className={[
                          'command-palette-item',
                          active ? 'is-active' : '',
                          item.availability.available ? '' : 'is-disabled',
                        ].filter(Boolean).join(' ')}
                        onMouseEnter={() => setActiveIndex(index)}
                        onMouseDown={(event) => { event.preventDefault(); execute(item); }}
                      >
                        <span className="command-palette-item-label">{item.label}</span>
                        {item.availability.reason !== undefined && (
                          <span className="command-palette-item-reason">{item.availability.reason}</span>
                        )}
                        {item.shortcut !== undefined && (
                          <kbd className="command-palette-item-shortcut">{item.shortcut}</kbd>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
        </div>

        {/* aria-live：读屏播报当前高亮项与结果数（不播报查询原文） */}
        <p className="sr-only" aria-live="polite">
          {activeItem
            ? `${activeItem.label}${activeItem.availability.available ? '' : '（不可用）'}，共 ${result.total} 项`
            : '没有匹配的命令'}
        </p>

        <footer className="command-palette-footer">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭 · {PALETTE_SECONDARY_SHORTCUT} 可再次唤起</span>
          {result.truncated && <span className="command-palette-hint">结果较多，继续输入以缩小范围</span>}
        </footer>
      </div>
    </div>
  );
}

export default CommandPalette;
