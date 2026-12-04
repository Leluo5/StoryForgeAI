// M-Ed-4 T06：键位设置持久化与非法组合校验。
// 真源：写作工作台 M-Ed-4 §5.2.3 改键规则 —— 本地持久化；恢复默认一键；非法组合拒绝。
//       非法组合：无主键（仅修饰键）、主键为单个修饰键、组合为空、重复组合。
// 纯 TS；存储注入（默认 localStorage），便于单测与 SSR 守卫。

import { DEFAULT_SHORTCUT_KEYS } from './defaults';

/** 本地存储键（M-Ed-4 §5.2.3：改键持久化） */
export const SHORTCUT_STORAGE_KEY = 'storyforge.shortcuts.overrides';

/** 键位校验结果 */
export interface KeyComboValidation {
  ok: boolean;
  reason?: string;
}

const MODIFIERS = ['Ctrl', 'Shift', 'Alt', 'Meta'];

/** 修饰键名（用于校验是否只有修饰键） */
export const MODIFIER_KEYS: readonly string[] = MODIFIERS;

/**
 * 校验单条键位组合。
 * 规则（§5.2.3 非法组合拒绝）：
 * - 至少 1 个修饰键 + 1 个主键
 * - 主键不能是修饰键本身
 * - 组合内无重复部分
 */
export function validateKeyCombo(combo: string): KeyComboValidation {
  const parts = combo
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return { ok: false, reason: '组合为空' };
  // 去重检测
  const seen = new Set(parts.map((p) => p.toLowerCase()));
  if (seen.size !== parts.length) return { ok: false, reason: '组合包含重复按键' };
  const hasModifier = parts.some((p) => MODIFIERS.includes(capitalize(p)));
  const mainKeys = parts.filter((p) => !MODIFIERS.includes(capitalize(p)));
  if (!hasModifier) return { ok: false, reason: '至少需要一个修饰键（Ctrl/Alt/Shift/Meta）' };
  if (mainKeys.length === 0) return { ok: false, reason: '缺少主键' };
  if (mainKeys.length > 1) return { ok: false, reason: '只能有一个主键' };
  return { ok: true };
}

function capitalize(p: string): string {
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

/** 校验一组键位（改键时整组替换） */
export function validateKeyBindings(keys: readonly string[]): KeyComboValidation {
  if (keys.length === 0) return { ok: false, reason: '至少一个键位' };
  for (const k of keys) {
    const v = validateKeyCombo(k);
    if (!v.ok) return v;
  }
  return { ok: true };
}

export interface ShortcutPersistence {
  /** 读取全部改键覆盖（命令 id → 键位数组）；无覆盖返回空对象 */
  load(): Record<string, readonly string[]>;
  /** 保存单命令改键（覆盖默认） */
  save(commandId: string, keys: readonly string[]): void;
  /** 清空全部改键（恢复默认一键） */
  resetAll(): void;
  /** 恢复单命令为默认 */
  reset(commandId: string): void;
}

/**
 * 创建键位持久化。
 * @param storage 存储后端；缺省 localStorage（SSR/无 storage 环境降级为内存）。
 */
export function createShortcutPersistence(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): ShortcutPersistence {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const memory = new Map<string, string>();

  const read = (): Record<string, string> => {
    if (!store) return Object.fromEntries(memory);
    const raw = store.getItem(SHORTCUT_STORAGE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  };

  const write = (data: Record<string, string>): void => {
    if (!store) {
      memory.clear();
      for (const [k, v] of Object.entries(data)) memory.set(k, v);
      return;
    }
    store.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(data));
  };

  return {
    load() {
      const data = read();
      const result: Record<string, readonly string[]> = {};
      for (const [id, keys] of Object.entries(data)) {
        result[id] = keys.split('\u0000');
      }
      return result;
    },
    save(commandId, keys) {
      const data = read();
      data[commandId] = keys.join('\u0000');
      write(data);
    },
    resetAll() {
      if (!store) {
        memory.clear();
        return;
      }
      store.removeItem(SHORTCUT_STORAGE_KEY);
    },
    reset(commandId) {
      const data = read();
      if (commandId in data) {
        delete data[commandId];
        write(data);
      }
    },
  };
}

/** 当前生效键位：默认键位叠加用户改键覆盖 */
export function resolveKeys(
  commandId: string,
  overrides: Record<string, readonly string[]>
): readonly string[] {
  const override = overrides[commandId];
  if (override && override.length > 0) return override;
  return DEFAULT_SHORTCUT_KEYS[commandId] ?? [];
}
