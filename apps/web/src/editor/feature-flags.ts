// ───────────────────────────── 编辑器 feature flags（T03） ─────────────────────────────
// 真源：技术方案 §六 开关与灰度。全部为前端本机开关（作者维度），非作品维度。
//   editor.contextMenu  开   —— 关闭后回退系统菜单（逃生阀）
//   editor.aiMenu       关   —— M-Ed-2 打开 AI 组（M-Ed-1 整组不渲染）
//   editor.selectionBar 关   —— 划词浮条（M-Ed-2）
//   editor.perfDecorations 开 —— 装饰层（M-Ed-3）：关时行为与当前一致（D12）
//   editor.linkage        开 —— 选区联动（M-Ed-4）：关时行为与当前一致（D12）
//   editor.multiTab     关 —— 多页签编辑（M-Ed-5）：关时不渲染页签栏、不恢复页签，行为与单页签完全一致（D08）
//   editor.annotationLayer 关 —— M-Ed-6 正文批注与知识引用：关时不建边注点装饰、不请求批注聚合（D04/D17）
//   knowledge-tag-v2  关 —— 标签治理（管理页分类/搜索/合并/禁用 + 建议区）：关时隐藏治理入口与建议区，保持旧行为
//   knowledge-injection 关 —— M3c-5 T10 生成前知识注入：关时抽屉不渲染「加入生成」、不渲染生成前确认条（D18）
//   knowledge-refs      关 —— M3c-5 T13 引用展示：关时卡片/详情不显示引用信息，删除不预检引用（与改造前一致，D18）
//   plot.nodeDraft      关 —— 节点右键「起草本章」（与后端 PLOT_NODE_DRAFT dual）：关时不注册该命令、零请求
//   plot.deriveFork     关 —— 分叉推衍入口（与后端 PLOT_DERIVE_FORK dual）：关时不渲染入口、零请求
//   plot.diffMerge      关 —— 增量建树差异合并入口（与后端 PLOT_DIFF_MERGE dual）：关时不渲染入口、零请求
//   plot.chatRoom      关 —— F6 剧情推衍聊天室（与后端 PLOT_CHAT_ROOM dual，剧情 T1.3 服务端门禁）：关时不渲染入口、零请求
//   plot.generationDrafts 关 —— D-4=A 自动建树草稿抽屉（纯前端键，列表端点无服务端开关）：
//                          关时不渲染工具栏「建树草稿」入口、不请求 generations 列表
//   settings.experimental 关 —— R-2 实验功能设置入口（与后端 SETTINGS_EXPERIMENTAL dual，服务端快照优先）：
//                          关时设置页不渲染「实验功能」分组、零请求；开后可在分组内自助开启纯前端默认关能力
// 本文件为纯函数 + 常量，不依赖 React；storage 可注入以便测试。

