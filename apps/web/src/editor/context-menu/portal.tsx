import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EntitySearchModel, MenuCloseReason, MenuGroupModel, MenuItemModel, SelectionSnapshot } from '../types';
import { placeMenu, placeSubmenu, type AnchorRect, type Size } from '../lib/place-menu';
import { EntitySearchSurface } from './entity-search';
import { MenuSurface } from './menu-surface';

// ───────────────────────────── 菜单 Portal（T07） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.2 定位与翻转 / §3.4 关闭与焦点归还 / §3.13 菜单内搜索。
// 职责：
//  - React portal 挂 document.body，避免 overflow 裁剪（§2.1）
//  - 定位翻转 + 视口 clamp（§3.2，复用 T04 placeMenu/placeSubmenu）
//  - 关闭矩阵（§3.4）：菜单外点击 / blur / Esc / Tab / resize / scroll（带关闭原因）
//  - 焦点归还（§3.4）：仅 Esc 与执行动作归还；点击外 / blur / scroll / resize / Tab 不归还
//  - 子菜单：鼠标悬停 300ms 延迟展开（C-07/C-08）；键盘立即展开并聚焦首项（C-09）；
//    ← / Esc 只收起二级并回到父项（C-10/C-11）
//  - DOM 不残留：open=false 不渲染菜单（DoD D07）；动作结果经 aria-live 播报（A-05）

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
  /** 关闭（统一入口）；reason 供宿主判断是否归还焦点（§3.4） */
  onClose: (reason?: MenuCloseReason) => void;
  /** 执行一项 */
  onInvoke: (item: MenuItemModel) => void;
  /** 焦点归还目标（关闭时 focus 到快照 to；缺省由 onClose 自行处理） */
  onRestoreFocus?: () => void;
  /** 是否已有展开的子菜单（决定 ← 消费） */
  hasSubmenuOpen?: boolean;
  /** 菜单渲染后回报实测尺寸（宿主据此重算翻转/clamp；未提供时沿用 anchor.size） */
  onMeasure?: (size: Size) => void;
}

