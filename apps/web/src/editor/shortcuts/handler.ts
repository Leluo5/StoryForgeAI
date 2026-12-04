// M-Ed-4 T05：快捷键运行时执行器。
// 真源：技术方案 §4.2 —— 编辑器聚焦时只有 editor 与 global 生效；面板聚焦时按 scope 生效；
//       启动检测冲突（注册表 findConflicts）；冲突时高优先级胜出。
// 把注册表绑定到 window keydown；匹配键位 → 校验 scope/when → 执行命令。
// 纯 TS，命令执行回调注入（避免依赖 React/ProseMirror）；键位匹配纯函数可单测。

import type { ShortcutBinding, ShortcutRegistry, ShortcutScope } from './registry';

/** 键盘事件 → 键位字符串（如 Ctrl+Alt+K）；modifier 用 event.key/ctrlKey 等 */
export function eventToKeyCombo(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.shiftKey) parts.push('Shift');
  if (event.altKey) parts.push('Alt');
  if (event.metaKey) parts.push('Meta');
  const key = normalizeKey(event.key);
  if (key) parts.push(key);
  return parts.join('+');
}

function normalizeKey(raw: string): string {
  if (!raw) return '';
  // 修饰键自身不作为主键（避免仅按 Ctrl 触发）
  const lower = raw.toLowerCase();
  if (['control', 'ctrl', 'shift', 'alt', 'meta', 'capslock', 'tab'].includes(lower)) return '';
  // 单字符字母大写；其余（Enter/Escape/F1...）保留
  return raw.length === 1 ? raw.toUpperCase() : raw;
}

/** 匹配：事件键位与绑定任一 keys 等价 */
export function matchesKeys(combo: string, binding: ShortcutBinding): boolean {
  return binding.keys.some((k) => normalizeCombo(k) === combo);
}

function normalizeCombo(combo: string): string {
  return combo
    .split('+')
    .map((p) => p.trim())
    .map((p) => (p.length === 1 ? p.toUpperCase() : p))
    .join('+');
}

export interface ShortcutHandlerOptions {
  /** 快捷键注册表 */
  registry: ShortcutRegistry;
  /** 执行命令：命中绑定且 when 通过时调用；返回是否已处理（true 则 preventDefault） */
  execute: (binding: ShortcutBinding) => boolean;
  /** 当前焦点 scope；缺省 'editor'（编辑器聚焦时仅 editor/global 生效，§4.2） */
  getFocusScope?: () => ShortcutScope;
  focusScope?: ShortcutScope;
}

export interface ShortcutHandler {
  /** 绑定到 window keydown（自动退订返回） */
  attach(): () => void;
  /** 处理单个事件（测试可直调）；返回是否消费 */
  handle(event: KeyboardEvent): boolean;
  detach(): void;
}

/**
 * 创建快捷键执行器。
 * 命中规则：注册表 isActive（scope）+ when（可用条件）+ keys 匹配。
 * 冲突时由注册表决定胜出（findConflicts 的 priority 排序）；执行器按绑定 id 查表，冲突场景由设置页提示。
 */
export function createShortcutHandler(options: ShortcutHandlerOptions): ShortcutHandler {
  const { registry, execute } = options;
  let attached: (() => void) | null = null;

  const handle = (event: KeyboardEvent): boolean => {
    const combo = eventToKeyCombo(event);
    if (!combo) return false;
    const focusScope = options.getFocusScope?.() ?? options.focusScope ?? 'editor';
    for (const binding of registry.all()) {
      if (!registry.isActive(binding, focusScope)) continue;
      if (binding.when && !binding.when()) continue;
      if (!matchesKeys(combo, binding)) continue;
      const handled = execute(binding);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
    }
    return false;
  };

  const attach = (): (() => void) => {
    const onKeyDown = (e: KeyboardEvent): void => {
      handle(e);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown);
      attached = () => window.removeEventListener('keydown', onKeyDown);
    }
    return () => attached?.();
  };

  const detach = (): void => {
    attached?.();
    attached = null;
  };

  return { attach, handle, detach };
}
