import type { Node } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import { DEFAULT_FEATURE_SETTING_VALUES, getRuntimeFeatureNumber } from '../../settings/runtime';
import {
  selectionPresence,
  type AiCommandMode,
  type AiSelectionTaskInput,
  type CommandAvailability,
  type CommandId,
  type CommandParams,
  type EditorCommand,
  type EditorCommandContext,
  type ParamOption,
} from '../types';
import { createRequestId } from '../lib/request-id';
import { isRecommendedCommand } from '../selection/recommendations';
import { formatParamLabel } from './params';

// ───────────────────────────── AI 组命令（T23，M-Ed-2） ─────────────────────────────
// 真源：M-Ed-2 接口与时序 §一（四项动作语义）+ M-Ed-1 交互细则 §3.5/§3.7/§3.13。
// 边界：
// - 命令层只采集快照与上下文窗口，经 host.startAiTask 交给 T24 的 useSelectionTask；
// - 不写 doc、不消费候选（D13：接受前正文零变化）；候选预览由 T25 负责；
// - 参数子菜单选中即写回记忆（由菜单宿主统一落盘），打开时勾选当前默认值。

/** 动作中文名（Toast 与标签共用） */
export const AI_MODE_LABELS: Record<AiCommandMode, string> = {
  continue: '续写',
  polish: '润色',
  expand: '扩写',
  condense: '缩写',
  rewrite: '改写',
};

/** 扩写/缩写共用父项的中性标签（§4.1「AI 扩写 / 缩写…」） */
export const EXPAND_NEUTRAL_LABEL = '扩写 / 缩写…';

/**
 * 单次选区上限：取功能设置 writing.selection_max_chars 的运行时生效值
 * （W28 P1 已接线，逐作者可调；未加载时回落注册表默认 4000）。
 */
export const MAX_SELECTION_CHARS = DEFAULT_FEATURE_SETTING_VALUES['writing.selection_max_chars'] as number;

/** 当前生效的选区上限（面板保存后即时生效，不需要刷新） */
export function getMaxSelectionChars(): number {
  return getRuntimeFeatureNumber('writing.selection_max_chars', MAX_SELECTION_CHARS);
}

/** 上下文窗口上限（接口与时序 §一：前后各 ≤ 2000 字） */
const MAX_WINDOW_CHARS = 2000;

/** 默认候选数（T23 只发起单候选；多候选由预览「再生成/换一批」扩展） */
const DEFAULT_CANDIDATES = 1;

// ───────────────────────────── 可用性（§3.5 禁用矩阵） ─────────────────────────────

/** 公共前置：能力开关 → 只读 → 冲突/恢复中 → 同章节任务生成中（按优先级短路） */
function baseAvailability(ctx: EditorCommandContext): CommandAvailability | null {
  if (!ctx.capabilities.aiMenu) return { available: false, hidden: true };
  if (ctx.readonly) return { available: false, reason: '当前标签只读' };
  if (ctx.saveState === 'conflict' || ctx.saveState === 'recovering') {
    return { available: false, reason: '先解决冲突' };
  }
  if (ctx.aiTaskRunning) return { available: false, reason: '生成中…' };
  return null;
}

/** 续写：无选区也可用（D02 插入点变体） */
export function aiContinueAvailability(ctx: EditorCommandContext): CommandAvailability {
  return baseAvailability(ctx) ?? { available: true };
}

/** 对选区动作：润色/扩写/缩写/改写必须有非空选区，< 4 字符禁用（D02/D05） */
export function aiSelectionAvailability(ctx: EditorCommandContext): CommandAvailability {
  const blocked = baseAvailability(ctx);
  if (blocked) return blocked;
  const presence = selectionPresence(ctx.snapshot);
  if (presence === 'empty') return { available: false, hidden: true };
  if (presence === 'short') return { available: false, reason: '请选择更长的片段' };
  return { available: true };
}

// ───────────────────────────── 参数子菜单（§3.13 结果前置） ─────────────────────────────

const TONES: ReadonlyArray<{ tone: NonNullable<CommandParams['tone']>; label: string }> = [
  { tone: 'concise', label: '更简洁' },
  { tone: 'webnovel', label: '更网文' },
  { tone: 'literary', label: '更文学' },
];

/** 恢复默认：清空该命令的键（宿主据空对象删除记忆） */
const RESET_OPTION: ParamOption = { key: 'reset', label: '恢复默认', param: {} };

/** 语气子菜单（润色/改写）；默认值来源 AI_MODE_DEFAULTS（润色 webnovel / 改写 literary） */
function toneOptions(commandId: CommandId, defaultTone: NonNullable<CommandParams['tone']>): ParamOption[] {
  return [
    ...TONES.map(({ tone, label }) => ({
      key: `tone:${tone}`,
      label,
      param: { tone },
      isDefault: (params: Partial<Record<CommandId, CommandParams>>) =>
        (params[commandId]?.tone ?? defaultTone) === tone,
    })),
    RESET_OPTION,
  ];
}

