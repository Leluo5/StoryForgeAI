import type { CommentAnchor, SelectionRewriteMode } from '@storyforge/contracts';
// EditorView 仅作类型引用（import type 编译期擦除），不引入 ProseMirror 运行时实现，仍保证可单测。
import type { EditorView } from 'prosemirror-view';
// UndoToken 同样仅作类型引用（§3.13 撤销条）；运行时实现由 undo/undo-bar.ts 提供。
import type { UndoToken } from './undo/undo-bar';

// ───────────────────────────── 编辑器前端基础类型（T03） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §1.2/§2.2/§3.5/§3.8 + 技术方案 §五/§六。
// 本文件只定义类型与纯常量，不引用 React / ProseMirror 实现，保证可单测。

/** 选区快照：菜单打开瞬间记录，动作一律基于快照而非实时 selection（细则 §1.2 C8） */
export interface SelectionSnapshot {
  from: number;
  to: number;
  /** 选区原文（无选区时为空字符串） */
  text: string;
  /** 菜单打开时的章节版本；快照失效（版本变化）时动作以 409 结束，不静默降级 */
  baseVersion: number;
}

/** 保存状态（M1 保存控制器只读输入；禁用矩阵优先级 2：conflict / recovering） */
export type SaveState = 'saved' | 'saving' | 'conflict' | 'recovering';

/** 菜单五组（D01 菜单五组结构）：顺序即渲染顺序（细则 §3.8 AI 组插入在注释与知识之间） */
export type MenuGroupId = 'annotate' | 'ai' | 'knowledge' | 'edit' | 'export';

/** 选区是否塌陷（无选区） */
export type SelectionPresence = 'empty' | 'short' | 'normal';

// ───────────────────────── M3c-14 选区强化（T01–T06） ─────────────────────────
// 真源：M3c-14 02-技术方案 §三–§七。

/** 选区语义类型（五类，02 §3.2 判定顺序） */
export type SelectionKind = 'dialogue' | 'description' | 'character-name' | 'setting-term' | 'cross-block';

/** 命令/菜单粒度（T05：段落 / 章节 / 剧情节点同源注册表） */
export type EditorGranularity = 'paragraph' | 'chapter' | 'node';

/** 耗时档位（T06：短 <5s、中 5–20s、长 >20s） */
export type DurationTier = 'short' | 'medium' | 'long';

/** 加入本轮生成的实体（M3c-14 T03：复用 M-Ed-2 注入包通道，不新建通道） */
export interface EntityGenerationItem {
  id: string;
  kind: 'character' | 'setting';
  name: string;
}

/** 实体命中（T03）：名字/别名/前缀三级匹配，置信度 <0.7 不展示动作 */
export interface EntityMatch {
  id: string;
  kind: 'character' | 'setting';
  /** 命中名（角色名 / 知识标题） */
  name: string;
  /** 身份等副标题，菜单展示「名字 · 身份」 */
  subtitle?: string;
  /** 0–1；精确名 0.95 / 别名 0.85 / 前缀 0.75 */
  confidence: number;
  matchedBy: 'exact' | 'alias' | 'prefix';
}

/**
 * 选区元数据（T02）：菜单打开瞬间算好，随命令上下文冻结（C8 快照一致）。
 * 分类/匹配均为纯函数；开关关闭时不生成该对象（菜单回到 M-Ed-1/2 现状）。
 */
export interface SelectionMetadata {
  kind: SelectionKind | null;
  /** 分类置信度 0–1；`kind` 为 null 时无意义 */
  confidence: number;
  /** 实体命中（按置信度降序，同名候选按身份排序由 T04 处理） */
  entities: readonly EntityMatch[];
  /** 本次要插入的推荐命令 id（已按类型映射与去重，每组 ≤2） */
  recommendations: readonly CommandId[];
}

/** AI 组命令 mode（复用契约；`continue` 为续写） */
export type AiCommandMode = SelectionRewriteMode;

