import type { MutableRefObject } from 'react';
import type { EditorView } from 'prosemirror-view';
import { buildCommandContext } from './commands/context';
import { applyParamChoice, formatParamLabel } from './commands/params';
import { createEditorCommandRegistry, type CommandRegistry } from './commands/registry';
import { createEditorCommandHost, DEFAULT_CAPABILITIES, type EditorMenuHostDeps } from './context-menu/context-menu-host';
import {
  resolveAvailability,
  type CommandAvailability,
  type CommandId,
  type CommandParams,
  type SelectionSnapshot,
} from './types';

// ───────────────────────────── 命令面板 × 编辑器桥接（M3c-12 T03） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §三 §六.3 + 03-任务规划 T03。
// 职责：
// 1. `EditorBridgeRef`：EditorPane 在富文本模式且有 view 时注册 { view, deps }，Markdown / 未挂载时置空；
// 2. `buildEditorPaletteItems`：打开面板瞬间用冻结快照构建命令项（与右键同 id 同行为，D12）；
// 3. 可用性：`resolveAvailability` 的 available / hidden / reason 原样透传（C7 隐藏优于禁用）；
// 4. 参数子菜单：paramOptions 拍平为带 parentId + param 的子项，执行前写回记忆（§3.13）。
// 不写第二套命令逻辑：执行一律调用 `EditorCommand.run`。

/** 编辑器桥接状态：view 与右键菜单依赖（面板打开时冻结快照） */
export interface EditorBridgeState {
  view: EditorView;
  deps: EditorMenuHostDeps;
}

/** EditorPane → 工作台的桥接引用（null 表示不可用：Markdown / 未挂载） */
export type EditorBridgeRef = MutableRefObject<EditorBridgeState | null>;

/** 面板列表项（与 workbench 的 PaletteCommand 结构兼容，避免 editor 反向依赖 workbench） */
export interface EditorPaletteCommand {
  itemId: string;
  commandId: CommandId;
  label: string;
  group: 'editor';
  keywords: readonly string[];
  shortcut?: string;
  availability: CommandAvailability;
  parentId?: CommandId;
  param?: CommandParams;
  run: () => boolean | Promise<boolean>;
}

/** 模块级单例：命令对象无状态，跨次打开复用；与右键注册表同一工厂（D12） */
const EDITOR_COMMAND_REGISTRY: CommandRegistry = createEditorCommandRegistry();

/**
 * 同步桥接引用：仅在富文本且 view 就绪时注册。
 * 抽成纯函数便于单测（不经 EditorPane 渲染验证 Markdown 整组隐藏）。
 */
export function syncEditorBridge(
  ref: EditorBridgeRef,
  mode: 'rich' | 'markdown',
  view: EditorView | null,
  deps: EditorMenuHostDeps | null
): void {
  ref.current = mode === 'rich' && view && deps ? { view, deps } : null;
}

/** 从编辑器读取冻结快照（文本走 textBetween，跨行以换行分隔，与右键口径一致） */
function readSnapshot(bridge: EditorBridgeState): SelectionSnapshot {
  const { state } = bridge.view;
  const { from, to } = state.selection;
  return {
    from,
    to,
    text: to > from ? state.doc.textBetween(from, to, '\n', '\n') : '',
    baseVersion: bridge.deps.getBaseVersion(),
  };
}

function hasOwnParam(params: Partial<Record<CommandId, CommandParams>>, id: CommandId): CommandParams | undefined {
  return params[id];
}

/**
 * 构建面板里的编辑器命令项（打开瞬间调用一次，结果冻结）。
 * @param bridge 编辑器桥接状态；null 表示无 view → 整组隐藏
 * @param storage 参数记忆与 localStorage（缺省不读写，便于测试）
 */
export function buildEditorPaletteItems(
  bridge: EditorBridgeState | null,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  registry: CommandRegistry = EDITOR_COMMAND_REGISTRY
): EditorPaletteCommand[] {
  if (!bridge) return [];
  const { view, deps } = bridge;
  const context = buildCommandContext(
    {
      snapshot: readSnapshot(bridge),
      readonly: deps.readonly,
      saveState: deps.saveState,
      aiTaskRunning: deps.aiTaskRunning ?? false,
      capabilities: deps.capabilities ?? DEFAULT_CAPABILITIES,
      host: createEditorCommandHost(deps, view),
    },
    storage
  );

  const items: EditorPaletteCommand[] = [];
  for (const command of registry.all()) {
    const availability = resolveAvailability(context, command.when);
    if (availability.hidden) continue;

    const remembered = hasOwnParam(context.params, command.id);
    const label = command.labelWithParams
      ? command.labelWithParams(context.params)
      : remembered
        ? formatParamLabel(command.id, remembered)
        : command.label;

    items.push({
      itemId: command.id,
      commandId: command.id,
      label,
      group: 'editor',
      keywords: [command.id, ...(command.aliases ?? [])],
      ...(command.shortcut !== undefined && { shortcut: command.shortcut }),
      availability,
      run: () => command.run(context),
    });

    for (const option of command.paramOptions ?? []) {
      const target = option.target ?? command.id;
      items.push({
        itemId: `${command.id}:${option.key}`,
        commandId: target,
        label: `${label} · ${option.label}`,
        group: 'editor',
        keywords: [command.id, option.label],
        availability,
        parentId: target,
        param: option.param,
        run: () => {
          // 改选立即写回记忆（空对象 = 恢复默认），再以记忆后的参数执行父命令（§3.13）
          if (storage) applyParamChoice(target, option.param, storage);
          return command.run({
            ...context,
            params: { ...context.params, [target]: option.param },
          });
        },
      });
    }
  }
  return items;
}