export type FeatureFlagKey =
  | 'editor.contextMenu'
  | 'editor.aiMenu'
  | 'editor.selectionBar'
  | 'editor.perfDecorations'
  | 'editor.linkage'
  // M-Ed-5 T01：多页签编辑（默认关闭，D08 关时行为与单页签一致）
  | 'editor.multiTab'
  // M-Ed-6 T06：正文批注与知识引用（默认关闭；关时不建边注点、不请求聚合）
  | 'editor.annotationLayer'
  // M3c-12：命令面板（默认关闭；关闭时不监听 Ctrl/Cmd+K 与备用键、不渲染入口）
  | 'palette.enabled'
  // M3c-5 T08：知识库标签治理
  | 'knowledge-tag-v2'
  // M3c-5 T10：生成前知识注入（抽屉「加入生成」+ 生成前确认条）
  | 'knowledge-injection'
  // M3c-5 T13：引用展示（卡片/详情引用信息 + 删除前引用预检）
  | 'knowledge-refs'
  // M-Rec-1 T01：智能推荐（recommendation.v1 默认关闭，灰度按作者开启）
  | 'knowledge.recommend'
  // M3c-6 T03：章末钩子（默认关闭，按作者开启；关闭时三入口不渲染、API 404 优雅降级）
  | 'plot.hooks'
  // F6：剧情推衍聊天室（默认关闭；与后端 PLOT_CHAT_ROOM dual——剧情 T1.3 服务端门禁，关闭时 chat-rooms 七端点 404；
  // 关闭时剧情工作区入口与聊天室面板不渲染，不请求 chat-rooms；服务端快照优先于本机值）
  | 'plot.chatRoom'
  // M3c-6 T08：读者信息差（默认关闭，按作者开启；关闭时作品级「信息差」视图与编辑器侧栏不渲染）
  | 'plot.infoGap'
  // M3c-6 T12：因果链体检（默认关闭；关闭时「因果」面板不渲染，API 404 优雅降级）
  | 'plot.causal'
  // M3c-6 T16：角色弧光（默认关闭；关闭时角色面板「弧光」页签与成长事件阶段下拉不渲染）
  | 'character.arc'
  // M4-T8：角色版图 AI 建图独立开关（默认关闭，与后端 CHARACTER_MAP dual 绑定；关闭时不渲染入口与面板，也不发 character-map 请求）
  | 'character.map'
  // M3c-6 T19：节拍模板落树（默认关闭；关闭时剧情侧栏「模板」页签不渲染）
  | 'plot.template'
  // M3c-6 T23：读者反馈闭环（默认关闭；关闭时作品级「反馈」页签、编辑器侧栏与节点反查不渲染）
  | 'reader.feedback'
  // W17 T06：树可观测性（默认关闭；关闭时「体检」面板与节点状态切换不渲染，API 404 优雅降级）
  | 'plot.health'
  // W25a 剧情 §2.8–§2.10（默认关闭；关闭时伏笔/时间线/一致性入口与页签不渲染，API 404 优雅降级）
  | 'plot.foreshadow'
  | 'plot.timeline'
  | 'plot.consistency'
  // W18 T04-T05：知识库列表可扫读（默认关闭；关闭时不渲染 preview/状态簇与密度切换，保持旧卡片）
  | 'knowledge.preview'
  // W21 章节导航（默认关闭；各切片独立灰度，关闭时保持旧章节树/抽屉）
  | 'nav.health'
  | 'nav.panels'
  | 'nav.search'
  | 'nav.batch'
  | 'nav.meta'
  | 'nav.linkage'
  | 'nav.keyboard'
  // W19 工作台六项（默认关闭；各切片独立灰度，关闭时保持旧工作台行为）
  | 'workbench.layout'
  | 'workbench.session'
  | 'workbench.stage'
  | 'workbench.rhythm'
  | 'workbench.import'
  | 'workbench.voice'
  // W25b 剧情 §2.11–§2.13（默认关闭；关闭时不渲染失效重挂/来源徽标/备份入口）
  | 'plot.anchorLifecycle'
  | 'plot.draftTrace'
  | 'work.backup'
  // D-1=A：剧情 service-only 键补齐同名前端对（与后端 PLOT_* dual；关闭时对应入口不渲染、零请求）
  | 'plot.nodeDraft'
  | 'plot.deriveFork'
  | 'plot.diffMerge'
  // D-4=A：自动建树草稿抽屉（纯前端键，默认关闭）
  | 'plot.generationDrafts'
  // P4-1：Agent 任务浮窗（默认关闭；与后端 AGENT_TASK_WINDOW dual 绑定）
  // 关闭：入口保持旧 AI 任务面板；开启：入口打开浮窗并隐藏旧面板入口
  | 'agent.taskWindow'
  // W22 选区菜单 P1/P2 四项独立开关（默认关闭；关闭时菜单与实现前一致，D12 回滚口径）
  | 'editor.selectionSemantic'
  | 'editor.selectionEntity'
  | 'editor.selectionGranularity'
  | 'editor.selectionDiscoverability'
  // W1–W4 正文编辑器增强（默认关闭；逐项独立灰度，关闭时行为与当前完全一致）
  | 'editor.chapterOutline'
  | 'editor.findReplace'
  | 'editor.pasteSanitize'
  | 'editor.consistencyChapter'
  | 'editor.resumePosition'
  | 'editor.sessionStats'
  | 'editor.characterHover'
  | 'editor.readingMode'
  | 'editor.chapterExport'
  | 'editor.paperTheme'
  | 'editor.workReplace'
  // R-2：实验功能设置入口（默认关闭；与后端 SETTINGS_EXPERIMENTAL dual 绑定，服务端快照优先）
  | 'settings.experimental';

