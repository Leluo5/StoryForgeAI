// W20 T01 · 右栏面板身份（右侧面板强化设计 §二，口径 2026-12-17 已确认）
// 五个固定身份：推荐 / 角色 / 生成 / 待处理 / 知识；剧情类视图（伏笔、时间线、一致性等）作为
// 辅助视图保留深链与渲染，但不再出现在固定条带里。
// 旧 panel 参数只做一次重定向，不自建第二套渲染分支：
//   chapter → 章节树（右栏回落到默认面板）
//   agent   → 生成（Agent 管理回中央「创作工具」页签）
//   plot    → 中央剧情页签（右栏回落到默认面板）
//   revision / version / comment / todo → 待处理（带分组）
// 本文件为纯函数与常量，不依赖 React。

export type WorkbenchPanel = 'recommend' | 'role' | 'ai' | 'pending' | 'knowledge';
export type AuxPanel =
  | 'foreshadow' | 'timeline' | 'consistency' | 'hooks' | 'facts'
  | 'causal' | 'health' | 'template' | 'feedback' | 'plot-version' | 'annotation'
  // F6：剧情推衍聊天室（默认关闭，入口在剧情工作区）
  | 'chatroom';
export type PanelKey = WorkbenchPanel | AuxPanel;
export type CenterTab = 'manuscript' | 'plot' | 'roles' | 'tools';
export type PendingGroup = 'revisions' | 'todos' | 'comments' | 'versions' | 'audit';

export const WORKBENCH_PANELS: readonly WorkbenchPanel[] = ['recommend', 'role', 'ai', 'pending', 'knowledge'];
export const DEFAULT_PANEL: WorkbenchPanel = 'recommend';

export const AUX_PANELS: readonly AuxPanel[] = [
  'foreshadow', 'timeline', 'consistency', 'hooks', 'facts',
  'causal', 'health', 'template', 'feedback', 'plot-version', 'annotation', 'chatroom'
];

// 批次 2 T2.4：审计作为只读分组挂在「待处理」里（复用作品内审计端点，不新增计数）
export const PENDING_GROUPS: readonly PendingGroup[] = ['revisions', 'todos', 'comments', 'versions', 'audit'];

export const PANEL_LABELS: Record<PanelKey, string> = {
  recommend: '推荐',
  role: '角色',
  ai: '生成',
  pending: '待处理',
  knowledge: '知识',
  foreshadow: '伏笔',
  timeline: '时间线',
  consistency: '一致性',
  hooks: '钩子',
  facts: '信息差',
  causal: '因果',
  health: '体检',
  template: '模板',
  feedback: '反馈',
  'plot-version': '剧情版本',
  annotation: '批注',
  chatroom: '聊天室'
};

export const PENDING_GROUP_LABELS: Record<PendingGroup, string> = {
  revisions: '修订',
  todos: '待办',
  comments: '评论',
  versions: '版本',
  audit: '审计'
};

/** 旧 panel → 待处理分组（迁移期保留一个版本，之后删除映射） */
const LEGACY_PENDING_PANELS: Record<string, PendingGroup> = {
  revision: 'revisions',
  version: 'versions',
  comment: 'comments',
  todo: 'todos'
};

export interface PanelRequest {
  panel: PanelKey;
  centerTab: CenterTab;
  pendingGroup?: PendingGroup;
  /** 入参是否为已废弃的旧 panel 值（用于一次性重定向） */
  legacy: boolean;
}

export function isWorkbenchPanel(value: unknown): value is WorkbenchPanel {
  return typeof value === 'string' && (WORKBENCH_PANELS as readonly string[]).includes(value);
}

export function isAuxPanel(value: unknown): value is AuxPanel {
  return typeof value === 'string' && (AUX_PANELS as readonly string[]).includes(value);
}

export function isPanelKey(value: unknown): value is PanelKey {
  return isWorkbenchPanel(value) || isAuxPanel(value);
}

export function isPendingGroup(value: unknown): value is PendingGroup {
  return typeof value === 'string' && (PENDING_GROUPS as readonly string[]).includes(value);
}

function normalizeCenterTab(raw: string | null | undefined): CenterTab {
  if (raw === 'plot' || raw === 'roles' || raw === 'tools') return raw;
  return 'manuscript';
}

/**
 * 把 ?panel= / ?tab= 归一化成当前生效的面板。
 * 未传 or 非法：按中央页签给默认值（roles → 角色，其余 → 默认面板）。
 */
export function normalizePanelRequest(
  rawPanel: string | null | undefined,
  rawTab?: string | null
): PanelRequest {
  const tab = normalizeCenterTab(rawTab);
  const panel = typeof rawPanel === 'string' ? rawPanel.trim() : '';

  if (panel === 'chapter') {
    // 章节信息不占右栏：正文页签 + 左侧章节树（章节树是左栏默认页签，无需额外参数）
    return { panel: DEFAULT_PANEL, centerTab: 'manuscript', legacy: true };
  }
  if (panel === 'agent') {
    return { panel: 'ai', centerTab: 'tools', legacy: true };
  }
  if (panel === 'plot') {
    return { panel: DEFAULT_PANEL, centerTab: 'plot', legacy: true };
  }
  const legacyGroup = LEGACY_PENDING_PANELS[panel];
  if (legacyGroup) {
    return { panel: 'pending', centerTab: tab, pendingGroup: legacyGroup, legacy: true };
  }
  if (isPanelKey(panel)) {
    return { panel, centerTab: tab, legacy: false };
  }
  return { panel: tab === 'roles' ? 'role' : DEFAULT_PANEL, centerTab: tab, legacy: panel.length > 0 };
}

/** 键盘循环切换：只在五个固定身份之间走，辅助视图用深链或入口进入 */
export function nextWorkbenchPanel(current: PanelKey, direction: 1 | -1): WorkbenchPanel {
  const index = isWorkbenchPanel(current) ? WORKBENCH_PANELS.indexOf(current) : -1;
  const base = index >= 0 ? index : direction > 0 ? WORKBENCH_PANELS.length - 1 : 0;
  const next = (base + direction + WORKBENCH_PANELS.length) % WORKBENCH_PANELS.length;
  return WORKBENCH_PANELS[next]!;
}

/** 布局预设 / 会话快照里可能存着旧 id，读回时统一归一到新身份 */
export function normalizeStoredPanel(raw: string | null | undefined): PanelKey {
  return normalizePanelRequest(raw ?? null, null).panel;
}
