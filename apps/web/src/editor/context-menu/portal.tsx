import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MenuGroupModel, MenuItemModel, SelectionSnapshot } from '../types';
import { placeMenu, placeSubmenu, type AnchorRect } from '../lib/place-menu';
import { MenuSurface } from './menu-surface';

// ───────────────────────────── 菜单 Portal（T07） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.2 定位与翻转 / §3.4 关闭与焦点归还 / §3.13 菜单内搜索。
// 职责：
//  - React portal 挂 document.body，避免 overflow 裁剪（§2.1）
//  - 定位翻转 + 视口 clamp（§3.2，复用 T04 placeMenu/placeSubmenu）
//  - 关闭矩阵（§3.4）：菜单外点击 / blur / Esc / Tab / resize / scroll
//  - 焦点归还（§3.4）：关闭时恢复到快照 to
//  - DOM 不残留：open=false 不渲染（DoD D07）

export interface PortalAnchor {
  /** 选区末端坐标（无选区取光标） */
  rect: AnchorRect;
  /** 菜单尺寸（打开后测量） */
  size: { width: number; height: number };
  /** 视口尺寸 */
  viewport: { width: number; height: number };
}

export interface EditorContextMenuPortalProps {
  /** 菜单是否打开 */
  open: boolean;
  /** 锚点与测量（打开时有效） */
  anchor: PortalAnchor | null;
  /** 打开瞬间的选区快照（§1.3 C8） */
  snapshot: SelectionSnapshot | null;
  /** 构建后的命令树（五组） */
  groups: readonly MenuGroupModel[];
  /** 关闭（统一入口） */
  onClose: () => void;
  /** 执行一项 */
  onInvoke: (item: MenuItemModel) => void;
  /** 焦点归还目标（关闭时 focus 到快照 to；缺省由 onClose 自行处理） */
  onRestoreFocus?: () => void;
  /** 是否已有展开的子菜单（决定 ← 消费） */
  hasSubmenuOpen?: boolean;
}

/** 可打印字符判定（D27 进入搜索态） */
function isPrintableKey(key: string): boolean {
  return key.length === 1 && !/[\u0000-\u001f]/.test(key);
}

export function EditorContextMenuPortal({
  open,
  anchor,
  snapshot,
  groups,
  onClose,
  onInvoke,
  onRestoreFocus,
  hasSubmenuOpen = false,
}: EditorContextMenuPortalProps) {
  const [searchActive, setSearchActive] = useState(false);
  const [query, setQuery] = useState('');
  const [activeSubmenuId, setActiveSubmenuId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef(onRestoreFocus);
  restoreRef.current = onRestoreFocus;

  // 打开时重置搜索态与子菜单（§4.1 命令树按快照构建，打开即重置）
  useEffect(() => {
    if (open) {
      setSearchActive(false);
      setQuery('');
      setActiveSubmenuId(null);
    }
  }, [open]);

  // 菜单定位（§3.2）：placeMenu 翻转 + clamp
  const position = useMemo(() => {
    if (!open || !anchor) return null;
    return placeMenu(anchor.rect, anchor.size, anchor.viewport);
  }, [open, anchor]);

  // 子菜单定位（§3.2 第 6 条）：默认右展，空间不足左展
  const submenuPosition = useMemo(() => {
    if (!open || !anchor || !activeSubmenuId) return null;
    // 以父菜单项矩形为锚（此处用整体锚点 rect 近似；T07 只保证翻转规则正确）
    return placeSubmenu(anchor.rect, anchor.size, anchor.viewport);
  }, [open, anchor, activeSubmenuId]);

  // 关闭矩阵（§3.4）：resize / scroll 不重定位直接关闭
  useEffect(() => {
    if (!open) return;
    const close = () => onClose();
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open, onClose]);

  // 菜单外点击关闭（§3.4）：点到哪算哪，不归还焦点
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const el = menuRef.current;
      if (el && !el.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, onClose]);

  // 窗口失焦 blur 关闭（§3.4）
  useEffect(() => {
    if (!open) return;
    const onBlur = () => onClose();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [open, onClose]);

  const handleClose = useCallback(() => {
    restoreRef.current?.();
    onClose();
  }, [onClose]);

  const handleInvoke = useCallback(
    (item: MenuItemModel) => {
      restoreRef.current?.();
      onInvoke(item);
      onClose();
    },
    [onInvoke, onClose]
  );

  if (!open || !snapshot || !anchor) return null; // DoD D07 DOM 不残留

  const openSubmenu = (item: MenuItemModel) => {
    if (item.children?.length) setActiveSubmenuId(item.id);
  };

  return createPortal(
    <div
      ref={menuRef}
      className="editor-context-menu-portal"
      role="presentation"
      style={position ? { top: position.top, left: position.left } : undefined}
      data-placement={position?.placement}
    >
      <MenuSurface
        groups={groups}
        searchActive={searchActive}
        query={query}
        onQueryChange={(q) => {
          setQuery(q);
          if (!searchActive) setSearchActive(true);
        }}
        onClose={handleClose}
        onInvoke={handleInvoke}
        onOpenSubmenu={openSubmenu}
        onCloseSubmenu={() => setActiveSubmenuId(null)}
        hasSubmenuOpen={activeSubmenuId !== null}
      />
      {activeSubmenuId && (() => {
        const parentGroup = groups.find((g) => g.items.some((i) => i.id === activeSubmenuId));
        const parent = parentGroup?.items.find((i) => i.id === activeSubmenuId);
        if (!parentGroup || !parent?.children?.length) return null;
        return (
          <div
            className="editor-submenu-portal"
            style={submenuPosition ? { top: submenuPosition.top, left: submenuPosition.left } : undefined}
            data-placement={submenuPosition?.placement}
          >
            <MenuSurface
              groups={[{ id: parentGroup.id, label: parent.label, items: parent.children }]}
              searchActive={false}
              query=""
              onQueryChange={() => {}}
              onClose={handleClose}
              onInvoke={handleInvoke}
              hasSubmenuOpen={false}
            />
          </div>
        );
      })()}
    </div>,
    document.body
  );
}

// 导出可打印判定供测试复用
export const __isPrintableKey = isPrintableKey;
