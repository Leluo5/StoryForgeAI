// W19 T01/T02 · 工作台布局预设（工作台强化设计 §二）
// 真源：docs/01-产品与设计/工作台强化设计.md §2.1–§2.3。
// 只做纯函数与本地持久化：预设 = 左/中/右三面 + 面板 id + 宽度 + 开合，不保存滚动位置。
// 宽度复用现有 storyforge-workbench 面板状态区间（左 200–400 / 右 220–420），不新增第二套宽度键。

import {
  AUX_PANELS,
  DEFAULT_PANEL,
  WORKBENCH_PANELS,
  normalizeStoredPanel,
  type PanelKey
} from './panel-model';

export type LayoutLeftPanel = 'chapters' | 'knowledge' | 'outline';
export type LayoutCenterTab = 'manuscript' | 'plot' | 'roles' | 'tools';
// W20 T01：右栏收口为五个固定身份 + 剧情类辅助视图；旧 id（chapter/revision/...）读回时归一
export type LayoutRightPanel = PanelKey;
export type LayoutRightPanelLegacy = 'chapter' | 'revision' | 'version' | 'comment' | 'todo' | 'agent' | 'plot';

export interface LayoutPreset {
  id: string;
  name: string;
  builtin: boolean;
  leftTab: LayoutLeftPanel;
  centerTab: LayoutCenterTab;
  rightPanel: LayoutRightPanel;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

export const LAYOUT_STORAGE_KEY = 'workbench.layout.v1';
export const MAX_CUSTOM_PRESETS = 2;
export const LEFT_WIDTH_RANGE = { min: 200, max: 400 } as const;
export const RIGHT_WIDTH_RANGE = { min: 220, max: 420 } as const;

/** 内置四预设：写作 / 改稿 / 设定 / 推演。写作是回落目标 */
export const BUILTIN_LAYOUT_PRESETS: readonly LayoutPreset[] = [
  {
    id: 'writing', name: '写作', builtin: true,
    leftTab: 'chapters', centerTab: 'manuscript', rightPanel: 'recommend',
    leftWidth: 264, rightWidth: 280, leftCollapsed: false, rightCollapsed: false
  },
  {
    id: 'revising', name: '改稿', builtin: true,
    leftTab: 'chapters', centerTab: 'manuscript', rightPanel: 'pending',
    leftWidth: 264, rightWidth: 320, leftCollapsed: false, rightCollapsed: false
  },
  {
    id: 'setting', name: '设定', builtin: true,
    leftTab: 'knowledge', centerTab: 'manuscript', rightPanel: 'role',
    leftWidth: 380, rightWidth: 360, leftCollapsed: false, rightCollapsed: false
  },
  {
    id: 'plotting', name: '推演', builtin: true,
    leftTab: 'outline', centerTab: 'plot', rightPanel: 'recommend',
    leftWidth: 300, rightWidth: 320, leftCollapsed: false, rightCollapsed: false
  }
];

const FALLBACK_PRESET = BUILTIN_LAYOUT_PRESETS[0]!;

const LEFT_TABS: readonly LayoutLeftPanel[] = ['chapters', 'knowledge', 'outline'];
const CENTER_TABS: readonly LayoutCenterTab[] = ['manuscript', 'plot', 'roles', 'tools'];
const RIGHT_PANELS: readonly LayoutRightPanel[] = [...WORKBENCH_PANELS, ...AUX_PANELS];

/** 旧预设里的 rightPanel 可能是 chapter/revision/plot 等旧值，读回时归一到新身份 */
function normalizeRightPanel(raw: unknown): LayoutRightPanel {
  return typeof raw === 'string' ? normalizeStoredPanel(raw) : DEFAULT_PANEL;
}

export interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LayoutState {
  activeId: string;
  customs: LayoutPreset[];
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 归一化预设：非法枚举回落到写作预设对应字段，宽度按区间收敛 */
export function normalizePreset(input: Partial<LayoutPreset>): LayoutPreset {
  return {
    id: typeof input.id === 'string' && input.id.length > 0 ? input.id : FALLBACK_PRESET.id,
    name: typeof input.name === 'string' && input.name.trim().length > 0 ? input.name.trim().slice(0, 20) : '自定义',
    builtin: input.builtin === true,
    leftTab: LEFT_TABS.includes(input.leftTab as LayoutLeftPanel) ? input.leftTab as LayoutLeftPanel : FALLBACK_PRESET.leftTab,
    centerTab: CENTER_TABS.includes(input.centerTab as LayoutCenterTab) ? input.centerTab as LayoutCenterTab : FALLBACK_PRESET.centerTab,
    rightPanel: RIGHT_PANELS.includes(input.rightPanel as LayoutRightPanel)
      ? input.rightPanel as LayoutRightPanel
      : normalizeRightPanel(input.rightPanel),
    leftWidth: clamp(Number(input.leftWidth), LEFT_WIDTH_RANGE.min, LEFT_WIDTH_RANGE.max),
    rightWidth: clamp(Number(input.rightWidth), RIGHT_WIDTH_RANGE.min, RIGHT_WIDTH_RANGE.max),
    leftCollapsed: input.leftCollapsed === true,
    rightCollapsed: input.rightCollapsed === true
  };
}

/** 读布局状态：损坏 JSON 或非法条目一律回落，自定义最多保留 2 个 */
export function readLayoutState(storage?: LayoutStorage): LayoutState {
  const store = storage ?? defaultStorage();
  const fallback: LayoutState = { activeId: FALLBACK_PRESET.id, customs: [] };
  if (!store) return fallback;
  try {
    const raw = store.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LayoutState>;
    const customs = Array.isArray(parsed.customs)
      ? parsed.customs.slice(0, MAX_CUSTOM_PRESETS).map((item) => normalizePreset({ ...item, builtin: false }))
        .filter((item) => !BUILTIN_LAYOUT_PRESETS.some((builtin) => builtin.id === item.id))
      : [];
    const activeId = typeof parsed.activeId === 'string' ? parsed.activeId : fallback.activeId;
    return { activeId: resolvePreset(activeId, customs).id, customs };
  } catch {
    return fallback;
  }
}

export function writeLayoutState(state: LayoutState, storage?: LayoutStorage): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  const customs = state.customs.slice(0, MAX_CUSTOM_PRESETS).map((item) => normalizePreset({ ...item, builtin: false }));
  store.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ activeId: state.activeId, customs }));
}

