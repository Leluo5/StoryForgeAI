// M-Ed-4 T05：快捷键运行时接线（D11 改键生效 / 编辑器聚焦时仅 editor、global 生效）。
// 真源：技术方案 §4.2 —— 注册表 + 处理器挂 window keydown；执行复用右键菜单同一命令注册表
//       （D12 三入口一致：右键/浮条/命令面板/快捷键共用同一 id 集合与执行链）。
// 键位来自默认表叠加用户改键覆盖（T06 持久化）；菜单依赖缺失时快捷键静默不处理，不报错。

import { useEffect, useMemo, useRef } from 'react';
import type { EditorView } from 'prosemirror-view';
import { createAiCommands } from '../commands/ai';
import { createAnnotateCommands } from '../commands/annotate';
import { buildCommandContext } from '../commands/context';
import { createEditCommands } from '../commands/edit';
import { createExportCommands } from '../commands/export';
import { createPlotCommands } from '../commands/plot';
import { createCommandRegistry } from '../commands/registry';
import type { EditorCommandContext } from '../types';
import {
  createEditorCommandHost,
  DEFAULT_CAPABILITIES,
  type EditorMenuHostDeps
} from '../context-menu/context-menu-host';
import { createTodo } from '../../revision/collab-client';
import { createShortcutHandler } from './handler';
import { resolveKeys } from './persistence';
import { createShortcutRegistry, type ShortcutBinding, type ShortcutScope } from './registry';
import { DEFAULT_SHORTCUT_BINDINGS } from './defaults';

export interface UseShortcutsOptions {
  /** 当前编辑器视图（未就绪时不绑定，行为与快捷键引入前一致） */
  getView(): EditorView | undefined;
  /** 命令依赖（与右键菜单共用；缺省时快捷键整体不生效，避免降级执行） */
  deps?: EditorMenuHostDeps | undefined;
  /** 用户改键覆盖（T06 持久化 load() 结果） */
  overrides: Record<string, readonly string[]>;
}

/**
 * 把快捷键注册表挂到 window keydown。
 * - 焦点 scope 缺省 'editor'（编辑器聚焦）；由注册表 isActive 过滤（§4.2）。
 * - 执行链路复用命令注册表与 buildCommandContext，保证与右键菜单同一行为。
 * - 组件卸载时退订。
 */
export function useShortcuts({ getView, deps, overrides }: UseShortcutsOptions): void {
  // 命令注册表：与 EditorContextMenuHost 同一集合（D12）
  const commandRegistry = useMemo(
    () => createCommandRegistry([
      ...createAnnotateCommands({ createTodo }),
      ...createAiCommands(),
      ...createEditCommands(),
      ...createExportCommands(),
      ...createPlotCommands()
    ]),
    []
  );

  // 快捷键绑定：默认表叠加改键覆盖（改键即时生效，D11）
  const shortcutRegistry = useMemo(
    () => createShortcutRegistry([
      ...DEFAULT_SHORTCUT_BINDINGS.map((binding): ShortcutBinding => ({
        ...binding,
        keys: resolveKeys(binding.id, overrides)
      }))
    ]),
    [overrides]
  );

  // deps 与 getView 随渲染变化，handler 经 ref 读取最新值，避免重复绑定 window 监听
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const getViewRef = useRef(getView);
  getViewRef.current = getView;

  useEffect(() => {
    const resolveView = (): EditorView | undefined => getViewRef.current();
    const execute = (binding: ShortcutBinding): boolean => {
      const view = resolveView();
      const latest = depsRef.current;
      if (!view || !latest) return false;
      const { from, to } = view.state.selection;
      const context: EditorCommandContext = buildCommandContext(
        {
          snapshot: {
            from,
            to,
            text: view.state.doc.textBetween(from, to, '\n', '\n'),
            baseVersion: latest.getBaseVersion()
          },
          readonly: latest.readonly,
          saveState: latest.saveState,
          aiTaskRunning: latest.aiTaskRunning ?? false,
          capabilities: latest.capabilities ?? DEFAULT_CAPABILITIES,
          host: createEditorCommandHost(latest, view)
        },
        typeof localStorage !== 'undefined' ? localStorage : undefined
      );
      const command = commandRegistry.get(binding.id);
      if (!command) return false;
      void command.run(context);
      return true;
    };

    const handler = createShortcutHandler({
      registry: shortcutRegistry,
      execute,
      // D11：焦点不在正文时按 global 处理，editor 作用域命令不生效
      getFocusScope: (): ShortcutScope => {
        const view = resolveView();
        const dom = view?.dom;
        if (!dom) return 'global';
        const active = document.activeElement;
        return active && dom.contains(active) ? 'editor' : 'global';
      }
    });
    const detach = handler.attach();
    return detach;
  }, [commandRegistry, shortcutRegistry]);
}
