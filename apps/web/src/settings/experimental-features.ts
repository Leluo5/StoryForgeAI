// ─────────────────── 实验功能注册表（R-2 实验功能设置入口） ───────────────────
// 设置页「实验功能」分组的数据源：只收录纯前端（web-only）默认关能力，作者可在本浏览器自助开启。
// 不收录 dual 键——有服务端快照时本机值被压过（见 feature-flags.ts 读取优先级），列出来也开了不生效；
// 也不收录批次 4 白名单键（仅限指定作者，不走自助入口）。
// 文案取自《默认关能力发布说明》各批次的「能力名 / 关闭时表现」；归属批次以《灰度放量计划》为准。
import type { FeatureFlagKey } from '../editor/feature-flags';

/** 归属灰度批次（灰度放量计划） */
export type ExperimentalBatch = 1 | 2 | 3;

export interface ExperimentalFeature {
  /** 前端开关键（localStorage 键名即此值） */
  key: FeatureFlagKey;
  /** 能力名 */
  label: string;
  /** 关闭时表现；开启后即获得对应能力 */
  description: string;
  /** 归属灰度批次 */
  batch: ExperimentalBatch;
  /** 所属区域 */
  group: string;
}

/**
 * 批次升序、同批次内按区域排列，顺序即设置页渲染顺序（共 23 项：批次 1 十七项、批次 2 四项、批次 3 两项）。
 * 新增条目必须同步默认关能力发布说明与灰度放量计划，并保持 experimental-features.test.ts 的不变量。
 */
export const EXPERIMENTAL_FEATURES: readonly ExperimentalFeature[] = [
  // ── 批次 1 · 正文编辑器 ──
  {
    key: 'editor.chapterOutline',
    label: '章内大纲',
    description: '关闭时编辑器工具栏无「大纲」入口，不渲染章内大纲面板',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.findReplace',
    label: '查找替换',
    description: '关闭时不拦截 Ctrl/Cmd+F，浏览器原生查找照常；工具栏无「查找」入口',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.pasteSanitize',
    label: '粘贴清洗',
    description: '关闭时粘贴不做格式清洗与提示，保持浏览器默认粘贴行为',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.consistencyChapter',
    label: '章内一致性检查',
    description: '关闭时一致性面板入口不渲染；后端关闭时自动降级本地判定',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.resumePosition',
    label: '光标与滚动恢复',
    description: '关闭时打开章节回到文首，不恢复上次滚动与光标位置',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.sessionStats',
    label: '本次会话统计',
    description: '关闭时不显示字数、时长等会话统计',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.characterHover',
    label: '角色悬浮卡',
    description: '关闭时正文角色名不弹悬浮卡，且不请求角色名录',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.readingMode',
    label: '阅读模式',
    description: '关闭时无阅读模式入口，正文始终按编辑态渲染',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.chapterExport',
    label: '单章导出',
    description: '关闭时章节导出入口不渲染，Markdown 导出仅走作品级',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.paperTheme',
    label: '纸张主题',
    description: '关闭时正文背景跟随全局主题，不提供纸张主题切换',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.workReplace',
    label: '作品级查找替换',
    description: '关闭时替换预览与执行入口不渲染，只保留章内查找替换',
    batch: 1,
    group: '正文编辑器',
  },
  {
    key: 'editor.multiTab',
    label: '多页签编辑',
    description: '关闭时不渲染页签栏、不恢复页签，行为与单页签完全一致',
    batch: 1,
    group: '正文编辑器',
  },
  // ── 批次 1 · 工作台 ──
  {
    key: 'palette.enabled',
    label: '命令面板',
    description: '关闭时不监听 Ctrl/Cmd+K 与备用键，无入口',
    batch: 1,
    group: '工作台',
  },
  {
    key: 'workbench.layout',
    label: '布局预设',
    description: '关闭时布局预设入口不渲染，使用默认三栏布局',
    batch: 1,
    group: '工作台',
  },
  {
    key: 'workbench.session',
    label: '工作台会话恢复',
    description: '关闭时不保存与恢复布局、页签、滚动位置',
    batch: 1,
    group: '工作台',
  },
  {
    key: 'workbench.rhythm',
    label: '写作节奏提示',
    description: '关闭时不显示节奏提示与字数节拍',
    batch: 1,
    group: '工作台',
  },
  // ── 批次 1 · 章节导航 ──
  {
    key: 'nav.keyboard',
    label: '章节导航键盘操作',
    description: '关闭时章节树不响应导航专用快捷键，仅保留鼠标与基础键盘',
    batch: 1,
    group: '章节导航',
  },
  // ── 批次 2 · 章节导航 ──
  {
    key: 'nav.meta',
    label: '章节元信息',
    description: '关闭时章节树不显示元信息列，不请求导航聚合',
    batch: 2,
    group: '章节导航',
  },
  {
    key: 'nav.health',
    label: '导航健康度',
    description: '关闭时不显示健康度列，不请求健康度聚合',
    batch: 2,
    group: '章节导航',
  },
  {
    key: 'nav.panels',
    label: '左栏页签',
    description: '关闭时回到旧版左栏，不渲染页签容器',
    batch: 2,
    group: '章节导航',
  },
  // ── 批次 2 · 剧情 ──
  {
    key: 'plot.generationDrafts',
    label: '自动建树草稿抽屉',
    description: '关闭时剧情工具栏不渲染「建树草稿」入口、不挂载抽屉、不请求草稿列表',
    batch: 2,
    group: '剧情',
  },
  // ── 批次 3 · 工作台 ──
  {
    key: 'workbench.voice',
    label: '语音输入',
    description: '关闭时语音按钮不渲染，正文只接受键盘与粘贴输入',
    batch: 3,
    group: '工作台',
  },
  // ── 批次 3 · 知识库 ──
  {
    key: 'knowledge-refs',
    label: '引用展示与删除预检',
    description: '关闭时卡片 / 详情不显示引用信息、删除不预检引用、抽屉卡片不显示「另有 N-1 处」',
    batch: 3,
    group: '知识库',
  },
];
