import type { CommandId, CommandParams } from '../types';

// ───────────────────────────── 参数记忆（T05，结果前置 D25） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.13「结果前置」——记忆键 `editor.cmdParams.<commandId>`，
// 按作者全局，不按作品隔离；命中记忆时标签带上参数，未命中显示中性标签。

export const PARAMS_STORAGE_PREFIX = 'editor.cmdParams.';

export interface ParamStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 中性标签（未命中记忆时显示） */
export const NEUTRAL_LABEL: Record<CommandId, string> = {
  'comment.add': '添加评论',
  'todo.add': '添加待办',
  'ai.continue': '续写',
  'ai.polish': '润色…',
  'ai.expand': '扩写…',
  'ai.condense': '缩写…',
  'ai.rewrite': '改写…',
  'knowledge.reference': '引用到知识库',
  'knowledge.search': '搜索知识库',
  'knowledge.recommend': '相关推荐',
  'character.insert': '插入角色名',
  'character.mark': '标记角色出场',
  'plot.anchor': '关联到剧情节点',
  'plot.refs': '查看所属剧情节点',
  'edit.cut': '剪切',
  'edit.copy': '复制',
  'edit.paste': '粘贴',
  'edit.bold': '加粗',
  'edit.italic': '斜体',
  'edit.clearFormat': '清除格式',
  'export.copyMarkdown': '复制为 Markdown',
  // M3c-14：语义推荐与实体动作（中性标签与命令 label 一致）
  'selection.tone': '改语气',
  'selection.subtext': '加潜台词',
  'selection.senses': '补五感',
  'selection.tighten': '收束文字',
  'selection.splitBlocks': '拆分段落',
  'selection.mergeBlocks': '合并段落',
  'character.openCard': '打开角色卡',
  'character.relations': '查关系',
  'character.notThis': '不是这个角色',
  'knowledge.lookup': '查设定',
  'knowledge.useInGeneration': '加入本轮生成',
};

/** tone 展示名（结果前置标签） */
const TONE_LABELS: Record<NonNullable<CommandParams['tone']>, string> = {
  concise: '精炼',
  webnovel: '更网文',
  literary: '更文学',
};

/** ratio 展示（结果前置标签：`2×` / `0.5×`） */
function ratioLabel(ratio: number): string {
  return `${ratio}×`;
}

/**
 * 生成参数记忆标签（§3.13：命中记忆时带上参数，如「润色（更网文）」「扩写（2×）」）。
 * 参数非法（如 ratio 越界）时返回中性标签（§3.13「参数非法…渲染中性标签」）。
 */
export function formatParamLabel(commandId: CommandId, params: CommandParams): string {
  const neutral = NEUTRAL_LABEL[commandId] ?? commandId;
  if (commandId === 'ai.polish' && params.tone) {
    return `润色（${TONE_LABELS[params.tone]}）`;
  }
  if ((commandId === 'ai.expand' || commandId === 'ai.condense') && typeof params.ratio === 'number') {
    if (params.ratio < 0.3 || params.ratio > 2.5) return neutral;
    return `${commandId === 'ai.expand' ? '扩写' : '缩写'}（${ratioLabel(params.ratio)}）`;
  }
  if (commandId === 'ai.rewrite' && params.tone) {
    return `改写（${TONE_LABELS[params.tone]}）`;
  }
  return neutral;
}

/** 解析记忆 JSON；非法 JSON 或空返回 null（§3.13 参数非法忽略记忆） */
export function parseParams(raw: string | null): CommandParams | null {
  if (raw == null || raw.trim() === '') return null;
  try {
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as CommandParams;
  } catch {
    return null;
  }
}

/** 读取记忆参数（缺省返回 null） */
export function readCommandParams(commandId: CommandId, storage: ParamStorage): CommandParams | null {
  return parseParams(storage.getItem(`${PARAMS_STORAGE_PREFIX}${commandId}`));
}

/** 写回记忆（§3.13 用户改选后立即写回） */
export function writeCommandParams(commandId: CommandId, params: CommandParams, storage: ParamStorage): void {
  storage.setItem(`${PARAMS_STORAGE_PREFIX}${commandId}`, JSON.stringify(params));
}

/** 清除记忆（「恢复默认」项） */
export function clearCommandParams(commandId: CommandId, storage: ParamStorage): void {
  storage.removeItem(`${PARAMS_STORAGE_PREFIX}${commandId}`);
}

/**
 * 应用一次参数子菜单选择（T23）：空对象表示「恢复默认」，删除记忆；否则立即写回。
 * 由菜单宿主在子项执行前调用，保证「改选后立即写回」（§3.13）。
 */
export function applyParamChoice(commandId: CommandId, params: CommandParams, storage: ParamStorage): void {
  if (Object.keys(params).length === 0) clearCommandParams(commandId, storage);
  else writeCommandParams(commandId, params, storage);
}