/** 默认值（技术方案 §六）：contextMenu 开、aiMenu 关、selectionBar 关、perfDecorations 开、linkage 开、multiTab 关、knowledge-tag-v2 关、knowledge-injection 关、knowledge-refs 关 */
export const DEFAULT_FEATURE_FLAGS: Record<FeatureFlagKey, boolean> = {
  'editor.contextMenu': true,
  'editor.aiMenu': false,
  'editor.selectionBar': false,
  'editor.perfDecorations': true,
  'editor.linkage': true,
  'editor.multiTab': false,
  'editor.annotationLayer': false,
  'palette.enabled': false,
  'knowledge-tag-v2': false,
  'knowledge-injection': false,
  'knowledge-refs': false,
  'knowledge.recommend': false,
  'plot.hooks': false,
  // F6：剧情推衍聊天室（默认关闭，按作者开启）
  'plot.chatRoom': false,
  'plot.infoGap': false,
  'plot.causal': false,
  'character.arc': false,
  // M4-T8：AI 建图默认关闭（关闭时角色版图无入口、无面板、零请求）
  'character.map': false,
  'plot.template': false,
  'reader.feedback': false,
  'plot.health': false,
  // W25a：伏笔台账 / 时间线 / 一致性，三项独立灰度
  'plot.foreshadow': false,
  'plot.timeline': false,
  'plot.consistency': false,
  'knowledge.preview': false,
  'nav.health': false,
  'nav.panels': false,
  'nav.search': false,
  'nav.batch': false,
  'nav.meta': false,
  'nav.linkage': false,
  'nav.keyboard': false,
  'workbench.layout': false,
  'workbench.session': false,
  'workbench.stage': false,
  'workbench.rhythm': false,
  'workbench.import': false,
  'workbench.voice': false,
  'plot.anchorLifecycle': false,
  'plot.draftTrace': false,
  'work.backup': false,
  // D-1=A：节点起草 / 分叉推衍 / 增量差异合并，三项独立灰度、默认关
  'plot.nodeDraft': false,
  'plot.deriveFork': false,
  'plot.diffMerge': false,
  // D-4=A：自动建树草稿抽屉默认关闭（关闭时不渲染入口、零请求）
  'plot.generationDrafts': false,
  // P4-1：Agent 任务浮窗默认关闭（关闭时入口保持旧 AI 任务面板）
  'agent.taskWindow': false,
  // W22：语义化 / 实体联动 / 粒度扩展 / 可发现性，四项独立灰度
  'editor.selectionSemantic': false,
  'editor.selectionEntity': false,
  'editor.selectionGranularity': false,
  'editor.selectionDiscoverability': false,
  // W1–W4：正文编辑器增强全部默认关闭
  'editor.chapterOutline': false,
  'editor.findReplace': false,
  'editor.pasteSanitize': false,
  'editor.consistencyChapter': false,
  'editor.resumePosition': false,
  'editor.sessionStats': false,
  'editor.characterHover': false,
  'editor.readingMode': false,
  'editor.chapterExport': false,
  'editor.paperTheme': false,
  'editor.workReplace': false,
  // R-2：实验功能设置入口默认关闭（关闭时设置页无「实验功能」分组）
  'settings.experimental': false,
};

/** 字符串到布尔：'1' / 'true' / 'yes' / 'on' 视为开；其余（含缺失）用默认值 */
export function parseFlag(raw: string | null, fallback: boolean): boolean {
  if (raw == null) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return fallback;
}

export interface FlagStorage {
  getItem(key: string): string | null;
}

