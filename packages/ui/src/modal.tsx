import { useCallback, useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  /** 底部操作区（可选） */
  footer?: ReactNode;
  /** 是否显示右上角关闭按钮，默认 true */
  closable?: boolean;
  /** 是否允许点击遮罩关闭，默认 true */
  maskClosable?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusable(container: HTMLElement): HTMLElement[] {
  // 注：不使用 offsetParent 过滤——jsdom 不实现布局，恒为 null 会把所有元素误过滤。
  // 真实浏览器中 element.focus() 本身会跳过不可见/禁用元素，行为等价。
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/**
 * 弹窗。支持 footer、closable、maskClosable。Esc 关闭，点击遮罩关闭。
 * WAI-ARIA dialog：打开时聚焦首个可聚焦元素，Tab 焦点陷阱循环，关闭归还焦点。
 */
export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  closable = true,
  maskClosable = true,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusable = getFocusable(panelRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !panelRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    },
    [onClose],
  );

  // 经 ref 读取最新回调：父组件常见写法是内联 onClose（每次渲染新引用），
  // 若下方 effect 依赖它，则输入触发 setState 重渲染时 effect 会重跑并把焦点
  // 抢回首个可聚焦元素（真实场景：弹窗输入框每敲一个字焦点跳走、丢失字符）。
  const handleKeyDownRef = useRef(handleKeyDown);
  handleKeyDownRef.current = handleKeyDown;

  // 仅随 open 切换执行：初始聚焦 + keydown 监听（handler 经 ref 取最新）。
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusable = panel ? getFocusable(panel) : [];
    const target = focusable[0] ?? panel;
    // useEffect 在 commit 后同步执行，此时 DOM 已挂载，可直接聚焦。
    // 不用 requestAnimationFrame：jsdom 不触发 rAF 回调，会导致测试聚焦断言失败。
    target?.focus();
    const onKeyDown = (e: KeyboardEvent) => handleKeyDownRef.current(e);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) return;
    const prev = previousFocusRef.current;
    if (prev && document.contains(prev)) {
      prev.focus();
    }
    previousFocusRef.current = null;
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="sf-modal-overlay"
      onClick={maskClosable ? ((e) => { if (e.target === e.currentTarget) onClose(); }) : undefined}
      role="presentation"
    >
      <div
        ref={panelRef}
        className="sf-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="sf-modal__header">
          <h3 id={titleId} className="sf-modal__title">{title}</h3>
          {closable ? (
            <button type="button" className="sf-modal__close" onClick={onClose} aria-label="关闭">
              ×
            </button>
          ) : null}
        </div>
        <div className="sf-modal__body">{children}</div>
        {footer ? <div className="sf-modal__footer">{footer}</div> : null}
      </div>
    </div>
  );
}