/** 子菜单悬停展开延迟（C-07：299ms 不出现，300ms 出现） */
export const SUBMENU_HOVER_DELAY_MS = 300;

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
  onMeasure,
}: EditorContextMenuPortalProps) {
  const [searchActive, setSearchActive] = useState(false);
  const [query, setQuery] = useState('');
  const [activeSubmenuId, setActiveSubmenuId] = useState<string | null>(null);
  // 子菜单是否由键盘打开（决定是否抢焦点，C-08/C-09）
  const [submenuFocus, setSubmenuFocus] = useState(false);
  // W22 实体子菜单「搜索优先」：展开本地过滤面板时持有全量候选（D-2=C）
  const [entitySearch, setEntitySearch] = useState<EntitySearchModel | null>(null);
  // 动作结果播报（A-05）：菜单关闭后仍保留，供读屏播报
  const [announcement, setAnnouncement] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef(onRestoreFocus);
  restoreRef.current = onRestoreFocus;
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }, []);

  // 打开时重置搜索态、子菜单与播报（§4.1 命令树按快照构建，打开即重置）
  useEffect(() => {
    if (open) {
      setSearchActive(false);
      setQuery('');
      setActiveSubmenuId(null);
      setSubmenuFocus(false);
      setEntitySearch(null);
      setAnnouncement('');
    }
    clearHoverTimer();
    return clearHoverTimer;
  }, [open, clearHoverTimer]);

  // 菜单定位（§3.2）：placeMenu 翻转 + clamp
  const position = useMemo(() => {
    if (!open || !anchor) return null;
    return placeMenu(anchor.rect, anchor.size, anchor.viewport);
  }, [open, anchor]);

  // 渲染后回报实测尺寸：宿主用真实宽高重算翻转/夹取（jsdom 无布局时值为 0，回退初始估算）。
  // 必须用 layout effect：在绘制前完成测量与重定位，避免首帧按估算高度渲染后溢出视口。
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!open || !element || !onMeasure) return undefined;
    const report = (): void => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      if (width > 0 && height > 0) onMeasure({ width, height });
    };
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, onMeasure, groups]);

  // 子菜单定位（§3.2 第 6 条）：默认右展，空间不足左展
  const submenuPosition = useMemo(() => {
    if (!open || !anchor || !activeSubmenuId) return null;
    return placeSubmenu(anchor.rect, anchor.size, anchor.viewport);
  }, [open, anchor, activeSubmenuId]);

  // 关闭矩阵（§3.4）：resize / scroll 不重定位直接关闭
  useEffect(() => {
    if (!open) return;
    const onResize = () => onClose('resize');
    const onScroll = () => onClose('scroll');
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, onClose]);

  // 菜单外点击关闭（§3.4）：点到哪算哪，不归还焦点
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const el = menuRef.current;
      if (el && !el.contains(event.target as Node)) onClose('outside');
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, onClose]);

  // 窗口失焦 blur 关闭（§3.4）
  useEffect(() => {
    if (!open) return;
    const onBlur = () => onClose('blur');
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [open, onClose]);

  // 关闭并归还焦点：仅 Esc 与执行动作归还（§3.4 关闭矩阵）
  const handleClose = useCallback(
    (reason: MenuCloseReason = 'esc') => {
      if (reason === 'esc') restoreRef.current?.();
      onClose(reason);
    },
    [onClose]
  );

  // 键盘展开子菜单（→ / Enter）：立即出现并聚焦首项（C-09）
  const openSubmenuNow = useCallback(
    (item: MenuItemModel) => {
      if (!item.children?.length) return;
      clearHoverTimer();
      setSubmenuFocus(true);
      setActiveSubmenuId(item.id);
    },
    [clearHoverTimer]
  );

  // 鼠标悬停展开子菜单：300ms 延迟，且不抢焦点（C-07/C-08）
  const scheduleSubmenu = useCallback(
    (item: MenuItemModel) => {
      if (!item.children?.length) return;
      clearHoverTimer();
      hoverTimer.current = setTimeout(() => {
        hoverTimer.current = null;
        setSubmenuFocus(false);
        setActiveSubmenuId(item.id);
      }, SUBMENU_HOVER_DELAY_MS);
    },
    [clearHoverTimer]
  );

  // 收起二级菜单并把焦点还给父项（C-10/C-11）
  const closeSubmenu = useCallback(() => {
    const parentId = activeSubmenuId;
    setActiveSubmenuId(null);
    if (!parentId) return;
    const parentEl = menuRef.current?.querySelector<HTMLElement>(`[data-menu-item="${parentId}"]`);
    parentEl?.focus();
  }, [activeSubmenuId]);

  const handleInvoke = useCallback(
    (item: MenuItemModel) => {
      // W22「搜索优先」（D-2=C）：搜索项不执行命令，在菜单内展开本地过滤面板
      if (item.search) {
        // 已进入输入态：返回候选列表时由 MenuSurface 恢复焦点（键盘可继续操作）
        setSubmenuFocus(true);
        setEntitySearch(item.search);
        return;
      }
      restoreRef.current?.();
      // A-05：动作结果经 aria-live 播报（失败提示由命令层 Toast 承担）
      setAnnouncement(`已执行：${item.label}`);
      onInvoke(item);
      onClose();
    },
    [onInvoke, onClose]
  );

  const submenu = useMemo(() => {
    if (!activeSubmenuId) return null;
    const parentGroup = groups.find((g) => g.items.some((i) => i.id === activeSubmenuId));
    const parent = parentGroup?.items.find((i) => i.id === activeSubmenuId);
    if (!parentGroup || !parent?.children?.length) return null;
    return { label: parent.label, items: parent.children };
  }, [activeSubmenuId, groups]);

  // W22「搜索优先」：切换 / 收起子菜单时退出搜索面板（面板只在当前子菜单内有效）
  useEffect(() => {
    setEntitySearch(null);
  }, [activeSubmenuId]);

  if (!open || !snapshot || !anchor) {
    // DoD D07：菜单不残留；播报节点独立保留（A-05），供读屏收到已关闭动作结果
    return (
      <p role="status" aria-live="polite" className="sr-only" data-menu-announcement>
        {announcement}
      </p>
    );
  }

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only" data-menu-announcement>
        {announcement}
      </p>
      {createPortal(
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
            onOpenSubmenu={openSubmenuNow}
            onHoverSubmenu={scheduleSubmenu}
            onCloseSubmenu={closeSubmenu}
            hasSubmenuOpen={activeSubmenuId !== null}
            expandedItemId={activeSubmenuId}
          />
          {submenu && (
            <div
              className="editor-submenu-portal"
              style={submenuPosition ? { top: submenuPosition.top, left: submenuPosition.left } : undefined}
              data-placement={submenuPosition?.placement}
            >
              {entitySearch ? (
                // W22「搜索优先」：子菜单在就地切换为本地过滤面板（不产生三级菜单）
                <EntitySearchSurface
                  model={entitySearch}
                  onInvoke={handleInvoke}
                  onBack={() => setEntitySearch(null)}
                  onClose={handleClose}
                />
              ) : (
                <MenuSurface
                  groups={[{ id: 'edit', label: submenu.label, items: submenu.items }]}
                  searchActive={false}
                  query=""
                  onQueryChange={() => {}}
                  onClose={handleClose}
                  onEscape={closeSubmenu}
                  onBack={closeSubmenu}
                  onInvoke={handleInvoke}
                  initialFocus={submenuFocus}
                />
              )}
            </div>
          )}
        </div>,
        document.body
      )}
    </>
  );
}

// 导出可打印判定供测试复用
export const __isPrintableKey = isPrintableKey;
