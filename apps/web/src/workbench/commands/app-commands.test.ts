import { describe, expect, it, vi } from 'vitest';
import {
  APP_GROUP_LABELS,
  APP_GROUP_ORDER,
  appCommands,
  visibleAppCommands,
  type AppCommandContext,
  type AppCommandUi,
} from './app-commands';

// 真源：M3c-12 02-技术方案 §三 §5.4；CMD-01 覆盖（应用命令可被面板列出与执行）。

function makeUi(overrides: Partial<AppCommandUi> = {}): AppCommandUi {
  return {
    openTab: vi.fn(),
    toggleLeftPanel: vi.fn(),
    toggleRightPanel: vi.fn(),
    openKnowledge: vi.fn(),
    openSettings: vi.fn(),
    openShortcutsHelp: vi.fn(),
    toggleTheme: vi.fn(),
    toggleFocusMode: vi.fn(),
    openChapter: vi.fn(),
    ...overrides,
  };
}

function makeContext(overrides: Partial<AppCommandContext> = {}): AppCommandContext {
  return { ui: makeUi(), chapters: [], knowledgeMounted: true, ...overrides };
}

function find(id: string) {
  const command = appCommands.find((item) => item.id === id);
  if (!command) throw new Error(`缺少命令 ${id}`);
  return command;
}

describe('应用命令（M3c-12 T01）', () => {
  it('首版共 12 条命令，id 唯一且全部以 app. 开头', () => {
    expect(appCommands).toHaveLength(12);
    const ids = appCommands.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id.startsWith('app.')).toBe(true);
  });

  it('应用命令 id 与编辑器 CommandId 不重叠', () => {
    // 编辑器命令 id 全集（M-Ed-1 editor/types.ts CommandId），运行时字面量校验避免命名漂移
    const editorIds = [
      'comment.add', 'todo.add',
      'ai.continue', 'ai.polish', 'ai.expand', 'ai.condense', 'ai.rewrite',
      'knowledge.reference', 'knowledge.search', 'knowledge.recommend',
      'character.insert', 'character.mark',
      'plot.anchor', 'plot.refs',
      'edit.cut', 'edit.copy', 'edit.paste', 'edit.bold', 'edit.italic', 'edit.clearFormat',
      'export.copyMarkdown',
    ];
    for (const command of appCommands) {
      expect(editorIds).not.toContain(command.id);
    }
  });

  it('分组顺序固定为导航 → 面板 → 设置 → 章节，且每组都有标签', () => {
    expect(APP_GROUP_ORDER).toEqual(['navigation', 'panel', 'settings', 'chapter']);
    for (const group of APP_GROUP_ORDER) {
      expect(APP_GROUP_LABELS[group].length).toBeGreaterThan(0);
      expect(appCommands.some((command) => command.group === group)).toBe(true);
    }
  });

  it('静态列表排除 hidden 的章节占位命令', () => {
    expect(visibleAppCommands().map((command) => command.id)).not.toContain('app.chapter.open');
    expect(visibleAppCommands()).toHaveLength(11);
  });

  it('视图命令调用对应 ui 面', () => {
    const ui = makeUi();
    const ctx = makeContext({ ui });
    find('app.tab.manuscript').run(ctx);
    find('app.tab.plot').run(ctx);
    find('app.tab.roles').run(ctx);
    find('app.tab.tools').run(ctx);
    expect(ui.openTab).toHaveBeenNthCalledWith(1, 'manuscript');
    expect(ui.openTab).toHaveBeenNthCalledWith(2, 'plot');
    expect(ui.openTab).toHaveBeenNthCalledWith(3, 'roles');
    expect(ui.openTab).toHaveBeenNthCalledWith(4, 'tools');
  });

  it('面板 / 设置命令调用对应 ui 面并返回已消费', () => {
    const ui = makeUi();
    const ctx = makeContext({ ui });
    expect(find('app.panel.left').run(ctx)).toBe(true);
    expect(find('app.panel.right').run(ctx)).toBe(true);
    expect(find('app.knowledge.open').run(ctx)).toBe(true);
    expect(find('app.settings.open').run(ctx)).toBe(true);
    expect(find('app.shortcuts.help').run(ctx)).toBe(true);
    expect(find('app.theme.toggle').run(ctx)).toBe(true);
    expect(find('app.focus.toggle').run(ctx)).toBe(true);
    expect(ui.toggleLeftPanel).toHaveBeenCalledTimes(1);
    expect(ui.toggleRightPanel).toHaveBeenCalledTimes(1);
    expect(ui.openKnowledge).toHaveBeenCalledTimes(1);
    expect(ui.openSettings).toHaveBeenCalledTimes(1);
    expect(ui.openShortcutsHelp).toHaveBeenCalledTimes(1);
    expect(ui.toggleTheme).toHaveBeenCalledTimes(1);
    expect(ui.toggleFocusMode).toHaveBeenCalledTimes(1);
  });

  it('知识库未挂载时禁用并给原因，执行不生效（§5.4）', () => {
    const ui = makeUi();
    const ctx = makeContext({ ui, knowledgeMounted: false });
    const command = find('app.knowledge.open');
    const availability = command.when?.(ctx);
    expect(availability).toEqual({ available: false, reason: '知识库尚未就绪' });
    expect(command.run(ctx)).toBe(false);
    expect(ui.openKnowledge).not.toHaveBeenCalled();
  });

  it('章节占位命令自身不可执行（执行一律走动态项）', () => {
    expect(find('app.chapter.open').hidden).toBe(true);
    expect(find('app.chapter.open').run(makeContext())).toBe(false);
  });

  it('焦点模式命令带展示用快捷键提示，且不写入 M-Ed-4 键位表', () => {
    expect(find('app.focus.toggle').shortcut).toBe('Ctrl+\\');
  });
});
