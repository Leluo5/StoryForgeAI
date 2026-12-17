import type {
  CommandId,
  CommandParams,
  EditorCommandContext,
  EditorCommandHost,
  SaveState,
  SelectionMetadata,
  SelectionSnapshot,
} from '../types';
import { readCommandParams, type ParamStorage } from './params';

// ───────────────────────────── 能力上下文构建（T05） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §4.1 —— 菜单打开时记录快照、计算命令树（能力快照，不中途变更）。

export interface BuildContextInput {
  snapshot: SelectionSnapshot;
  readonly: boolean;
  saveState: SaveState;
  aiTaskRunning: boolean;
  capabilities: {
    knowledge: boolean;
    recommend: boolean;
    roleMarks: boolean;
    aiMenu: boolean;
  };
  /** T09 宿主依赖（可省略；省略时 annotate 命令以提示结束，不静默降级） */
  host?: EditorCommandHost;
  /** M3c-14 T02：选区元数据（开关关闭时不传，推荐项一律 hidden） */
  selection?: SelectionMetadata | undefined;
  /** M3c-14 T04：本次执行的实体 id（同名候选由菜单项携带） */
  activeEntityId?: string | undefined;
}

/**
 * 构建能力探测上下文。参数记忆在打开时读取一次（快照），
 * 供 `when` 能力探测与 `formatParamLabel` 结果前置使用（§3.13 D25）。
 */
export function buildCommandContext(input: BuildContextInput, storage?: ParamStorage): EditorCommandContext {
  const params: Partial<Record<CommandId, CommandParams>> = {};
  if (storage) {
    for (const id of AI_PARAM_COMMANDS) {
      const stored = readCommandParams(id, storage);
      if (stored) params[id] = stored;
    }
  }
  return {
    snapshot: input.snapshot,
    readonly: input.readonly,
    saveState: input.saveState,
    aiTaskRunning: input.aiTaskRunning,
    capabilities: input.capabilities,
    params,
    ...(input.host !== undefined && { host: input.host }),
    ...(input.selection !== undefined && { selection: input.selection }),
    ...(input.activeEntityId !== undefined && { activeEntityId: input.activeEntityId }),
  };
}

/** 带参数记忆的 AI 命令（结果前置只对 AI 组有效） */
export const AI_PARAM_COMMANDS: readonly CommandId[] = [
  'ai.polish',
  'ai.expand',
  'ai.condense',
  'ai.rewrite',
  'ai.continue',
];
