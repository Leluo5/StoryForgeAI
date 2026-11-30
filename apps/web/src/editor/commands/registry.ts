import { MENU_GROUP_ORDER, type CommandId, type EditorCommand, type MenuGroupId } from '../types';

// ───────────────────────────── 命令注册表（T05） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §4.1。三入口（右键 / 浮条 / 命令面板）共用同一注册表，
// 保证命令 id 一致（D12）。命令树在打开时按能力快照构建，不中途变更（§4.1）。

export interface CommandRegistry {
  /** 按 id 查找命令 */
  get(id: CommandId): EditorCommand | undefined;
  /** 全部命令（注册顺序） */
  all(): readonly EditorCommand[];
  /** 按组返回命令（保持注册顺序） */
  byGroup(group: MenuGroupId): readonly EditorCommand[];
}

/**
 * 创建命令注册表。重复 id 时保留首个（注册顺序决定），并保证五组顺序常量一致。
 * @param commands 初始命令列表
 */
export function createCommandRegistry(commands: readonly EditorCommand[]): CommandRegistry {
  const byId = new Map<CommandId, EditorCommand>();
  for (const command of commands) {
    if (!byId.has(command.id)) {
      byId.set(command.id, command);
    }
  }
  return {
    get: (id) => byId.get(id),
    all: () => [...byId.values()],
    byGroup: (group) => [...byId.values()].filter((command) => command.group === group),
  };
}

/** 五组菜单顺序（D01）；返回按组名排序的命令，空组保留骨架 */
export function groupOrder(): readonly MenuGroupId[] {
  return MENU_GROUP_ORDER;
}