/** 命令 id 联合：D12 三入口（右键/浮条/命令面板）共用同一 id 集合 */
export type CommandId =
  // 注释组（T09）
  | 'comment.add'
  | 'todo.add'
  // AI 组（T23，M-Ed-1 由 flag 控制整组不渲染）
  | 'ai.continue'
  | 'ai.polish'
  | 'ai.expand'
  | 'ai.condense'
  | 'ai.rewrite'
  // 知识与角色组（T10）
  | 'knowledge.reference'
  | 'knowledge.search'
  | 'knowledge.recommend'
  | 'character.insert'
  | 'character.mark'
  // 剧情锚点组（T15，M3c-4：无剧情树时整组命令不渲染）
  | 'plot.anchor'
  | 'plot.refs'
  // M3c-14 T02 语义推荐（只在 `selection.semantic` 开启且命中类型时出现，标「推荐」）
  | 'selection.tone'
  | 'selection.subtext'
  | 'selection.senses'
  | 'selection.tighten'
  | 'selection.splitBlocks'
  | 'selection.mergeBlocks'
  // M3c-14 T03/T04 实体联动（只在 `selection.entities` 开启且命中实体时出现）
  | 'character.openCard'
  | 'character.relations'
  | 'character.notThis'
  | 'knowledge.lookup'
  | 'knowledge.useInGeneration'
  // 编辑组（T10）
  | 'edit.cut'
  | 'edit.copy'
  | 'edit.paste'
  | 'edit.bold'
  | 'edit.italic'
  | 'edit.clearFormat'
  // 导出组（T10）
  | 'export.copyMarkdown';

/** 命令参数（结果前置 D25）：记忆键 `editor.cmdParams.<commandId>`，按作者全局 */
export interface CommandParams {
  /** 润色/改写语气 */
  tone?: 'concise' | 'webnovel' | 'literary';
  /** 扩写/缩写倍数（0.3–2.5） */
  ratio?: number;
}

/**
 * 参数子菜单选项（T23 + §3.13 结果前置）：
 * 子项 id 由父命令 id + key 运行时拼出，执行时以 parentId 回查父命令。
 */
export interface ParamOption {
  /** 唯一后缀（拼进子项 id，保证同层 React key 不重复） */
  key: string;
  /** 子项展示文案（1.5× / 更网文 / 恢复默认） */
  label: string;
  /** 选中后生效并写入记忆的参数；空对象表示「恢复默认」 */
  param: CommandParams;
  /** 实际执行的父命令（缺省同父命令；扩写的 0.6× 仍归 ai.expand，由命令内部改 mode） */
  target?: CommandId;
  /** 是否为当前默认项（勾选展示）；入参为全部记忆参数 */
  isDefault?: (params: Partial<Record<CommandId, CommandParams>>) => boolean;
}

/**
 * 选区 AI 任务发起入参（T23）：命令层采集快照与上下文窗口后交由宿主转交 T24。
 * 正文不随请求携带（服务端以 chapter_id 读权威正文），此处只用于本地发起与降级提示。
 */
export interface AiSelectionTaskInput {
  mode: AiCommandMode;
  from: number;
  to: number;
  selectionText: string;
  baseVersion: number;
  windowBefore?: string;
  windowAfter?: string;
  tone?: CommandParams['tone'];
  ratio?: number;
  candidates: number;
  clientRequestId: string;
}

