// ─────────────────── 右栏五级优先级（布局避让 §五）+ 面板状态机的槽位排序 ───────────────────
// 真源：docs/01-产品与设计/知识库-卷E-展示与工作台入口.md `#part-e4-layout` §五 优先级表
//       高 → 低：① 生成中状态/错误提示 ② 生成前确认条（extras） ③ 用户显式打开的角色详情
//               ④ 智能推荐列表 ⑤ 空态占位
// 另外两条约束同节：
//   - 推荐与角色详情不同时堆两列完整列表（Tab 或手风琴）；本仓库右栏是五个固定身份的页签，天然互斥；
//   - GenerationExtrasBar 固定在推荐列表上方，不随列表滚动消失。
//
// 本文件只做纯计算，不依赖 React / DOM，便于单测覆盖优先级。

import type { PanelKey } from '../panel-model';

/** 右栏可见槽位（自上而下即优先级）；'panel' 表示用户显式选择的非优先级身份 */
export type RightRailSlot = 'status' | 'extras' | 'role' | 'recommend' | 'empty' | 'panel';
/** 生成态条带：① 生成中 / 错误提示 */
export type RightRailStatus = 'generating' | 'error' | null;

export interface RightRailInput {
  /** 生成中（含排队/运行）→ ① 状态条 */
  generating: boolean;
  /** 最近一次生成失败且未被忽略 → ① 错误提示 */
  failed: boolean;
  /** 已加入生成（GenerationExtras）条数 → ② 确认条 */
  extrasCount: number;
  /** 用户显式打开的角色详情 id → ③ */
  explicitCharacterId: string | null;
  /** 推荐列表是否可用（开关关闭时不可用）→ ④ / ⑤ */
  recommendAvailable: boolean;
  /** 用户当前选中的右栏身份（页签） */
  requestedPanel: PanelKey;
}

export interface RightRailPlan {
  status: RightRailStatus;
  /** 是否渲染生成前确认条（extras） */
  showExtras: boolean;
  /** 面板正文身份；'empty' 表示 ⑤ 空态占位 */
  body: PanelKey | 'empty';
  /** 自上而下的可见槽位，便于断言顺序 */
  slots: RightRailSlot[];
}

/**
 * 计算右栏槽位与正文身份。
 * - ①② 是叠加条，不改变当前面板身份（跨面协议 §六「生成开始不抢占当前面板」）；
 * - ③ 只压过 ④ 推荐与 ⑤ 空态，不抢占用户显式选择的生成/待处理/知识等身份；
 * - ④ 推荐不可用时落到 ⑤ 空态占位。
 */
export function planRightRail(input: RightRailInput): RightRailPlan {
  const status: RightRailStatus = input.generating ? 'generating' : input.failed ? 'error' : null;
  const showExtras = input.extrasCount > 0;

  let body: PanelKey | 'empty';
  const explicitRole = Boolean(input.explicitCharacterId)
    && (input.requestedPanel === 'recommend' || input.requestedPanel === 'role');
  if (explicitRole) {
    body = 'role';
  } else if (input.requestedPanel === 'recommend' && !input.recommendAvailable) {
    body = 'empty';
  } else {
    body = input.requestedPanel;
  }

  const slots: RightRailSlot[] = [];
  if (status) slots.push('status');
  if (showExtras) slots.push('extras');
  if (body === 'role') slots.push('role');
  else if (body === 'recommend') slots.push('recommend');
  else if (body === 'empty') slots.push('empty');
  else slots.push('panel');

  return { status, showExtras, body, slots };
}
