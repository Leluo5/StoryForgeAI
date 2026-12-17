// ───────────────────────────── 编辑器 feature flags（T03） ─────────────────────────────
// 真源：技术方案 §六 开关与灰度。全部为前端本机开关（作者维度），非作品维度。
//   editor.contextMenu  开   —— 关闭后回退系统菜单（逃生阀）
//   editor.aiMenu       关   —— M-Ed-2 打开 AI 组（M-Ed-1 整组不渲染）
//   editor.selectionBar 关   —— 划词浮条（M-Ed-2）
//   editor.perfDecorations 开 —— 装饰层（M-Ed-3）：关时行为与当前一致（D12）
//   editor.linkage        开 —— 选区联动（M-Ed-4）：关时行为与当前一致（D12）
//   editor.multiTab     关 —— 多页签编辑（M-Ed-5）：关时不渲染页签栏、不恢复页签，行为与单页签完全一致（D08）
//   knowledge-tag-v2  关 —— 标签治理（管理页分类/搜索/合并/禁用 + 建议区）：关时隐藏治理入口与建议区，保持旧行为
//   knowledge-injection 关 —— M3c-5 T10 生成前知识注入：关时抽屉不渲染「加入生成」、不渲染生成前确认条（D18）
//   knowledge-refs      关 —— M3c-5 T13 引用展示：关时卡片/详情不显示引用信息，删除不预检引用（与改造前一致，D18）
//   palette.enabled     关 —— M3c-12 命令面板：关时不监听 Ctrl/Cmd+K 与备用键、不渲染入口（G1 前不开）
//   selection.semantic  关 —— M3c-14 选区语义化：关时不分类、不插推荐（G1）
//   selection.entities  关 —— M3c-14 实体联动：关时无实体索引与角色/知识动作（G2）
//   selection.granularity 关 —— M3c-14 粒度扩展：关时只有正文右键菜单（G3）
//   selection.discover  关 —— M3c-14 可发现性：关时无首次提示/耗时档位/空搜索提示（G3）
//   editor.annotationLayer 关 —— M-Ed-6 正文批注与知识引用：关时不建边注点装饰、不请求批注聚合（D04/D17）
// 本文件为纯函数 + 常量，不依赖 React；storage 可注入以便测试。

export type FeatureFlagKey =
  | 'editor.contextMenu'
  | 'editor.aiMenu'
  | 'editor.selectionBar'
  | 'editor.perfDecorations'
  | 'editor.linkage'
  // M-Ed-5 T01：多页签编辑（默认关闭，D08 关时行为与单页签一致）
  | 'editor.multiTab'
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
  // M3c-6 T08：读者信息差（默认关闭，按作者开启；关闭时作品级「信息差」视图与编辑器侧栏不渲染）
  | 'plot.infoGap'
  // M3c-6 T12：因果链体检（默认关闭；关闭时「因果」面板不渲染，API 404 优雅降级）
  | 'plot.causal'
  // M3c-6 T16：角色弧光（默认关闭；关闭时角色面板「弧光」页签与成长事件阶段下拉不渲染）
  | 'character.arc'
  // M3c-6 T19：节拍模板落树（默认关闭；关闭时剧情侧栏「模板」页签不渲染）
  | 'plot.template'
  // M3c-6 T23：读者反馈闭环（默认关闭；关闭时作品级「反馈」页签、编辑器侧栏与节点反查不渲染）
  | 'reader.feedback'
  // W17 T06：树可观测性（默认关闭；关闭时「体检」面板与节点状态切换不渲染，API 404 优雅降级）
  | 'plot.health'
  // W17 T08：节点起草本章（默认关闭；关闭时节点检查器「起草本章」不渲染，API 404 优雅降级；后端切片待承接）
  | 'plot.nodeDraft'
  // W18 T04-T05：知识库列表可扫读（默认关闭；关闭时不渲染 preview/状态簇与密度切换，保持旧卡片）
  | 'knowledge.preview'
  // M3c-12 T01：命令面板（默认关闭；关闭时不监听 Ctrl/Cmd+K 与备用键、不渲染入口，右键/浮条保持旧行为）
  | 'palette.enabled'
  // M3c-14 T01/T02：选区语义化（默认关闭；关闭时不计算分类、不插推荐项，菜单与 M-Ed-1/2 现状一致）
  | 'selection.semantic'
  // M3c-14 T03/T04：实体联动（默认关闭；关闭时不建实体索引、不追加角色/知识动作）
  | 'selection.entities'
  // M3c-14 T05：粒度扩展（默认关闭；关闭时不注册段落/章节/剧情节点命令组）
  | 'selection.granularity'
  // M3c-14 T06：可发现性与信任（默认关闭；关闭时不弹首次提示、不标耗时档位、不显示空搜索提示）
  | 'selection.discover'
  // M-Ed-6 T06：正文批注与知识引用（默认关闭；关闭时不建边注点装饰、不请求批注聚合）
  | 'editor.annotationLayer';

