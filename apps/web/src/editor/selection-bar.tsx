import { useEffect, useMemo, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { EditorView } from 'prosemirror-view';
import { aiSelectionAvailability, createAiCommands } from './commands/ai';
import { buildCommandContext } from './commands/context';
import { createCommandRegistry } from './commands/registry';
import { createEditorCommandHost, DEFAULT_CAPABILITIES, type EditorMenuHostDeps } from './context-menu/context-menu-host';
import type { CommandId, CommandParams, EditorCommandContext } from './types';
import type { SelectionBarCoords } from './plugins/selection-bar';
import './selection-bar.css';

// ───────────────────────────── 划词浮条（T27 / D21） ─────────────────────────────
// 默认关（editor.selectionBar）；开启后仅 4 个高频 AI 动作，更多 → 同构上下文菜单。
// 与右键菜单共用命令注册表与宿主依赖（D12 三入口一致），动作仍走 T23 的 startAiTask。

/** 快捷动作：缩写走 ai.condense 的既有命令（顶部菜单不单列，浮条可直接用） */
const QUICK_ACTIONS: ReadonlyArray<{ id: CommandId; label: string; params?: CommandParams }> = [
  { id: 'ai.polish', label: '润色' },
  { id: 'ai.expand', label: '扩写' },
  { id: 'ai.condense', label: '缩写', params: { ratio: 0.6 } },
  { id: 'ai.rewrite', label: '改写' }
];

// 浮条只暴露 AI 命令，注册表独立一次构建
const registry = createCommandRegistry(createAiCommands());

export interface SelectionBarProps {
  /** 当前编辑器视图（读取选区与执行命令） */
  view: EditorView;
  /** 菜单宿主依赖（workId/chapterId/版本/能力/Toast） */
  menu: EditorMenuHostDeps;
  /** 选区末端坐标（视口） */
  coords: SelectionBarCoords;
  /** 关闭浮条（执行动作 / 滚动 / Esc） */
  onDismiss: () => void;
  /** 「更多」打开同构菜单；缺省（右键菜单关闭）时不展示该入口 */
  onMore?: (() => void) | undefined;
}

/** 视口夹取：浮条宽约 260px，居中于选区 */
function barStyle(coords: SelectionBarCoords): CSSProperties {
  const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth;
  const center = Math.min(Math.max((coords.left + coords.right) / 2, 140), viewportWidth - 140);
  return { top: Math.max(8, coords.top - 46), left: center };
}

export function SelectionBar({ view, menu, coords, onDismiss, onMore }: SelectionBarProps): React.ReactElement | null {
  const context = useMemo(() => {
    const { from, to } = view.state.selection;
    return buildCommandContext(
      {
        snapshot: { from, to, text: view.state.doc.textBetween(from, to, '\n', '\n'), baseVersion: menu.getBaseVersion() },
        readonly: menu.readonly,
        saveState: menu.saveState,
        aiTaskRunning: menu.aiTaskRunning ?? false,
        capabilities: menu.capabilities ?? DEFAULT_CAPABILITIES,
        host: createEditorCommandHost(menu, view)
      },
      typeof localStorage !== 'undefined' ? localStorage : undefined
    );
  }, [view, menu]);

  // 与右键 AI 组同一套禁用矩阵：只读/冲突/生成中/短选区时直接不展示
  const availability = aiSelectionAvailability(context);
  const visible = availability.available;

  // 滚动/缩放时收起，避免浮条与选区错位（§3.2 不重定位直接关）。
  // 只有「视口尺寸真的变了」才收起：滚动条显隐、布局回流等会派发尺寸不变的 resize，
  // 此时浮条与选区的相对位置没变；若照样收起，选区不变就不会再上报，浮条会永久缺失。
  useEffect(() => {
    if (!visible) return;
    // TEMP-DIAG（med2 定位用，随诊断分支一起丢弃）
    const diag = (entry: string): void => {
      const w = window as unknown as { __sfBar?: string[] };
      const list = (w.__sfBar ??= []);
      list.push(`${Math.round(performance.now())} ${entry}`);
      if (list.length > 200) list.shift();
    };
    const shownAt = { width: window.innerWidth, height: window.innerHeight };
    diag(`attach shown=${shownAt.width}x${shownAt.height} now=${window.innerWidth}x${window.innerHeight}`);
    const close = (): void => {
      diag(`dismiss:scroll now=${window.innerWidth}x${window.innerHeight}`);
      onDismiss();
    };
    const onResize = (): void => {
      const same = window.innerWidth === shownAt.width && window.innerHeight === shownAt.height;
      diag(`resize now=${window.innerWidth}x${window.innerHeight} shown=${shownAt.width}x${shownAt.height} -> ${same ? 'ignore' : 'dismiss'}`);
      if (same) return;
      onDismiss();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', onResize);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onDismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [visible, onDismiss]);

  if (!visible) return null;

  function run(action: (typeof QUICK_ACTIONS)[number]): void {
    const targetId = action.id;
    const command = registry.get(targetId);
    if (!command) return;
    const runContext: EditorCommandContext = action.params
      ? { ...context, params: { ...context.params, [targetId]: action.params } }
      : context;
    void command.run(runContext);
    onDismiss();
  }

  return createPortal(
    // mousedown 阻止默认：保住编辑器选区与焦点，点按钮不触发 blur
    <div
      className="editor-selection-bar"
      role="toolbar"
      aria-label="划词快捷操作"
      style={barStyle(coords)}
      onMouseDown={(event) => event.preventDefault()}
    >
      {QUICK_ACTIONS.map((action) => (
        <button
          key={action.id}
          type="button"
          className="editor-selection-bar__btn"
          title="预计耗时：中（单段 AI）"
          onClick={() => run(action)}
        >
          {action.label}
          {/* W22：单段 AI 动作耗时标「中」，只显示档位不暴露秒数 */}
          <span className="editor-selection-bar__cost" aria-hidden="true">中</span>
        </button>
      ))}
      {onMore && (
        <button
          type="button"
          className="editor-selection-bar__btn editor-selection-bar__more"
          aria-label="更多操作（打开完整菜单）"
          onClick={() => {
            onDismiss();
            onMore();
          }}
        >
          更多
        </button>
      )}
    </div>,
    document.body
  );
}

export default SelectionBar;
