import type { CommandAvailability } from '../../editor/types';

// ───────────────────────────── 应用命令（M3c-12 T01） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §三 §5.4。
// 命令面板里的「非编辑器」命令统一在这里定义：视图/面板/设置/章节四组，id 一律 `app.*`，
// 与编辑器 `CommandId`（右键/浮条共用）严格不重叠（D12 只对编辑器命令要求同 id）。
// 纯数据 + 纯函数，不依赖 React / router；`ui` 面由 WorkbenchPage 注入（T04 接线）。

/** 应用命令组（面板分组顺序即渲染顺序） */
export type AppCommandGroup = 'navigation' | 'panel' | 'settings' | 'chapter';

/** 中央页签（与 WorkbenchPage 的 ?tab= 取值一致） */
export type AppTab = 'manuscript' | 'plot' | 'roles' | 'tools';

/** 应用命令 id 联合（不以 `app.` 以外的前缀出现，避免与 CommandId 冲突） */
export type AppCommandId =
  | 'app.tab.manuscript'
  | 'app.tab.plot'
  | 'app.tab.roles'
  | 'app.tab.tools'
  | 'app.panel.left'
  | 'app.panel.right'
  | 'app.knowledge.open'
  | 'app.settings.open'
  | 'app.shortcuts.help'
  | 'app.theme.toggle'
  | 'app.focus.toggle'
  | 'app.chapter.open';

/** 面板分组顺序：导航 → 面板 → 设置 → 章节（§四 排序口径的组序） */
export const APP_GROUP_ORDER: readonly AppCommandGroup[] = ['navigation', 'panel', 'settings', 'chapter'];

/** 面板分组标签 */
export const APP_GROUP_LABELS: Record<AppCommandGroup, string> = {
  navigation: '导航',
  panel: '面板',
  settings: '设置',
  chapter: '章节',
};

/**
 * 应用命令的 UI 面：由 WorkbenchPage 注入既有状态操作，命令层不直接碰 router / DOM。
 * 所有方法同步返回；需要反馈失败原因的能力（如知识库未挂载）走 `knowledgeMounted` 探测。
 */
export interface AppCommandUi {
  /** 切中央页签（?tab=） */
  openTab(tab: AppTab): void;
  /** 折叠/展开左侧栏 */
  toggleLeftPanel(): void;
  /** 折叠/展开右侧栏 */
  toggleRightPanel(): void;
  /** 打开知识库抽屉（未挂载时由 when 禁用，不执行） */
  openKnowledge(): void;
  /** 跳设置路由 */
  openSettings(): void;
  /** 打开快捷键帮助（M-Ed-4 键位弹窗） */
  openShortcutsHelp(): void;
  /** 切换明暗主题 */
  toggleTheme(): void;
  /** 切换焦点模式（Ctrl+\ 同一状态机） */
  toggleFocusMode(): void;
  /** 跳章节（多页签口径由 ui 实现：开时激活/新建页签，关时单章节路由） */
  openChapter(chapterId: string): void;
}

/** 应用命令执行上下文（面板打开瞬间冻结） */
export interface AppCommandContext {
  ui: AppCommandUi;
  /** 已加载章节（只来自 tree.chapters，面板不发网络请求；T04 动态项数据源） */
  chapters: ReadonlyArray<{ id: string; title: string }>;
  /** 知识库抽屉是否已挂载（未挂载时禁用并给原因，§5.4） */
  knowledgeMounted: boolean;
}

/** 应用命令定义 */
export interface AppCommand {
  id: AppCommandId;
  label: string;
  group: AppCommandGroup;
  /** 搜索关键字（中文/英文/同义词；不参与展示） */
  keywords: readonly string[];
  /** 快捷键提示（仅展示，不注册全局键位；不写入 M-Ed-4 键位表） */
  shortcut?: string;
  /** 静态隐藏：`app.chapter.open` 只作动态章节项的 commandId，不进静态列表 */
  hidden?: boolean;
  /** 可用性探测：返回禁用原因（不影响 hidden） */
  when?: (ctx: AppCommandContext) => CommandAvailability;
  /** 执行：返回 true 表示已消费 */
  run: (ctx: AppCommandContext) => boolean;
}