// ─────────────────── 服务端生效快照注入点（技术方案 v1.1 §3.3 / §9.3 F2） ───────────────────
// 读取优先级：服务端生效值 > 本机 localStorage > DEFAULT_FEATURE_FLAGS。
// 快照由 runtime-flags-client 在应用启动时拉取后写入；未拉取 / 拉取失败 / 未登录时快照为空，
// 读取行为与改造前完全一致（本机值 > 默认值），因此不阻塞渲染也不改变既有默认。
let serverFlags: Readonly<Record<string, boolean>> = {};

/** 注入服务端生效快照（webFlag → effective_value）；传 null 清空，回落本机值与默认值 */
export function setServerFeatureFlagSnapshot(next: Readonly<Record<string, boolean>> | null): void {
  serverFlags = next ? { ...next } : {};
}

/** 读取单个开关；storage 缺省用 localStorage（jsdom 有，Node 用 setup 兜底） */
export function readFeatureFlag(key: FeatureFlagKey, storage?: FlagStorage): boolean {
  // 服务端已下发的键以服务端为准（纯前端 flag 不在快照内，自然回落到本机值与默认值）
  const serverValue = serverFlags[key];
  if (serverValue !== undefined) return serverValue;
  const fallback = DEFAULT_FEATURE_FLAGS[key];
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return fallback;
  return parseFlag(store.getItem(key), fallback);
}

/** 读取全部开关（一次快照，供打开菜单时使用，避免中途变更——细则 §4.1 能力快照） */
export function readAllFeatureFlags(storage?: FlagStorage): Record<FeatureFlagKey, boolean> {
  return {
    'editor.contextMenu': readFeatureFlag('editor.contextMenu', storage),
    'editor.aiMenu': readFeatureFlag('editor.aiMenu', storage),
    'editor.selectionBar': readFeatureFlag('editor.selectionBar', storage),
    'editor.perfDecorations': readFeatureFlag('editor.perfDecorations', storage),
    'editor.linkage': readFeatureFlag('editor.linkage', storage),
    'editor.multiTab': readFeatureFlag('editor.multiTab', storage),
    'editor.annotationLayer': readFeatureFlag('editor.annotationLayer', storage),
    'palette.enabled': readFeatureFlag('palette.enabled', storage),
    'knowledge-tag-v2': readFeatureFlag('knowledge-tag-v2', storage),
    'knowledge-injection': readFeatureFlag('knowledge-injection', storage),
    'knowledge-refs': readFeatureFlag('knowledge-refs', storage),
    'knowledge.recommend': readFeatureFlag('knowledge.recommend', storage),
    'plot.hooks': readFeatureFlag('plot.hooks', storage),
    'plot.chatRoom': readFeatureFlag('plot.chatRoom', storage),
    'plot.infoGap': readFeatureFlag('plot.infoGap', storage),
    'plot.causal': readFeatureFlag('plot.causal', storage),
    'character.arc': readFeatureFlag('character.arc', storage),
    'character.map': readFeatureFlag('character.map', storage),
    'plot.template': readFeatureFlag('plot.template', storage),
    'reader.feedback': readFeatureFlag('reader.feedback', storage),
    'plot.health': readFeatureFlag('plot.health', storage),
    'plot.foreshadow': readFeatureFlag('plot.foreshadow', storage),
    'plot.timeline': readFeatureFlag('plot.timeline', storage),
    'plot.consistency': readFeatureFlag('plot.consistency', storage),
    'knowledge.preview': readFeatureFlag('knowledge.preview', storage),
    'nav.health': readFeatureFlag('nav.health', storage),
    'nav.panels': readFeatureFlag('nav.panels', storage),
    'nav.search': readFeatureFlag('nav.search', storage),
    'nav.batch': readFeatureFlag('nav.batch', storage),
    'nav.meta': readFeatureFlag('nav.meta', storage),
    'nav.linkage': readFeatureFlag('nav.linkage', storage),
    'nav.keyboard': readFeatureFlag('nav.keyboard', storage),
    'workbench.layout': readFeatureFlag('workbench.layout', storage),
    'workbench.session': readFeatureFlag('workbench.session', storage),
    'workbench.stage': readFeatureFlag('workbench.stage', storage),
    'workbench.rhythm': readFeatureFlag('workbench.rhythm', storage),
    'workbench.import': readFeatureFlag('workbench.import', storage),
    'workbench.voice': readFeatureFlag('workbench.voice', storage),
    'plot.anchorLifecycle': readFeatureFlag('plot.anchorLifecycle', storage),
    'plot.draftTrace': readFeatureFlag('plot.draftTrace', storage),
    'work.backup': readFeatureFlag('work.backup', storage),
    'plot.nodeDraft': readFeatureFlag('plot.nodeDraft', storage),
    'plot.deriveFork': readFeatureFlag('plot.deriveFork', storage),
    'plot.diffMerge': readFeatureFlag('plot.diffMerge', storage),
    'plot.generationDrafts': readFeatureFlag('plot.generationDrafts', storage),
    'agent.taskWindow': readFeatureFlag('agent.taskWindow', storage),
    'editor.selectionSemantic': readFeatureFlag('editor.selectionSemantic', storage),
    'editor.selectionEntity': readFeatureFlag('editor.selectionEntity', storage),
    'editor.selectionGranularity': readFeatureFlag('editor.selectionGranularity', storage),
    'editor.selectionDiscoverability': readFeatureFlag('editor.selectionDiscoverability', storage),
    'editor.chapterOutline': readFeatureFlag('editor.chapterOutline', storage),
    'editor.findReplace': readFeatureFlag('editor.findReplace', storage),
    'editor.pasteSanitize': readFeatureFlag('editor.pasteSanitize', storage),
    'editor.consistencyChapter': readFeatureFlag('editor.consistencyChapter', storage),
    'editor.resumePosition': readFeatureFlag('editor.resumePosition', storage),
    'editor.sessionStats': readFeatureFlag('editor.sessionStats', storage),
    'editor.characterHover': readFeatureFlag('editor.characterHover', storage),
    'editor.readingMode': readFeatureFlag('editor.readingMode', storage),
    'editor.chapterExport': readFeatureFlag('editor.chapterExport', storage),
    'editor.paperTheme': readFeatureFlag('editor.paperTheme', storage),
    'editor.workReplace': readFeatureFlag('editor.workReplace', storage),
    'settings.experimental': readFeatureFlag('settings.experimental', storage),
  };
}

