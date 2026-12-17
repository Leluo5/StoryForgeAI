import {
  type CommandId,
  type EditorCommand,
  type EditorCommandContext,
  type MenuGroupId,
  type MenuGroupModel,
  type MenuItemModel,
  resolveAvailability,
} from '../types';
import { formatParamLabel } from './params';
import { formatDurationHint } from '../selection/first-run-hint';
import type { CommandRegistry } from './registry';

// ───────────────────────────── 命令树构建与搜索（T05） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §3.5 / §3.13。
// 命令树在打开时按能力快照构建一次（§4.1），不中途变更；hidden 项不渲染（C7）。

/** 有参数子菜单的命令（结果前置 D25；T06 渲染子菜单） */
const PARAM_SUBMENU_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  'ai.polish',
  'ai.expand',
  'ai.condense',
  'ai.rewrite',
]);

/** 将一条命令转换为菜单项模型（含能力探测与结果前置标签） */
function toMenuItem(command: EditorCommand, ctx: EditorCommandContext): MenuItemModel {
  const availability = resolveAvailability(ctx, command.when);
  if (availability.hidden) {
    return {
      id: command.id,
      label: command.label,
      available: false,
      hidden: true,
      // exactOptionalPropertyTypes：可选字段仅在非 undefined 时展开
      ...(command.shortcut !== undefined && { shortcut: command.shortcut }),
      ...(availability.reason !== undefined && { reason: availability.reason }),
    };
  }

  // 结果前置：命中记忆时标签带参数（§3.13）；扩写/缩写共用父项时由命令自定义
  const hasParam = PARAM_SUBMENU_COMMANDS.has(command.id);
  const remembered = hasParam ? ctx.params[command.id] : undefined;
  const label = command.labelFor
    ? command.labelFor(ctx)
    : command.labelWithParams
      ? command.labelWithParams(ctx.params)
      : remembered
        ? formatParamLabel(command.id, remembered)
        : command.label;
  // M3c-14 T03：实体动作副标题（「名字 · 身份」），无副标题时不输出
  const subtitle = command.subtitleFor?.(ctx);

  // 参数子菜单（T23）：子项 id 仅作唯一键，执行时以 parentId 回查父命令
  const children: MenuItemModel[] | undefined = command.paramOptions?.map((option): MenuItemModel => {
    const checked = option.isDefault?.(ctx.params) === true;
    return {
      id: `${command.id}:${option.key}` as CommandId,
      label: option.label,
      available: availability.available,
      hidden: false,
      parentId: option.target ?? command.id,
      param: option.param,
      ...(checked && { checked: true }),
      ...(availability.reason !== undefined && { reason: availability.reason }),
    };
  });

  return {
    id: command.id,
    label,
    available: availability.available,
    hidden: false,
    ...(command.shortcut !== undefined && { shortcut: command.shortcut }),
    ...(availability.reason !== undefined && { reason: availability.reason }),
    ...(hasParam && remembered && { defaultParam: JSON.stringify(remembered) }),
    ...(children && children.length > 0 && { children }),
    // M3c-14 T02：推荐项标记（菜单标「推荐」；主组顺序不变）
    ...(command.recommended === true && { recommended: true }),
    // M3c-14 T03：副标题（实体「名字 · 身份」）
    ...(subtitle !== undefined && { subtitle }),
    // M3c-14 T06：耗时档位（仅可发现性开关开启时展示）
    ...(ctx.discover === true && command.durationTier !== undefined && {
      durationHint: formatDurationHint(command.durationTier),
    }),
  };
}

/** 每组推荐项上限（M3c-14 设计 §一：每组 ≤2 条，超出的推荐项丢弃而不是挤掉既有项） */
export const MAX_RECOMMENDATIONS_PER_GROUP = 2;

/** 截断超出上限的推荐项：既有命令顺序与数量不受影响（SEL-02） */
function capRecommendations(items: readonly MenuItemModel[]): MenuItemModel[] {
  let count = 0;
  return items.filter((item) => {
    if (!item.recommended) return true;
    // 02 §4.2：禁用项不进推荐（只读/生成中等场景不插灰项，避免挤占主组）
    if (!item.available) return false;
    if (count >= MAX_RECOMMENDATIONS_PER_GROUP) return false;
    count += 1;
    return true;
  });
}

/**
 * 构建菜单树（D01 五组结构）。hidden 命令被过滤，不进入菜单；
 * 空组保留骨架（分组标题仍在，无项则显示空态由组件处理）。
 */
export function buildCommandTree(ctx: EditorCommandContext, registry: CommandRegistry): MenuGroupModel[] {
  const groups: MenuGroupId[] = [];
  // 保持五组顺序（registry 未按组排序，这里按 MENU_GROUP_ORDER 遍历）
  const ordered = new Map<MenuGroupId, readonly EditorCommand[]>();
  for (const group of ['annotate', 'ai', 'knowledge', 'edit', 'export'] as const) {
    ordered.set(group, registry.byGroup(group));
    groups.push(group);
  }
  return groups.map((groupId) => {
    const items = capRecommendations(
      (ordered.get(groupId) ?? [])
        .map((command) => toMenuItem(command, ctx))
        .filter((item) => !item.hidden)
    );
    return {
      id: groupId,
      label: GROUP_LABELS[groupId],
      items,
    };
  });
}

/** 分组标签（D01 五组结构） */
export const GROUP_LABELS: Record<MenuGroupId, string> = {
  annotate: '注释',
  ai: 'AI',
  knowledge: '知识与角色',
  edit: '编辑',
  export: '导出',
};

// ───────────────────────────── 菜单内搜索（D27） ─────────────────────────────

export interface SearchMatch {
  item: MenuItemModel;
  /** 命中的可搜索文本（供高亮） */
  matched: string;
}

/**
 * 菜单内搜索：标签、别名、快捷键字母；中文按包含匹配，英文不区分大小写（§3.13 菜单内搜索）。
 * 范围仅当前可见命令（hidden 不参与）。
 */
export function filterMenuItems(items: readonly MenuItemModel[], query: string): MenuItemModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.filter((item) => !item.hidden);
  return items.filter((item) => {
    if (item.hidden) return false;
    return matchesQuery(item, q);
  });
}

function matchesQuery(item: MenuItemModel, q: string): boolean {
  if (item.label.toLowerCase().includes(q)) return true;
  if (item.shortcut && item.shortcut.toLowerCase().includes(q)) return true;
  return false;
}