/** 全部可用预设：内置在前、自定义在后 */
export function listPresets(state: LayoutState): LayoutPreset[] {
  return [...BUILTIN_LAYOUT_PRESETS, ...state.customs];
}

/** 按 id 取预设；未知 id 回落到写作预设 */
export function resolvePreset(id: string, customs: LayoutPreset[]): LayoutPreset {
  return [...BUILTIN_LAYOUT_PRESETS, ...customs].find((preset) => preset.id === id) ?? FALLBACK_PRESET;
}

/** 新增或覆盖自定义预设：超过 2 个返回错误（不静默覆盖他人预设） */
export function upsertCustomPreset(
  state: LayoutState,
  preset: LayoutPreset
): { state: LayoutState; error?: 'LIMIT_REACHED' } {
  const normalized = normalizePreset({ ...preset, builtin: false });
  if (BUILTIN_LAYOUT_PRESETS.some((builtin) => builtin.id === normalized.id)) return { state, error: 'LIMIT_REACHED' };
  const existing = state.customs.findIndex((item) => item.id === normalized.id);
  if (existing >= 0) {
    const customs = state.customs.map((item, index) => index === existing ? normalized : item);
    return { state: { activeId: normalized.id, customs } };
  }
  if (state.customs.length >= MAX_CUSTOM_PRESETS) return { state, error: 'LIMIT_REACHED' };
  return { state: { activeId: normalized.id, customs: [...state.customs, normalized] } };
}

/** 删除自定义预设：删除当前激活项时回落到写作预设 */
export function removeCustomPreset(state: LayoutState, id: string): LayoutState {
  if (BUILTIN_LAYOUT_PRESETS.some((builtin) => builtin.id === id)) return state;
  const customs = state.customs.filter((item) => item.id !== id);
  return { activeId: state.activeId === id ? FALLBACK_PRESET.id : state.activeId, customs };
}

/** 由当前工作台状态生成自定义预设草稿 */
export function presetFromCurrent(
  id: string,
  name: string,
  current: Omit<LayoutPreset, 'id' | 'name' | 'builtin'>
): LayoutPreset {
  return normalizePreset({ ...current, id, name, builtin: false });
}

/** 阶段 → 默认右栏面板（工作台强化设计 §4.1）：W20 起收口到待处理/推荐 */
export function defaultPanelForStage(stage: 'draft' | 'revising' | 'pending_publish' | 'published'): LayoutRightPanel {
  if (stage === 'revising') return 'pending';
  if (stage === 'pending_publish') return 'pending';
  return 'recommend';
}

function defaultStorage(): LayoutStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