// ─────────────────── 本机开关写入（R-2 实验功能设置入口） ───────────────────
// 设置页「实验功能」分组写本机值的唯一入口：只写 localStorage，不碰服务端快照，
// 因此读取优先级（服务端 > 本机 > 默认）不变；dual 键一旦有服务端快照，本机值仍被服务端压过。

/** 可写存储：在只读 FlagStorage 之上补 setItem / removeItem（localStorage 天然满足） */
export interface WritableFlagStorage extends FlagStorage {
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveWritableStorage(storage?: WritableFlagStorage): WritableFlagStorage | undefined {
  return storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
}

/** 写入本机开关值（'1' 开 / '0' 关，与 parseFlag 识别的字面量一致）；无可用存储时为空操作 */
export function setLocalFeatureFlag(key: FeatureFlagKey, on: boolean, storage?: WritableFlagStorage): void {
  const store = resolveWritableStorage(storage);
  if (!store) return;
  store.setItem(key, on ? '1' : '0');
}

/** 清除本机开关值，读取回到默认值（或服务端快照值） */
export function clearLocalFeatureFlag(key: FeatureFlagKey, storage?: WritableFlagStorage): void {
  const store = resolveWritableStorage(storage);
  if (!store) return;
  store.removeItem(key);
}

/** 本机是否显式设置过该开关（设置页据此显示「恢复默认」） */
export function hasLocalFeatureFlag(key: FeatureFlagKey, storage?: FlagStorage): boolean {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  return store?.getItem(key) != null;
}
