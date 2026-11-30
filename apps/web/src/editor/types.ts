import type { SelectionRewriteMode } from '@storyforge/contracts';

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
  // 知识与角色组（T10）
  | 'knowledge.reference'
  | 'knowledge.search'
  | 'knowledge.recommend'
  | 'character.insert'
  | 'character.mark'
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
