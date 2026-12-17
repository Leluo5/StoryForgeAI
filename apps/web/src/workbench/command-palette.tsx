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

// ───────────────────────────── 命令面板壳（M3c-12 T02） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §四 §5.2 + 设计 §三–§七。
// 本切片：640px 浮层、搜索输入、分组列表、空查询（最近 5 + 建议 6）、鼠标与 Enter/Esc。
// 键盘导航 / Tab 焦点陷阱 / IME / aria-live 焦点归还由 T05 补全。
// 面板只消费传入的条目（应用命令 + 编辑器桥接 + 章节动态项由上层合成），不自行拉数据。

/** 关闭原因（埋点 palette_close 口径） */
export type PaletteCloseReason = 'esc' | 'execute' | 'outside';

export interface CommandPaletteProps {
  open: boolean;
  /** 已合成的条目（上层负责冻结上下文） */
  items: readonly PaletteCommand[];
  /** 最近使用（只含 id 与时间） */
  recent?: readonly RecentEntry[];
  onClose(reason: PaletteCloseReason): void;
  /** 执行条目：上层负责上下文校验、关闭后执行与写最近使用 */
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

  // 打开时重置查询并聚焦输入框（关闭不归还焦点由 T05 的调用方负责）
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const result = useMemo(
    () => selectPaletteItems(items, { query, recent }),
    [items, query, recent]
  );
  const flat = useMemo(() => flatten(result.groups), [result.groups]);

  // 结果重建后把高亮钳制在有效范围（首个可用项优先）
  useEffect(() => {
    if (flat.length === 0) { setActiveIndex(0); return; }
    setActiveIndex((prev) => Math.min(prev, flat.length - 1));
  }, [flat.length]);

  const handleQueryChange = useCallback((value: string): void => {
    setQuery(value);
    setActiveIndex(0);
    onQueryBucket?.(bucketOf(normalizeQuery(value).length));
  }, [onQueryBucket]);

  const execute = useCallback((item: PaletteCommand): void => {
    if (!item.availability.available) return;
    onClose('execute');
    onExecute(item);
  }, [onClose, onExecute]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose('esc');
      return;
    }
    if (event.key === 'Enter') {
      const item = flat[activeIndex];
      if (!item) return;
      event.preventDefault();
      execute(item);
    }
  }, [activeIndex, execute, flat, onClose]);

  if (!open) return null;

  return (
    <div
      className="command-palette-overlay"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose('outside'); }}
    >
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette-search">
          <input
            ref={inputRef}
            className="command-palette-input"
            type="text"
            value={query}
            placeholder={placeholder}
            aria-label="搜索命令"
            aria-autocomplete="list"
            aria-controls="command-palette-list"
            onChange={(event) => handleQueryChange(event.target.value)}
          />
          <kbd className="command-palette-key">{PALETTE_PRIMARY_SHORTCUT}</kbd>
        </div>

        <div className="command-palette-body" id="command-palette-list">
          {result.groups.length === 0
            ? <p className="command-palette-empty" role="status">没有匹配的命令</p>
            : result.groups.map((group) => (
              <section key={group.id} className="command-palette-group" aria-label={group.label}>
                <h2 className="command-palette-group-title">{group.label}</h2>
                <ul className="command-palette-items" role="listbox" aria-label={group.label}>
                  {group.items.map((item) => {
                    const index = flat.indexOf(item);
                    const active = index === activeIndex;
                    return (
                      <li
                        key={item.itemId}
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

        <footer className="command-palette-footer">
          <span>Enter 执行 · Esc 关闭 · {PALETTE_SECONDARY_SHORTCUT} 可再次唤起</span>
          {result.truncated && <span className="command-palette-hint">结果较多，继续输入以缩小范围</span>}
        </footer>
      </div>
    </div>
  );
}

export default CommandPalette;
