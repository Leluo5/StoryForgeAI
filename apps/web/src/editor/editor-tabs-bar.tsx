// ============================================================================
// M-Ed-5 T02 · 多页签编辑页签栏 UI
// 依据：docs/04-功能交付档案/M-Ed-5-多页签编辑/01-需求澄清.md（D01/D05/D06）
//       docs/04-功能交付档案/M-Ed-5-多页签编辑/02-技术方案.md §四 UI 规格
//
// 提供：页签按钮（点击切换/激活）、关闭按钮、脏圆点、右键菜单
// （关闭/关闭其他/关闭右侧）、上限提示、关闭脏页签确认 Modal。
// 首版不做拖拽排序（D01），只提供关闭其他/右侧。
// ============================================================================

import { Button, Modal } from '@storyforge/ui';
import type { EditorTabState } from '@storyforge/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DIRTY_CONFIRM_TEXT, MAX_TABS } from './editor-tabs';
import { resolveEditorTabHotkey } from './editor-tab-hotkeys';

export interface EditorTabsBarProps {
  tabs: EditorTabState[];
  activeId: string | null;
  /** 切换页签（flush 由外层完成，失败返回 false 不切） */
  onActivate: (chapterId: string) => Promise<boolean> | boolean;
  /** 关闭单个页签（脏确认由外层触发） */
  onClose: (chapterId: string) => Promise<boolean> | boolean;
  /** 关闭其他 */
  onCloseOthers: (keepChapterId: string) => Promise<boolean> | boolean;
  /** 关闭右侧 */
  onCloseToRight: (chapterId: string) => Promise<boolean> | boolean;
  /** 页签标题解析 */
  titleOf: (tab: EditorTabState) => string;
  /** 上限是否已达（用于打开新页签提示） */
  limitReached: boolean;
  /** 切换/关闭前 flush 失败或超时（D03）：外层提示用户并停留当前页签 */
  onFlushFailed?: (reason: 'activate' | 'close') => void;
  /** Ctrl/Cmd+T：打开章节选择器（多页签设计 §七） */
  onNewTab?: (() => void) | undefined;
  /** 快捷键开关：仅多页签且位于写作页签时启用，避免在其他工作台页签误触 */
  hotkeysEnabled?: boolean | undefined;
}

