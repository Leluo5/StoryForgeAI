import type { CommentAnchor, SelectionCost, SelectionRecommendation, SelectionRewriteMode } from '@storyforge/contracts';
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
  // W22 语义化推荐动作（只在语义命中时插入，不重排主组）
  | 'ai.tone'
  | 'ai.subtext'
  | 'ai.sensory'
  | 'ai.tighten'
  | 'ai.pace'
  // 知识与角色组（T10）
  | 'knowledge.reference'
  | 'knowledge.search'
  | 'knowledge.recommend'
  | 'knowledge.lookup'
  | 'knowledge.inject'
  | 'character.insert'
  | 'character.mark'
  | 'character.card'
  | 'character.relations'
  // 剧情锚点组（T15，M3c-4：无剧情树时整组命令不渲染）
  | 'plot.anchor'
  | 'plot.refs'
  // 编辑组（T10）
  | 'edit.cut'
  | 'edit.copy'
  | 'edit.paste'
  | 'edit.bold'
  | 'edit.italic'
  | 'edit.clearFormat'
  // W22 语义化推荐动作（跨段：本地非 AI 局部替换）
  | 'edit.splitParagraph'
  | 'edit.mergeParagraphs'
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
   * W22 语义/实体推荐（本地规则产物，菜单打开时算一次）：
   * 未开启或未命中时为 undefined，推荐命令据此 hidden；主组动作不受影响。
   */
  recommendation?: SelectionRecommendation | undefined;
  /** W22 实体索引快照（推荐动作的「名字 · 身份」与子菜单候选来源） */
  selectionEntities?: {
    characters: readonly import('@storyforge/contracts').SelectionCharacterEntry[];
    knowledge: readonly import('@storyforge/contracts').SelectionKnowledgeEntry[];
  } | undefined;
  /** W22 实体子菜单选中的目标 id（同名角色纠正 / 多个设定候选） */
  entityId?: string | undefined;
  /**
   * 宿主依赖（T09 命令接入真实后端所需）。菜单打开时由宿主注入；纯同步，不触发渲染。
   * 可选以兼容既有调用方（buildCommandContext 未注入 host 时为空）；annotate 命令需宿主，
   * 未注入时命令以提示结束（不静默降级）。
   */
  host?: EditorCommandHost;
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
  /**
   * W22 实体联动（P1）：打开右栏角色卡 / 查关系 / 查看设定 / 加入本轮生成。
   * 未接线时对应命令 hidden（能力缺失不渲染，C7），不静默降级。
   */
  openCharacterCard?: ((payload: EntitySelectionPayload) => void) | undefined;
  openCharacterRelations?: ((payload: EntitySelectionPayload) => void) | undefined;
  openKnowledgeEntry?: ((payload: EntitySelectionPayload) => void) | undefined;
  addKnowledgeToGeneration?: ((payload: EntitySelectionPayload) => void) | undefined;
}

/** W22 实体动作负载：目标 id + 同名候选（供「不是这个角色」纠正） */
export interface EntitySelectionPayload {
  id: string;
  /** 候选列表（第一个为当前选中），同名角色按「名字 · 身份」展示 */
  candidates: ReadonlyArray<{ id: string; label: string }>;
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
  /** W22 动态标签（实体名 · 身份）：优先于 label/labelWithParams */
  labelFor?: (ctx: EditorCommandContext) => string;
  /** W22 预计耗时三档（界面只显示短/中/长，不暴露秒数） */
  cost?: SelectionCost;
  /** W22 语义/实体推荐项：命中时插入对应组首位，并显示「推荐」标记 */
  recommended?: boolean;
  /** W22 动态子菜单（同名角色纠正 / 多个设定候选）；子项执行父命令并携带 entityId */
  childItems?: (ctx: EditorCommandContext) => readonly MenuItemModel[];
}

/**
 * W22 实体子菜单「搜索优先」候选（D-2=C）：
 * 来源为已下发的全量角色索引，只在前端本地过滤，不进契约。
 */
export interface EntitySearchOption {
  /** 实体 id（选中后作为 entityId 交给父命令） */
  id: string;
  /** 展示文案（名字 · 身份） */
  label: string;
  /** 本地过滤文本：名字 / 别名 / 身份（不区分大小写的包含匹配） */
  keywords: readonly string[];
}

/**
 * W22 实体子菜单「搜索优先」（D-2=C）：
 * 子菜单首项「搜索角色…」进入后，用全量索引在菜单内本地过滤。
 */
export interface EntitySearchModel {
  /** 搜索框可访问名称（读屏播报用） */
  label: string;
  /** 无命中时的空态文案 */
  emptyLabel: string;
  /** 选中候选时执行的父命令（以 entityId 携带目标） */
  parentId: CommandId;
  /** 全量候选（≤ 角色索引条数；推荐候选仍只保留 ≤5 条） */
  options: readonly EntitySearchOption[];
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
  /** W22 预计耗时三档（短/中/长） */
  cost?: SelectionCost;
  /** W22 推荐动作（插入组首位 + 「推荐」标记） */
  recommended?: boolean;
  /** W22 实体子菜单项：执行父命令时携带的目标 id */
  entityId?: string;
  /**
   * W22 实体子菜单「搜索优先」：存在时该项不执行命令，
   * 而是在菜单内展开本地过滤面板（D-2=C）。
   */
  search?: EntitySearchModel;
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