/** 扩写/缩写共用的倍数子菜单（1.5× / 2× / 0.6×；0.6 由命令内部切换为 condense） */
const RATIO_OPTIONS = [1.5, 2, 0.6] as const;

function ratioOptions(): ParamOption[] {
  return [
    ...RATIO_OPTIONS.map((ratio) => ({
      key: `ratio:${ratio}`,
      label: `${ratio}×`,
      param: { ratio },
      // 默认勾选 2×（AI_MODE_DEFAULTS.expand）；无记忆时 0.6× 不勾选
      isDefault: (params: Partial<Record<CommandId, CommandParams>>) =>
        (params['ai.expand']?.ratio ?? 2) === ratio,
    })),
    RESET_OPTION,
  ];
}

/** 扩写/缩写父项标签：记忆 0.6 时显示「缩写（0.6×）」，其余沿用 formatParamLabel */
export function expandLabel(params: Partial<Record<CommandId, CommandParams>>): string {
  const remembered = params['ai.expand'];
  if (remembered && typeof remembered.ratio === 'number' && remembered.ratio >= 0.3 && remembered.ratio <= 2.5) {
    const effective: CommandId = remembered.ratio < 1 ? 'ai.condense' : 'ai.expand';
    return formatParamLabel(effective, remembered);
  }
  // 记忆参数非法时回落中性标签（§3.13）
  return EXPAND_NEUTRAL_LABEL;
}

// ───────────────────────────── 上下文窗口采集 ─────────────────────────────

function blockText(node: Node): string {
  return node.textBetween(0, node.content.size, '\n', '\n');
}

/**
 * 采集选区前后各一个顶层块作为上下文窗口（§一：润色/扩写/缩写/改写 前 1 段 + 后 1 段）。
 * 越界或结构异常时返回空，不阻塞发起（服务端仍会按权威正文重建上下文）。
 */
export function collectContextWindows(
  view: EditorView,
  from: number,
  to: number
): { before?: string; after?: string } {
  try {
    const doc = view.state.doc;
    const size = doc.content.size;
    const safeFrom = Math.max(0, Math.min(from, size));
    const $from = doc.resolve(safeFrom);
    const index = $from.index(0);
    const beforeNode = index > 0 ? doc.child(index - 1) : null;
    const afterNode = index + 1 < doc.childCount ? doc.child(index + 1) : null;
    const beforeText = beforeNode ? blockText(beforeNode) : '';
    const afterText = afterNode ? blockText(afterNode) : '';
    return {
      ...(beforeText && {
        before: beforeText.length > MAX_WINDOW_CHARS ? beforeText.slice(-MAX_WINDOW_CHARS) : beforeText,
      }),
      ...(afterText && {
        after: afterText.length > MAX_WINDOW_CHARS ? afterText.slice(0, MAX_WINDOW_CHARS) : afterText,
      }),
    };
  } catch {
    return {};
  }
}

// ───────────────────────────── 发起任务 ─────────────────────────────

/**
 * 发起选区 AI 任务（导出便于单测）：
 * - 续写忽略选区，插入点取快照 to；其余必须带选区原文；
 * - 扩写按记忆倍数推导 mode（< 1 视为缩写）；
 * - 超长选区本地拦截（服务端 422 的降级提示）。
 */
export async function runAiCommand(
  ctx: EditorCommandContext,
  requestedMode: AiCommandMode
): Promise<boolean> {
  const { host, snapshot, params } = ctx;
  if (!host) return true;
  if (!host.startAiTask) {
    host.showToast('AI 生成暂未就绪', { durationMs: 0 });
    return true;
  }

  let mode = requestedMode;
  let tone: CommandParams['tone'] | undefined;
  let ratio: number | undefined;
  if (mode === 'polish') {
    tone = params['ai.polish']?.tone ?? 'webnovel';
  } else if (mode === 'rewrite') {
    tone = params['ai.rewrite']?.tone ?? 'literary';
  } else if (mode === 'expand') {
    ratio = params['ai.expand']?.ratio ?? 2;
    if (ratio < 1) mode = 'condense';
  } else if (mode === 'condense') {
    // 浮条直接走缩写时默认 0.6×（与「扩写 / 缩写」子菜单一致）
    ratio = params['ai.condense']?.ratio ?? 0.6;
  }

  const selectionText = mode === 'continue' ? '' : snapshot.text;
  const maxSelectionChars = getMaxSelectionChars();
  if (selectionText.length > maxSelectionChars) {
    host.showToast(`请缩小选区，AI 单次最多 ${maxSelectionChars} 字`, { durationMs: 0 });
    return true;
  }

  const from = mode === 'continue' ? snapshot.to : snapshot.from;
  const to = snapshot.to;
  const windows = collectContextWindows(host.view, from, to);
  const input: AiSelectionTaskInput = {
    mode,
    from,
    to,
    selectionText,
    baseVersion: snapshot.baseVersion,
    ...(windows.before !== undefined && { windowBefore: windows.before }),
    ...(windows.after !== undefined && { windowAfter: windows.after }),
    ...(tone !== undefined && { tone }),
    ...(ratio !== undefined && { ratio }),
    candidates: DEFAULT_CANDIDATES,
    clientRequestId: createRequestId(),
  };

  try {
    const accepted = await host.startAiTask(input);
    if (!accepted) return true;
    host.showToast(`已发起 AI ${AI_MODE_LABELS[mode]}，生成中…`, { durationMs: 3000 });
    return true;
  } catch (cause) {
    host.showToast(cause instanceof Error ? cause.message : 'AI 任务发起失败', { durationMs: 0 });
    return true;
  }
}