/**
 * 首版 12 条应用命令（T01）。
 * 章节命令为动态项占位：实际执行由 T04 的 `chapter:<id>` 条目携带章节 id 调用 `ui.openChapter`。
 */
export const appCommands: readonly AppCommand[] = [
  {
    id: 'app.tab.manuscript',
    label: '打开写作页签',
    group: 'navigation',
    keywords: ['写作', 'manuscript', '正文', '编辑'],
    run: (ctx) => { ctx.ui.openTab('manuscript'); return true; },
  },
  {
    id: 'app.tab.plot',
    label: '打开剧情树',
    group: 'navigation',
    keywords: ['剧情', 'plot', '树', '大纲'],
    run: (ctx) => { ctx.ui.openTab('plot'); return true; },
  },
  {
    id: 'app.tab.roles',
    label: '打开角色版图',
    group: 'navigation',
    keywords: ['角色', 'roles', '人物', '版图'],
    run: (ctx) => { ctx.ui.openTab('roles'); return true; },
  },
  {
    id: 'app.tab.tools',
    label: '打开创作工具',
    group: 'navigation',
    keywords: ['创作工具', 'tools', '工具', 'ai 创作'],
    run: (ctx) => { ctx.ui.openTab('tools'); return true; },
  },
  {
    id: 'app.panel.left',
    label: '折叠 / 展开左侧栏',
    group: 'panel',
    keywords: ['左侧栏', '侧栏', '章节树', 'left', 'sidebar'],
    run: (ctx) => { ctx.ui.toggleLeftPanel(); return true; },
  },
  {
    id: 'app.panel.right',
    label: '折叠 / 展开右侧栏',
    group: 'panel',
    keywords: ['右侧栏', '侧栏', 'right', 'sidebar'],
    run: (ctx) => { ctx.ui.toggleRightPanel(); return true; },
  },
  {
    id: 'app.knowledge.open',
    label: '打开知识库',
    group: 'panel',
    keywords: ['知识库', 'knowledge', '资料', '设定'],
    when: (ctx) => (ctx.knowledgeMounted
      ? { available: true }
      : { available: false, reason: '知识库尚未就绪' }),
    run: (ctx) => {
      if (!ctx.knowledgeMounted) return false;
      ctx.ui.openKnowledge();
      return true;
    },
  },
  {
    id: 'app.settings.open',
    label: '打开设置',
    group: 'settings',
    keywords: ['设置', 'settings', '偏好', '功能开关'],
    run: (ctx) => { ctx.ui.openSettings(); return true; },
  },
  {
    id: 'app.shortcuts.help',
    label: '键盘快捷键帮助',
    group: 'settings',
    keywords: ['快捷键', 'shortcuts', '键位', '帮助'],
    run: (ctx) => { ctx.ui.openShortcutsHelp(); return true; },
  },
  {
    id: 'app.theme.toggle',
    label: '切换明暗主题',
    group: 'settings',
    keywords: ['主题', 'theme', '深色', '浅色', '暗色'],
    run: (ctx) => { ctx.ui.toggleTheme(); return true; },
  },
  {
    id: 'app.focus.toggle',
    label: '切换焦点模式',
    group: 'settings',
    keywords: ['焦点', 'focus', '沉浸', '专注'],
    shortcut: 'Ctrl+\\',
    run: (ctx) => { ctx.ui.toggleFocusMode(); return true; },
  },
  {
    id: 'app.chapter.open',
    label: '打开章节',
    group: 'chapter',
    keywords: ['章节', 'chapter', '跳转'],
    hidden: true,
    run: () => false,
  },
];

/** 静态可见的应用命令（排除 hidden 占位项） */
export function visibleAppCommands(commands: readonly AppCommand[] = appCommands): AppCommand[] {
  return commands.filter((command) => command.hidden !== true);
}
