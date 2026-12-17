import type {
  CommandId,
  EditorCommand,
  EditorCommandContext,
  EditorGranularity,
  MenuGroupModel,
} from '../types';
import { createCommandRegistry, createEditorCommandRegistry, type CommandRegistry } from './registry';
import { buildCommandTree } from './tree';

// ───────────────────────────── 粒度扩展（M3c-14 T05） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §六（注册方式 / 命令组 / 与现有右键的关系）+ 设计 §四。
// 口径：
// - 三种粒度（段落 / 章节 / 剧情节点）复用同一 `EditorCommand` 注册表，不另建菜单实现；
// - 既有命令默认视为 paragraph（正文右键行为完全不变，§6.3）；
// - 章节/剧情节点命令在注册表里追加「粒度副本」：同 id、带 `granularity` 标记与 `when`
//   限定（跨粒度直接 hidden，杜绝同一命令在错误粒度下执行）；
// - 命令缺失不补新实现（O3）：本切片只接线既有命令；
// - 冲突时后注册覆盖前注册并开发态告警（`conflict: 'last'`），测试断言无重复 id。

/** 各粒度的既有命令来源（O3：缺失项不补，只列出已交付命令） */
export const GRANULARITY_COMMAND_IDS: Record<EditorGranularity, readonly CommandId[]> = {
  // 段落：润色 / 扩写 / 改写 + 加待办（M-Ed-1/2 既有）
  paragraph: ['ai.polish', 'ai.expand', 'ai.rewrite', 'todo.add'],
  // 章节：导出（M3c-11 导出入口复用复制 Markdown）+ 复制（编辑组既有）
  chapter: ['export.copyMarkdown', 'edit.copy'],
  // 剧情节点：查看锚点 / 关联锚点（M3c-4 既有）
  node: ['plot.refs', 'plot.anchor'],
};

/**
 * 给命令打粒度标记：跨粒度上下文直接 hidden（明确禁用，而不是悄悄执行）。
 * 保留原 `when`（只读/冲突/生成中等禁用矩阵继续生效）。
 */
export function tagGranularity(command: EditorCommand, granularity: EditorGranularity): EditorCommand {
  return {
    ...command,
    granularity,
    when: (ctx) => {
      if (ctx.granularity !== granularity) return { available: false, hidden: true };
      return command.when ? command.when(ctx) : { available: true };
    },
  };
}

/** 章节 / 剧情节点命令副本（从既有注册表取同 id 命令打标，不重写实现） */
export function createGranularityCommands(base: CommandRegistry = createEditorCommandRegistry()): EditorCommand[] {
  const out: EditorCommand[] = [];
  for (const granularity of ['chapter', 'node'] as const) {
    for (const id of GRANULARITY_COMMAND_IDS[granularity]) {
      const command = base.get(id);
      if (command) out.push(tagGranularity(command, granularity));
    }
  }
  return out;
}

/** 三种粒度共用的注册表（同 id 后注册覆盖前注册，开发态告警） */
export function createGranularityRegistry(base: CommandRegistry = createEditorCommandRegistry()): CommandRegistry {
  return createCommandRegistry([...base.all(), ...createGranularityCommands(base)], { conflict: 'last' });
}

/**
 * 按粒度构建菜单树：复用 `buildCommandTree` 的分组/能力判定，只保留该粒度的命令。
 * `ctx.granularity` 会被强制改写为入参粒度，保证 `when` 判定与渲染粒度一致。
 */
export function buildGranularityTree(
  granularity: EditorGranularity,
  ctx: EditorCommandContext,
  registry: CommandRegistry = createGranularityRegistry()
): MenuGroupModel[] {
  const allowed = new Set<string>(GRANULARITY_COMMAND_IDS[granularity]);
  const tree = buildCommandTree({ ...ctx, granularity }, registry);
  return tree.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const command = registry.get(item.parentId ?? item.id);
      if (!command || !allowed.has(command.id)) return false;
      return (command.granularity ?? 'paragraph') === granularity;
    }),
  }));
}