// ───────────────────────────── 命令组装 ─────────────────────────────

/**
 * W22 语义推荐动作的可用性：只有分类器判定为推荐项时才出现（不命中整项隐藏），
 * 命中后仍走 AI 选区禁用矩阵（只读/冲突/生成中/短选区）。
 */
function recommendedAiAvailability(id: CommandId) {
  return (ctx: EditorCommandContext): CommandAvailability =>
    isRecommendedCommand(ctx, id) ? aiSelectionAvailability(ctx) : { available: false, hidden: true };
}

/**
 * 创建 AI 组命令（D12 三入口共用）：
 * - ai.continue 续写；ai.polish 润色；ai.expand 扩写/缩写；ai.rewrite 改写；
 * - ai.condense 注册但一级菜单不渲染（倍数由「扩写 / 缩写」子菜单统一选择）；
 * - W22 语义推荐动作（改语气/加潜台词/补五感/收束/提速）只在语义命中时插入，耗时均为「中」。
 */
export function createAiCommands(): EditorCommand[] {
  return [
    {
      id: 'ai.continue',
      label: '续写',
      group: 'ai',
      cost: 'medium',
      when: aiContinueAvailability,
      run: (ctx) => runAiCommand(ctx, 'continue'),
      aliases: ['继续写', '接着写'],
    },
    {
      id: 'ai.polish',
      label: '润色…',
      group: 'ai',
      cost: 'medium',
      when: aiSelectionAvailability,
      run: (ctx) => runAiCommand(ctx, 'polish'),
      paramOptions: toneOptions('ai.polish', 'webnovel'),
      aliases: ['优化文字', '打磨'],
    },
    {
      id: 'ai.expand',
      label: EXPAND_NEUTRAL_LABEL,
      group: 'ai',
      cost: 'medium',
      when: aiSelectionAvailability,
      run: (ctx) => runAiCommand(ctx, 'expand'),
      paramOptions: ratioOptions(),
      labelWithParams: expandLabel,
      aliases: ['扩写', '缩写', '加长', '缩短'],
    },
    {
      id: 'ai.condense',
      label: '缩写…',
      group: 'ai',
      cost: 'medium',
      // 一级菜单不单独出现：0.6× 统一从「扩写 / 缩写」子菜单进入
      when: () => ({ available: false, hidden: true }),
      run: (ctx) => runAiCommand(ctx, 'condense'),
    },
    {
      id: 'ai.rewrite',
      label: '改写…',
      group: 'ai',
      cost: 'medium',
      when: aiSelectionAvailability,
      run: (ctx) => runAiCommand(ctx, 'rewrite'),
      paramOptions: toneOptions('ai.rewrite', 'literary'),
      aliases: ['重写', '换个说法'],
    },
    // ── W22 语义推荐动作（对话/描写）：未命中语义时整项不渲染 ──
    {
      id: 'ai.tone',
      label: '改语气',
      group: 'ai',
      cost: 'medium',
      recommended: true,
      when: recommendedAiAvailability('ai.tone'),
      run: (ctx) => runAiCommand(ctx, 'polish'),
      aliases: ['调整语气'],
    },
    {
      id: 'ai.subtext',
      label: '加潜台词',
      group: 'ai',
      cost: 'medium',
      recommended: true,
      when: recommendedAiAvailability('ai.subtext'),
      run: (ctx) => runAiCommand(ctx, 'rewrite'),
      aliases: ['潜台词', '话里有话'],
    },
    {
      id: 'ai.sensory',
      label: '补五感',
      group: 'ai',
      cost: 'medium',
      recommended: true,
      when: recommendedAiAvailability('ai.sensory'),
      run: (ctx) => runAiCommand(ctx, 'expand'),
      aliases: ['五感', '感官细节'],
    },
    {
      id: 'ai.tighten',
      label: '收束',
      group: 'ai',
      cost: 'medium',
      recommended: true,
      when: recommendedAiAvailability('ai.tighten'),
      run: (ctx) => runAiCommand(ctx, 'condense'),
      aliases: ['收紧', '精简'],
    },
    {
      id: 'ai.pace',
      label: '提速',
      group: 'ai',
      cost: 'medium',
      recommended: true,
      when: recommendedAiAvailability('ai.pace'),
      run: (ctx) => runAiCommand(ctx, 'condense'),
      aliases: ['加快节奏'],
    },
  ];
}

/** 默认命令实例（注册表组装用） */
export const aiCommands: readonly EditorCommand[] = createAiCommands();