/** 默认值（技术方案 §六）：contextMenu 开、aiMenu 关、selectionBar 关、perfDecorations 开、linkage 开、multiTab 关、knowledge-tag-v2 关、knowledge-injection 关、knowledge-refs 关 */
export const DEFAULT_FEATURE_FLAGS: Record<FeatureFlagKey, boolean> = {
  'editor.contextMenu': true,
  'editor.aiMenu': false,
  'editor.selectionBar': false,
  'editor.perfDecorations': true,
  'editor.linkage': true,
  'editor.multiTab': false,
  'knowledge-tag-v2': false,
  'knowledge-injection': false,
  'knowledge-refs': false,
  'knowledge.recommend': false,
  'plot.hooks': false,
  'plot.infoGap': false,
  'plot.causal': false,
  'character.arc': false,
  'plot.template': false,
  'reader.feedback': false,
  'plot.health': false,
  'plot.nodeDraft': false,
  'knowledge.preview': false,
  'palette.enabled': false,
  // M3c-14：选区强化四切片默认全关（G1–G4 逐片开启，关闭即回 M-Ed-1/2 现状）
  'selection.semantic': false,
  'selection.entities': false,
  'selection.granularity': false,
  'selection.discover': false,
  // M-Ed-6：正文批注与知识引用默认关；关闭即完全回滚（不建插件、不请求接口，数据保留 D17）
  'editor.annotationLayer': false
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

/** 读取单个开关；storage 缺省用 localStorage（jsdom 有，Node 用 setup 兜底） */
export function readFeatureFlag(key: FeatureFlagKey, storage?: FlagStorage): boolean {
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
    'knowledge-tag-v2': readFeatureFlag('knowledge-tag-v2', storage),
    'knowledge-injection': readFeatureFlag('knowledge-injection', storage),
    'knowledge-refs': readFeatureFlag('knowledge-refs', storage),
    'knowledge.recommend': readFeatureFlag('knowledge.recommend', storage),
    'plot.hooks': readFeatureFlag('plot.hooks', storage),
    'plot.infoGap': readFeatureFlag('plot.infoGap', storage),
    'plot.causal': readFeatureFlag('plot.causal', storage),
    'character.arc': readFeatureFlag('character.arc', storage),
    'plot.template': readFeatureFlag('plot.template', storage),
    'reader.feedback': readFeatureFlag('reader.feedback', storage),
    'plot.health': readFeatureFlag('plot.health', storage),
    'plot.nodeDraft': readFeatureFlag('plot.nodeDraft', storage),
    'knowledge.preview': readFeatureFlag('knowledge.preview', storage),
    'palette.enabled': readFeatureFlag('palette.enabled', storage),
    'selection.semantic': readFeatureFlag('selection.semantic', storage),
    'selection.entities': readFeatureFlag('selection.entities', storage),
    'selection.granularity': readFeatureFlag('selection.granularity', storage),
    'selection.discover': readFeatureFlag('selection.discover', storage),
    'editor.annotationLayer': readFeatureFlag('editor.annotationLayer', storage)
  };
}
