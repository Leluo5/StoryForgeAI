// ─────────────────────── 工作台布局引擎（跨面协议 §二 §三 + 布局避让 §一 §三）───────────────────────
// 真源：docs/01-产品与设计/编辑器-卷ED0-总览与路线.md `#part-ed0-cross`（硬约束 H1 / 空间仲裁 ①→④）
//       docs/01-产品与设计/知识库-卷E-展示与工作台入口.md `#part-e4-layout`（480px 硬下限 / 断点 / layoutMode）
//       docs/01-产品与设计/知识库-卷F-工作台智能推荐.md `#part-f5-acceptance`（TC-LAY-001~003）
//
// 职责：纯计算「左面板 / 中央编辑器 / 右面板」三面的空间仲裁结果，不读写 DOM、不发请求。
// 口径：
// 1. H1 硬约束：编辑器实宽 = 可用宽度 W − 左面板 − 右面板 ≥ 480，任何组合不得突破；
// 2. 空间不足按固定顺序退让、不跳步：① 右面板收条带 → ② 左面板收仅图标 → ③ 右面板 overlay → ④ 左面板 overlay；
//    每一步执行后重算，满足 H1 即停；
// 3. 断点（按视口宽）：≥1440 双开（wide）/ 1280–1439 互斥并排（mid）/ <1280 右面板优先 overlay（narrow）。
//    窄屏阈值取验收用例 TC-LAY-002 的 <1280（与 M-Ed-1 §3.12、布局避让 §八「1280 双开冲突」一致），
//    跨面协议 §三 表中更宽的 <1024 由该更具体的验收口径收紧，取舍见 PR 说明；
// 4. `layoutMode`（dock / overlay / auto，默认 auto）为作者偏好，按文档实现可选配置：
//    读写在 localStorage 的 `wb.right.layoutMode`（跨面协议 §五 wb.* 记忆键命名空间）；
// 5. 钉住（跨面协议 §八 开放问题 1）：用户显式展开右面板时钉住右侧，让左侧承担退让，
//    避免「点开右栏又被 ① 立刻收成条带」的死循环。

/** H1：编辑器实宽硬下限（px） */
export const EDITOR_MIN_WIDTH = 480;
/** ① 右面板收为条带的宽度（布局避让 §一：40–48px） */
export const RIGHT_STRIP_WIDTH = 48;
/** ② 左面板收为仅图标的宽度（跨面协议 §三：40–48px 条带；沿用既有 44px 窄轨） */
export const LEFT_STRIP_WIDTH = 44;
/** 宽屏断点：允许左右同时展开（跨面协议 §三） */
export const WIDE_BAND_MIN_WIDTH = 1440;
/** 常规桌面断点下限；低于此值右面板优先 overlay（TC-LAY-002：<1280 浮层） */
export const MID_BAND_MIN_WIDTH = 1280;
/** layoutMode 记忆键（跨面协议 §五：wb.* 命名空间，按面板 id 记忆） */
export const LAYOUT_MODE_STORAGE_KEY = 'wb.right.layoutMode';

export type LayoutBand = 'wide' | 'mid' | 'narrow';
/** 右面板布局模式：auto（按空间自动）/ dock（强制并排）/ overlay（强制浮层） */
export type LayoutMode = 'auto' | 'dock' | 'overlay';
/** 单侧面板的最终布局形态 */
export type SideLayout = 'docked' | 'strip' | 'overlay' | 'closed';
/** 退让步骤（顺序即执行顺序，用于断言「不跳步」） */
export type RetreatStep = 'right_strip' | 'left_strip' | 'right_overlay' | 'left_overlay';
/** 调用方声明的单侧意图 */
export type LeftIntent = 'expanded' | 'collapsed' | 'hidden';
export type RightIntent = 'expanded' | 'strip' | 'collapsed';

export interface LayoutRequest {
  /** 视口宽度（window.innerWidth） */
  viewportWidth: number;
  /** 固定壳已占用宽度（左侧共享导航工具栏 64px；测试可直接注入） */
  shellWidth?: number;
  left: LeftIntent;
  right: RightIntent;
  /** 左面板展开宽度（章节 240/264、知识库/大纲 380） */
  leftWidth: number;
  /** 右面板展开宽度（推荐 320、角色 360） */
  rightWidth: number;
  /** 作者偏好；缺省 auto */
  layoutMode?: LayoutMode;
  /** 焦点模式：左右同时收条带（跨面协议 §六） */
  focusMode?: boolean;
  /** 钉住一侧不参与退让（右面板被用户显式展开时钉住右侧） */
  pinned?: 'left' | 'right' | null;
}

export interface LayoutPlan {
  band: LayoutBand;
  left: SideLayout;
  right: SideLayout;
  /** 可用宽度 W = 视口 − 固定壳 */
  availableWidth: number;
  leftFootprint: number;
  rightFootprint: number;
  /** 计算后的编辑器实宽 */
  editorWidth: number;
  /** 是否满足 H1（视口本身不足 480 时为 false，此时两侧已全部让出） */
  meetsMinimum: boolean;
  /** 空间不足时实际执行的 ①→④ 退让步骤（按顺序，便于断言不跳步） */
  steps: RetreatStep[];
  /** 断点/偏好直接决定的降级（如窄屏右栏浮层），不属于 ①→④ 空间仲裁 */
  policySteps: RetreatStep[];
  /** 生效的布局模式（未配置时为 auto） */
  layoutMode: LayoutMode;
}

export interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 视口宽 → 断点（调用方据此决定窄屏浮层等默认策略） */
export function layoutBandOf(viewportWidth: number): LayoutBand {
  const width = Math.max(0, Math.round(viewportWidth));
  if (width >= WIDE_BAND_MIN_WIDTH) return 'wide';
  if (width >= MID_BAND_MIN_WIDTH) return 'mid';
  return 'narrow';
}

/** 单侧占宽：并排取展开宽度，条带取 44/48，overlay 与关闭不占文档流 */
function footprintOf(side: SideLayout, expandedWidth: number, kind: 'left' | 'right'): number {
  if (side === 'docked') return Math.max(0, expandedWidth);
  if (side === 'strip') return kind === 'left' ? LEFT_STRIP_WIDTH : RIGHT_STRIP_WIDTH;
  return 0;
}

/**
 * 计算三面布局。
 * 调用方负责把「用户意图」与「临时让路」折算成 left/right 意图
 * （例如知识库抽屉打开时右栏临时让为条带，抽屉关闭后意图自动复原）。
 */
export function planWorkbenchLayout(request: LayoutRequest): LayoutPlan {
  const layoutMode = request.layoutMode ?? 'auto';
  const band = layoutBandOf(request.viewportWidth);
  const availableWidth = Math.max(0, Math.round(request.viewportWidth) - Math.max(0, request.shellWidth ?? 0));
  const pinned = request.pinned ?? null;

  // 两侧初始形态：按意图展开（或收起/隐藏）
  let left: SideLayout = request.left === 'hidden'
    ? 'closed'
    : request.left === 'collapsed' ? 'strip' : 'docked';
  let right: SideLayout = request.right === 'expanded'
    ? 'docked'
    : request.right === 'strip' ? 'strip' : 'closed';
  const steps: RetreatStep[] = [];
  const policySteps: RetreatStep[] = [];

  const leftFootprintOf = (side: SideLayout): number => footprintOf(side, request.leftWidth, 'left');
  const rightFootprintOf = (side: SideLayout): number => footprintOf(side, request.rightWidth, 'right');
  const editorWidthOf = (): number =>
    Math.max(0, availableWidth - leftFootprintOf(left) - rightFootprintOf(right));
  const fits = (): boolean => editorWidthOf() >= EDITOR_MIN_WIDTH;

  if (request.focusMode) {
    // 跨面协议 §六：焦点模式左右同时收为条带；Rails 在焦点模式下不渲染，故不占宽，退出后按意图复原。
    if (left === 'docked') { left = 'strip'; steps.push('left_strip'); }
    if (right === 'docked') { right = 'strip'; steps.push('right_strip'); }
    return {
      band,
      left,
      right,
      availableWidth,
      leftFootprint: 0,
      rightFootprint: 0,
      editorWidth: availableWidth,
      meetsMinimum: availableWidth >= EDITOR_MIN_WIDTH,
      steps,
      policySteps,
      layoutMode
    };
  }

  if (layoutMode === 'overlay' || (layoutMode === 'auto' && band === 'narrow')) {
    // 窄屏 / 强制浮层：右面板不长期占文档流（布局避让 §3.3、TC-LAY-002）
    if (right === 'docked') { right = 'overlay'; policySteps.push('right_overlay'); }
  }

  if (!fits()) {
    // ① 右面板收为条带（右面板被钉住时跳过，由左侧承担退让）
    if (right === 'docked' && pinned !== 'right') { right = 'strip'; steps.push('right_strip'); }
    // ② 左面板收为仅图标
    if (!fits() && left === 'docked') { left = 'strip'; steps.push('left_strip'); }
    // ③ 右面板转 overlay（已浮层/已关闭则无需再动）
    if (!fits() && (right === 'strip' || right === 'docked')) { right = 'overlay'; steps.push('right_overlay'); }
    // ④ 左面板转 overlay
    if (!fits() && (left === 'strip' || left === 'docked')) { left = 'overlay'; steps.push('left_overlay'); }
  }

  const leftFootprint = leftFootprintOf(left);
  const rightFootprint = rightFootprintOf(right);
  const editorWidth = editorWidthOf();
  return {
    band,
    left,
    right,
    availableWidth,
    leftFootprint,
    rightFootprint,
    editorWidth,
    meetsMinimum: editorWidth >= EDITOR_MIN_WIDTH,
    steps,
    policySteps,
    layoutMode
  };
}

/** 读取 layoutMode：非法值/不可用时回落到 auto（默认值，布局避让 §3.2） */
export function readLayoutMode(storage?: LayoutStorage): LayoutMode {
  const store = storage ?? defaultStorage();
  if (!store) return 'auto';
  try {
    const raw = store.getItem(LAYOUT_MODE_STORAGE_KEY);
    return raw === 'dock' || raw === 'overlay' ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

/** 写入 layoutMode：只接受三值之一，静默忽略损坏/不可写 */
export function writeLayoutMode(mode: LayoutMode, storage?: LayoutStorage): void {
  if (mode !== 'auto' && mode !== 'dock' && mode !== 'overlay') return;
  const store = storage ?? defaultStorage();
  if (!store) return;
  try {
    store.setItem(LAYOUT_MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage 不可用（隐私模式/配额）时保持进程内偏好，不阻断布局
  }
}

function defaultStorage(): LayoutStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