/** 能力探测输入：when 依赖的上下文（细则 §3.5 禁用矩阵） */
export interface EditorCommandContext {
  /** 菜单打开瞬间的快照（C8 快照一致） */
  snapshot: SelectionSnapshot;
  /** 只读标签页（无写权）——优先级 1 */
  readonly: boolean;
  /** 保存状态 = conflict / recovering ——优先级 2 */
  saveState: SaveState;
  /** 同章节 AI 任务进行中 ——优先级 3 */
  aiTaskRunning: boolean;
  /** 能力未就绪（知识库/推荐/roleMarks）——优先级 6，能力缺失不渲染（C7） */
  capabilities: {
    knowledge: boolean;
    recommend: boolean;
    roleMarks: boolean;
    aiMenu: boolean;
  };
  /** 记忆参数（结果前置 D25），打开时按 `editor.cmdParams` 读取 */
  params: Partial<Record<CommandId, CommandParams>>;
  /**
   * 宿主依赖（T09 命令接入真实后端所需）。菜单打开时由宿主注入；纯同步，不触发渲染。
   * 可选以兼容既有调用方（buildCommandContext 未注入 host 时为空）；annotate 命令需宿主，
   * 未注入时命令以提示结束（不静默降级）。
   */
  host?: EditorCommandHost;
  /**
   * 选区元数据（M3c-14 T02）：仅在 `selection.semantic` / `selection.entities` 开启时注入；
   * 缺省时推荐命令一律 hidden（菜单与 M-Ed-1/2 现状一致，SEL-04）。
   */
  selection?: SelectionMetadata;
  /**
   * 当前粒度（M3c-14 T05）：正文右键为 paragraph；章节树/剧情节点宿主传各自粒度。
   * 仅 `selection.granularity` 开启时由粒度宿主注入，编辑器普通菜单不传。
   */
  granularity?: EditorGranularity;
  /**
   * 本次执行的实体 id（M3c-14 T04）：同名多候选时由菜单项携带，命令据此确定要打开/纠正的对象。
   * 缺省取 `selection.entities[0]`。
   */
  activeEntityId?: string;
}

/** 剪贴板适配器（T10 编辑组：§3.7 剪切/复制/粘贴/复制 Markdown 走原生剪贴板） */
export interface ClipboardLike {
  writeText(text: string): Promise<void>;
  readText(): Promise<string>;
}

/**
 * 命令宿主依赖（T09）：命令执行时访问编辑器实例与宿主服务。
 * - view：ProseMirror 编辑器视图（锚点采集、坐标定位、选区恢复）
 * - workId / chapterId：当前章节归属（createComment / createTodo 必填）
 * - openCommentComposer：打开评论输入浮层（§3.7 添加评论）
 * - showToast：轻量 Toast（§3.7 添加待办反馈）
 * - clipboard：原生剪贴板适配器（T10 编辑组 / 导出组）
 * - onPasteProgress：分片粘贴进度回报（§3.7 超大粘贴 > 100KB 显示进度）
 * 宿主在菜单打开时一次性注入（C8 快照一致），菜单存活期间不随编辑器状态变化。
 */
export interface EditorCommandHost {
  /** ProseMirror 编辑器视图（锚点采集用；菜单打开时已就绪） */
  view: EditorView;
  /** 当前作品 id（createComment/createTodo 路径参数） */
  workId: string;
  /** 当前章节 id（createComment 路径参数；todo 可选归属） */
  chapterId: string;
  /** 打开评论输入浮层：锚定快照 + baseVersion（§3.7 添加评论；提交失败保留草稿由浮层自身保证） */
  openCommentComposer(payload: CommentComposerPayload): void;
  /** 轻量 Toast（§3.7 添加待办：成功「已添加待办」+可撤销；失败提示） */
  showToast(message: string, options?: ToastOptions): void;
  /** 原生剪贴板（T10：写失败时命令层回退纯文本 + 提示） */
  clipboard: ClipboardLike;
  /** 分片粘贴进度（§3.7 超大粘贴显示进度，不阻塞输入）；未接线时为 undefined */
  onPasteProgress?: ((done: number, total: number) => void) | undefined;
  /**
   * 撤销条（§3.13 + D26 + TC-ED-MENU-10）：写类命令执行成功后调用，3s 内可还原。
   * 可选以兼容既有调用方/测试宿主；命令层检测存在才调用（否则保持原 Toast 行为）。
   * AI 接受（selection-rewrite / 内联接受）走版本回滚，不产生撤销条（D26 排除项）。
   */
  showUndoBar?: ((token: UndoToken) => void) | undefined;
  /**
   * 发起选区 AI 任务（T23，D13 前置）：返回 true 表示已受理；false / 抛错表示失败。
   * 未接线时命令提示「AI 生成暂未就绪」，不静默降级。候选消费与预览由 T24/T25 接管。
   */
  startAiTask?: ((input: AiSelectionTaskInput) => boolean | Promise<boolean>) | undefined;
  /**
   * 剧情树可用（M3c-4 T15）：无剧情树时「关联到剧情节点」「查看所属剧情节点」不渲染（D22）。
   * 由宿主在打开菜单前探测并注入；未注入按不可用处理。
   */
  plotAnchorAvailable?: boolean | undefined;
  /** 关联到剧情节点：打开剧情节点选择浮层（T15） */
  openPlotAnchorComposer?: ((payload: PlotAnchorSelectionPayload) => void) | undefined;
  /** 查看所属剧情节点：打开段落反查浮层（T15 / D21） */
  openPlotNodeRefs?: ((payload: PlotNodeRefsSelectionPayload) => void) | undefined;
  /** M3c-14 T04：右栏角色卡就地展开（缺省时命令提示未就绪，不静默降级） */
  openCharacterCard?: ((characterId: string, tab?: 'dossier' | 'relations') => void) | undefined;
  /** M3c-14 T03：打开知识条目（缺省时提示） */
  openKnowledgeEntry?: ((entryId: string) => void) | undefined;
  /** M3c-14 T03：加入本轮生成（缺省时提示） */
  addEntityToGeneration?: ((item: EntityGenerationItem) => void) | undefined;
}