interface PendingClose {
  kind: 'close' | 'others' | 'right';
  targetId: string;
}/** 页签栏：顶部横向页签条 */
export function EditorTabsBar(props: EditorTabsBarProps) {
  const { tabs, activeId, onActivate, onClose, onCloseOthers, onCloseToRight, titleOf, limitReached, onFlushFailed } = props;
  const { onNewTab, hotkeysEnabled = true } = props;
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const [confirm, setConfirm] = useState<PendingClose | null>(null);

  const dirtyTabs = useMemo(() => new Set(tabs.filter((t) => t.dirty).map((t) => t.id)), [tabs]);

  const flushFailed = useCallback(
    (reason: 'activate' | 'close') => { onFlushFailed?.(reason); },
    [onFlushFailed]
  );

  const handleClose = useCallback(
    async (tabId: string, kind: PendingClose['kind']) => {
      const target = tabs.find((t) => t.id === tabId);
      if (!target) return;
      if (dirtyTabs.has(tabId)) {
        // 脏页签：先确认（D06）
        setConfirm({ kind, targetId: tabId });
        return;
      }
      const ok = kind === 'close' ? await onClose(target.chapterId)
        : kind === 'others' ? await onCloseOthers(target.chapterId)
        : await onCloseToRight(target.chapterId);
      if (!ok) flushFailed('close');
      setMenu(null);
    },
    [tabs, dirtyTabs, onClose, onCloseOthers, onCloseToRight, flushFailed]
  );

  // 多页签快捷键（设计 §七）：Ctrl/Cmd+Tab 循环、Ctrl/Cmd+W 关闭、Ctrl/Cmd+T 新建、
  // Alt+1..8 直达；仅命中上述组合时 preventDefault，普通正文输入原样放行。
  useEffect(() => {
    if (!hotkeysEnabled) return;
    const activateTab = (tab: EditorTabState): void => {
      if (tab.id === activeId) return;
      void Promise.resolve(onActivate(tab.chapterId)).then((ok) => { if (!ok) flushFailed('activate'); });
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = resolveEditorTabHotkey(event);
      if (!action) return;
      if (action.kind === 'new') {
        if (!onNewTab) return;
        event.preventDefault();
        onNewTab();
        return;
      }
      if (action.kind === 'cycle') {
        event.preventDefault();
        if (tabs.length < 2) return;
        const current = tabs.findIndex((tab) => tab.id === activeId);
        const nextIndex = (Math.max(current, 0) + action.direction + tabs.length) % tabs.length;
        const target = tabs[nextIndex];
        if (target) activateTab(target);
        return;
      }
      if (action.kind === 'jump') {
        event.preventDefault();
        const target = tabs[action.index];
        if (target) activateTab(target);
        return;
      }
      const activeTab = tabs.find((tab) => tab.id === activeId);
      if (!activeTab) return;
      event.preventDefault();
      void handleClose(activeTab.id, 'close');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeId, flushFailed, handleClose, hotkeysEnabled, onActivate, onNewTab, tabs]);

  const confirmClose = useCallback(async () => {
    if (!confirm) return;
    const { kind, targetId } = confirm;
    const target = tabs.find((t) => t.id === targetId);
    setConfirm(null);
    if (!target) {
      setMenu(null);
      return;
    }
    const ok = kind === 'close' ? await onClose(target.chapterId)
      : kind === 'others' ? await onCloseOthers(target.chapterId)
      : await onCloseToRight(target.chapterId);
    if (!ok) flushFailed('close');
    setMenu(null);
  }, [confirm, tabs, onClose, onCloseOthers, onCloseToRight, flushFailed]);

  return (
    <div className="editor-tabs-bar" data-testid="editor-tabs-bar">
      <div className="editor-tabs-bar__list" role="tablist" aria-label="打开章节页签">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const dirty = dirtyTabs.has(tab.id);
          const activate = () => {
            if (active) return;
            void Promise.resolve(onActivate(tab.chapterId)).then((ok) => { if (!ok) flushFailed('activate'); });
          };
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                activate();
              }}
              className={['editor-tabs-bar__tab', active ? 'editor-tabs-bar__tab--active' : '']
                .filter(Boolean)
                .join(' ')}
              onClick={activate}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
              }}
            >
              <span className="editor-tabs-bar__title" title={titleOf(tab)}>
                {titleOf(tab)}
              </span>
              {dirty ? <span className="editor-tabs-bar__dot" aria-label="未保存" /> : null}
              <button
                type="button"
                className="editor-tabs-bar__close"
                aria-label={`关闭 ${titleOf(tab)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleClose(tab.id, 'close');
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      {limitReached ? (
        <span className="editor-tabs-bar__limit" role="status">
          最多同时打开 {MAX_TABS} 个页签
        </span>
      ) : null}
      {menu ? (
        <div
          className="editor-tabs-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseLeave={() => setMenu(null)}
        >
          <button type="button" onClick={() => void handleClose(menu.tabId, 'close')}>关闭</button>
          <button type="button" onClick={() => void handleClose(menu.tabId, 'others')}>关闭其他</button>
          <button type="button" onClick={() => void handleClose(menu.tabId, 'right')}>关闭右侧</button>
        </div>
      ) : null}
      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title="未保存的修改"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setConfirm(null)}>取消</Button>
            <Button variant="danger" size="sm" onClick={() => void confirmClose()}>仍要关闭</Button>
          </>
        }
      >
        <p>{DIRTY_CONFIRM_TEXT}</p>
      </Modal>
    </div>
  );
}
