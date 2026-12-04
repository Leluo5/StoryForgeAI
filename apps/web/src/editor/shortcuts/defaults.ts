// M-Ed-4 T05：快捷键默认绑定表。
// 真源：写作工作台 M-Ed-4 §5.1 建议默认表 —— Ctrl+Alt 修饰优先（§5.2.1），
//       避开 DevTools（Ctrl+Shift+I）与 Firefox 控制台（Ctrl+Shift+K）。
// 绑定经 createShortcutRegistry 注册；启动时检测冲突，设置页提示。

import type { ShortcutBinding } from './registry';

/** 默认快捷键绑定（M-Ed-4 §5.1） */
export const DEFAULT_SHORTCUT_BINDINGS: readonly ShortcutBinding[] = [
  {
    id: 'comment.add',
    keys: ['Ctrl+Alt+M'],
    scope: 'editor',
    label: '添加评论',
  },
  {
    id: 'ai.polish',
    keys: ['Ctrl+Alt+I'],
    scope: 'editor',
    label: 'AI 润色选区',
  },
  {
    id: 'knowledge.search',
    keys: ['Ctrl+Alt+K'],
    scope: 'editor',
    label: '知识搜索（选区）',
  },
  {
    id: 'character.mark',
    keys: ['Ctrl+Alt+R'],
    scope: 'editor',
    label: '标记角色出场',
  },
];

/**
 * 快捷键默认键位（按命令 id）：设置页「恢复默认」与「当前绑定」展示共用。
 * 缺省键 = M-Ed-4 §5.1 建议默认；改键持久化后覆盖。
 */
export const DEFAULT_SHORTCUT_KEYS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  DEFAULT_SHORTCUT_BINDINGS.map((b) => [b.id, b.keys])
);