/** 剧情锚点命令负载：选区所在章节与段落 pid（T15） */
export interface PlotAnchorSelectionPayload {
  chapterId: string;
  paragraphPid: string;
  excerpt: string;
}

/** 段落反查命令负载（T15） */
export interface PlotNodeRefsSelectionPayload {
  chapterId: string;
  paragraphPid: string;
}

/** 评论输入浮层负载（§3.7 添加评论：锚定快照与 baseVersion） */
export interface CommentComposerPayload {
  /** 菜单打开瞬间的快照（C8 快照一致） */
  snapshot: SelectionSnapshot;
  /** 采集的锚点（选区末端/光标；无选区按空锚点策略 §3.2） */
  anchor: CommentAnchor;
  /** 锚点定位坐标（选区末端 view.coordsAtPos(to)，无选区取光标） */
  coords: { top: number; bottom: number; left: number; right: number };
}

/** Toast 选项（§3.13 撤销条与 Toast 互斥；此处仅需基础可撤销） */
export interface ToastOptions {
  /** 可撤销时长 ms（默认 3000；§3.7 添加待办可撤销 3s） */
  durationMs?: number;
  /** 撤销回调（§3.13 撤销条；此处为轻量扩展） */
  onUndo?: (() => void) | undefined;
}

/** 能力探测结果：disabled 带原因（可读），hidden 表示不渲染（C7 隐藏优于禁用） */
export interface CommandAvailability {
  available: boolean;
  /** hidden：能力缺失，不渲染该项 */
  hidden?: boolean;
  /** disabled 原因（aria-describedby / title 指向） */
  reason?: string;
}

/** 命令定义（注册表条目） */
export interface EditorCommand {
  id: CommandId;
  /** 菜单标签；结果前置命中记忆时带上参数（如「润色（更网文）」） */
  label: string;
  /** 快捷键提示（展示用） */
  shortcut?: string;
  /** 所属组（D01 五组结构） */
  group: MenuGroupId;
  /** 能力探测：返回可用/隐藏/禁用原因；缺省为可用 */
  when?: (ctx: EditorCommandContext) => CommandAvailability;
  /** 执行（同步类）：返回 true 表示已消费；false 表示未执行（留给调用方提示） */
  run: (ctx: EditorCommandContext) => boolean | Promise<boolean>;
  /** 搜索别名（菜单内搜索 D27：标签、别名、快捷键字母匹配） */
  aliases?: readonly string[];
  /** 参数子菜单选项（T23 + §3.13）：提供时构建二级菜单，选中即写回记忆 */
  paramOptions?: readonly ParamOption[];
  /** 结果前置自定义标签（默认用 formatParamLabel；扩写/缩写共用一个父项时需要） */
  labelWithParams?: (params: Partial<Record<CommandId, CommandParams>>) => string;
  /** M3c-14 T02：推荐命令（仅命中语义/实体时出现，菜单标「推荐」） */
  recommended?: boolean;
  /** M3c-14 T03：动态标签（同名实体带「名字 · 身份」时由命令按上下文生成） */
  labelFor?: (ctx: EditorCommandContext) => string;
  /** M3c-14 T03：副标题（名字 · 身份），渲染在标签下方 */
  subtitleFor?: (ctx: EditorCommandContext) => string | undefined;
  /** M3c-14 T05：命令所属粒度；缺省为 paragraph（正文右键） */
  granularity?: EditorGranularity;
  /** M3c-14 T06：耗时档位（AI 动作标注短/中/长；无历史时按命令默认档） */
  durationTier?: DurationTier;
}

