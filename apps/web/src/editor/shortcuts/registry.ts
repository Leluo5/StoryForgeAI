// M-Ed-4 T05：快捷键注册表与冲突检测。
// 真源：写作工作台 M-Ed-4 §5.1 建议默认表 / §5.2 规则；技术方案 §4.2 快捷键注册表。
// 字段：id / keys / scope / when / priority。启动检测冲突，设置页提示；不静默覆盖。
// 编辑器聚焦时只有 editor 与 global 生效；面板聚焦时按 scope 生效。

import type { CommandId } from '../types';

/** 快捷键作用域（技术方案 §4.2） */
export type ShortcutScope = 'editor' | 'leftPanel' | 'rightPanel' | 'global';

/** 快捷键绑定（注册表条目） */
export interface ShortcutBinding {
  /** 命令 id（与菜单/命令面板共用，D12） */
  id: CommandId;
  /** 默认键位（如 `Ctrl+Alt+K`；支持多组合等价） */
  keys: readonly string[];
  /** 作用域 */
  scope: ShortcutScope;
  /** 可用条件（菜单当 与快捷键 when 共用同一逻辑；缺省恒可用） */
  when?: () => boolean;
  /** 冲突时高优先级胜出；缺省 0 */
  priority?: number;
  /** 展示标签（设置页快捷键帮助） */
  label: string;
}

/** 快捷键冲突（同 scope + 同 keys 出现多次） */
export interface ShortcutConflict {
  keys: readonly string[];
  scope: ShortcutScope;
  /** 冲突的绑定（按 priority 降序；首位为胜出者） */
  bindings: readonly ShortcutBinding[];
}

export interface ShortcutRegistry {
  /** 按命令 id 查绑定（无则 undefined） */
  get(id: CommandId): ShortcutBinding | undefined;
  /** 全部绑定（注册顺序） */
  all(): readonly ShortcutBinding[];
  /**
   * 启动冲突检测：同 scope + 同 keys 的绑定构成一组冲突。
   * 返回冲突列表（每组 ≥2 个绑定），按 keys 分组。
   */
  findConflicts(): readonly ShortcutConflict[];
  /**
   * 某绑定在当前焦点 scope 下是否生效。
   * 编辑器聚焦时只有 editor 与 global 生效；面板聚焦时按 scope 生效（§4.2）。
   */
  isActive(binding: ShortcutBinding, focusScope: ShortcutScope): boolean;
}

/** 规范化键位：统一分隔符为大写 + 连字符，便于比较（Ctrl+alt+k → CTRL+ALT+K） */
export function normalizeKeys(keys: readonly string[]): string[] {
  return keys.map((k) =>
    k
      .split(/[+\s]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        // 修饰键统一大写；非修饰键保留原样（字母大写）
        const lower = part.toLowerCase();
        const mods = ['ctrl', 'shift', 'alt', 'meta', 'command', 'cmd'];
        if (mods.includes(lower)) {
          const map: Record<string, string> = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Meta', command: 'Meta', cmd: 'Meta' };
          return map[lower];
        }
        return lower.length === 1 ? lower.toUpperCase() : lower.toUpperCase();
      })
      .join('+')
  );
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const normA = a.flatMap((k) => normalizeKeys([k])).sort();
  const normB = b.flatMap((k) => normalizeKeys([k])).sort();
  return normA.every((k, i) => k === normB[i]);
}

/**
 * 创建快捷键注册表。重复命令 id 保留首个；冲突不在此拦截（只记录，由 findConflicts 暴露）。
 * @param bindings 初始绑定
 */
export function createShortcutRegistry(bindings: readonly ShortcutBinding[]): ShortcutRegistry {
  const byId = new Map<CommandId, ShortcutBinding>();
  for (const binding of bindings) {
    if (!byId.has(binding.id)) {
      byId.set(binding.id, binding);
    }
  }
  const all = [...byId.values()];

  return {
    get: (id) => byId.get(id),
    all: () => all,
    findConflicts() {
      // 按 scope + 规范化 keys 分组；组内 ≥2 即冲突
      const groups = new Map<string, ShortcutBinding[]>();
      for (const binding of all) {
        const norm = normalizeKeys(binding.keys).sort().join('|');
        const key = `${binding.scope}::${norm}`;
        const list = groups.get(key) ?? [];
        list.push(binding);
        groups.set(key, list);
      }
      const conflicts: ShortcutConflict[] = [];
      for (const [key, list] of groups) {
        if (list.length < 2) continue;
        // 同 keys 但同一命令的多个等价组合不算冲突（keys 数组内多组合是同一绑定的等价键）
        const distinctIds = new Set(list.map((b) => b.id));
        if (distinctIds.size < 2) continue;
        const sorted = [...list].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        const winner = sorted[0];
        if (!winner) continue;
        const [scope] = key.split('::');
        conflicts.push({
          keys: winner.keys,
          scope: scope as ShortcutScope,
          bindings: sorted,
        });
      }
      return conflicts;
    },
    isActive(binding, focusScope) {
      if (binding.scope === 'global') return true;
      if (binding.scope === focusScope) return true;
      // 编辑器聚焦时 editor 生效；面板聚焦时对应面板生效（focusScope 已含）
      return binding.scope === 'editor' && focusScope === 'editor';
    },
  };
}
