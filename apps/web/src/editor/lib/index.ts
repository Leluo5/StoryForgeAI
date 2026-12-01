// T04 纯函数统一出口（apps/web/src/editor/lib/）
export { placeMenu, placeSubmenu, PLACEMENT_ORDER, VIEWPORT_MARGIN } from './place-menu';
export type { AnchorRect, MenuPlacement, MenuPosition, Size, Viewport } from './place-menu';
export { countCharacters, todayDelta } from './count';
export { resolveEscTarget, menuCloseChain } from './esc';
export type { EscLayer, EscLayerKind, EscResolution } from './esc';
export { resolveRestoreIntent, captureRestoreIntent, isSidebarCollapsed } from './restore';
export type { RestoreIntent, SidebarState } from './restore';
// T09 轻量 Toast（订阅式，宿主接入）
export { showToast, dismissToast, subscribeToast } from './toast';
export type { ToastMessage } from './toast';
// T31 撤销条（订阅式纯逻辑；React 组件见 undo/undo-bar.tsx）
export {
  showUndoBar,
  dismissUndoBar,
  pauseUndoBar,
  resumeUndoBar,
  subscribeUndoBar,
  canRevert,
  buildRevertSteps,
  resetUndoBarForTest,
  UNDO_BAR_DURATION_MS,
} from '../undo/undo-bar';
export type { UndoToken, UndoBarState, UndoBarStateSnapshot } from '../undo/undo-bar';