/** 菜单项渲染模型（useEditorCommands 产物；§2.2 MenuItem） */
export interface MenuItemModel {
  id: CommandId;
  label: string;
  shortcut?: string;
  /** 子菜单项（二级，最多 1 层） */
  children?: readonly MenuItemModel[];
  /** 可用：可聚焦可执行 */
  available: boolean;
  /** 隐藏：能力缺失，不渲染（C7） */
  hidden: boolean;
  /** 禁用原因（可用为 false 且非 hidden 时给出） */
  reason?: string;
  /** 子菜单当前默认值（结果前置 D25） */
  defaultParam?: string;
  /** 参数子项：实际执行的父命令 id（子项 id 只作唯一键） */
  parentId?: CommandId;
  /** 参数子项：选中后生效并记忆的参数；空对象表示恢复默认 */
  param?: CommandParams;
  /** 参数子项：是否为当前默认项（子菜单勾选） */
  checked?: boolean;
  /** M3c-14 T02：推荐项（菜单右上角标「推荐」） */
  recommended?: boolean;
  /** M3c-14 T03：副标题（「名字 · 身份」） */
  subtitle?: string;
  /** M3c-14 T06：耗时档位提示（「约 5–20 秒」） */
  durationHint?: string;
  /** M3c-14 T04：实体动作携带的实体 id（同名候选菜单项各自携带） */
  entityId?: string;
}

/** 菜单组（§2.2 MenuGroup） */
export interface MenuGroupModel {
  id: MenuGroupId;
  label: string;
  items: readonly MenuItemModel[];
}

/** 菜单内搜索状态（D27） */
export interface MenuSearchState {
  active: boolean;
  query: string;
}

/**
 * 菜单关闭原因（§3.4 关闭矩阵）。
 * 宿主据此决定是否归还焦点：仅 `esc` / 执行动作归还；点击外、blur、滚动、Tab 不归还。
 */
export type MenuCloseReason = 'esc' | 'tab' | 'outside' | 'blur' | 'scroll' | 'resize';

/** 纯常量：五组菜单顺序（细则 §3.8 AI 组位于注释与知识之间） */
export const MENU_GROUP_ORDER: readonly MenuGroupId[] = ['annotate', 'ai', 'knowledge', 'edit', 'export'];

/** 纯常量：AI 组命令 mode 到默认参数的映射（结果前置 D25 记忆） */
export const AI_MODE_DEFAULTS: Record<AiCommandMode, CommandParams> = {
  continue: {},
  polish: { tone: 'webnovel' },
  expand: { ratio: 2 },
  condense: { ratio: 0.5 },
  rewrite: { tone: 'literary' },
};

/** 纯函数：按选区长度判定无/短/正常（禁用矩阵优先级 4：选区 < 4 字符） */
export function selectionPresence(snapshot: Pick<SelectionSnapshot, 'from' | 'to' | 'text'>): SelectionPresence {
  const length = snapshot.to - snapshot.from;
  if (length <= 0) return 'empty';
  return length < 4 ? 'short' : 'normal';
}

/** 纯函数：命令是否可执行（禁用矩阵：只读/冲突/生成中/短选区） */
export function resolveAvailability(
  ctx: EditorCommandContext,
  when?: EditorCommand['when']
): CommandAvailability {
  if (when) return when(ctx);
  return { available: true };
}
