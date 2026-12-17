import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { buildCommandContext } from '../commands/context';
import { applyParamChoice } from '../commands/params';
import { createEditorCommandRegistry } from '../commands/registry';
import { buildCommandTree } from '../commands/tree';
import type { Size } from '../lib/place-menu';
import type { ContextMenuRequest, ContextMenuTrigger } from '../plugins/context-menu';
import type {
  AiSelectionTaskInput,
  ClipboardLike,
  CommentComposerPayload,
  EditorCommandContext,
  EditorCommandHost,
  EntityMatch,
  EntityGenerationItem,
  MenuItemModel,
  PlotAnchorSelectionPayload,
  PlotNodeRefsSelectionPayload,
  SaveState,
  ToastOptions,
} from '../types';
import { buildSelectionMetadata, type SelectionFlags } from '../selection/selection-metadata';
import {
  SELECTION_HINT_TEXT,
  markSelectionHintSeen,
  shouldShowSelectionHint,
} from '../selection/first-run-hint';
import type { UndoToken } from '../undo/undo-bar';
import { EditorContextMenuPortal, type PortalAnchor } from './portal';
import './context-menu.css';

// ───────────────────────────── 菜单宿主（T08/T09/T10 生产接线） ─────────────────────────────
// 真源：交互细则 §2.2 EditorContextMenuHost + §4.1 能力快照 + 技术方案 §三 决策 1。
// 职责：把插件上报的菜单请求（snapshot + coords）接上命令注册表与 Portal。
// - 命令树在打开瞬间构建一次（快照一致 C8），存活期间不随编辑器状态变更。
// - 空组不渲染（C7 隐藏优于禁用；AI/知识组能力未就绪时整组消失）。
// - 关闭原因交由 Portal 判断；仅 Esc/执行动作归还焦点（§3.4）。

/** 能力默认值：M-Ed-1 仅注释/编辑/导出三组可用，AI 组默认关（editor.aiMenu） */
export const DEFAULT_CAPABILITIES: EditorCommandContext['capabilities'] = {
  knowledge: false,
  recommend: false,
  roleMarks: false,
  aiMenu: false,
};

/** 命令宿主依赖（不含 EditorView；view 由宿主组件按当前实例注入） */
export interface EditorMenuHostDeps {
  workId: string;
  chapterId: string;
  readonly: boolean;
  saveState: SaveState;
  aiTaskRunning?: boolean | undefined;
  capabilities?: EditorCommandContext['capabilities'] | undefined;
  /** 打开瞬间读取章节版本（快照 baseVersion） */
  getBaseVersion: () => number;
  openCommentComposer(payload: CommentComposerPayload): void;
  showToast(message: string, options?: ToastOptions): void;
  clipboard?: ClipboardLike | undefined;
  onPasteProgress?: ((done: number, total: number) => void) | undefined;
  showUndoBar?: ((token: UndoToken) => void) | undefined;
  /** 发起选区 AI 任务（T23）；未接线时命令提示「AI 生成暂未就绪」 */
  startAiTask?: ((input: AiSelectionTaskInput) => boolean | Promise<boolean>) | undefined;
  /** 剧情树可用（T15）：无树时剧情命令不渲染 */
  plotAnchorAvailable?: boolean | undefined;
  /** 关联到剧情节点：打开节点选择浮层 */
  openPlotAnchorComposer?: ((payload: PlotAnchorSelectionPayload) => void) | undefined;
  /** 查看所属剧情节点：打开段落反查浮层 */
  openPlotNodeRefs?: ((payload: PlotNodeRefsSelectionPayload) => void) | undefined;
  /**
   * M3c-14 选区强化开关快照（semantic/entities/discover）：由工作台读取后注入；
   * 缺省视为全部关闭，菜单与 M-Ed-1/2 现状一致（SEL-04）。
   */
  selectionFlags?: SelectionFlags | undefined;
  /**
   * M3c-14 T03 实体匹配器：由工作台用作品级实体索引 + 纠正表构造，打开时同步调用；
   * 缺省（未接入索引）时不产生实体动作。
   */
  matchEntityCandidates?: ((text: string) => readonly EntityMatch[]) | undefined;
  /** M3c-14 T04：打开右栏角色卡（M3c-13 就地展开）；tab 为 relations 时定位到关系页 */
  openCharacterCard?: ((characterId: string, tab?: 'dossier' | 'relations') => void) | undefined;
  /** M3c-14 T03：打开知识条目详情（抽屉内定位，不新增路由） */
  openKnowledgeEntry?: ((entryId: string) => void) | undefined;
  /** M3c-14 T03：把实体加入本轮生成（复用 M-Ed-2 注入包通道） */
  addEntityToGeneration?: ((item: EntityGenerationItem) => void) | undefined;
}

/** 浏览器原生剪贴板适配（不可用时写抛错、读返回空串，由命令层提示） */
export function createBrowserClipboard(): ClipboardLike {
  return {
    async writeText(text: string): Promise<void> {
      const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
      if (!clipboard?.writeText) throw new Error('当前浏览器不支持剪贴板写入');
      await clipboard.writeText(text);
    },
    async readText(): Promise<string> {
      const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
      if (!clipboard?.readText) return '';
      return clipboard.readText();
    },
  };
}

/** 组装命令宿主：菜单与工具栏（三入口 D12）共用，保证同一套依赖 */
export function createEditorCommandHost(deps: EditorMenuHostDeps, view: EditorView): EditorCommandHost {
  return {
    view,
    workId: deps.workId,
    chapterId: deps.chapterId,
    openCommentComposer: deps.openCommentComposer,
    showToast: deps.showToast,
    clipboard: deps.clipboard ?? createBrowserClipboard(),
    ...(deps.onPasteProgress !== undefined && { onPasteProgress: deps.onPasteProgress }),
    ...(deps.showUndoBar !== undefined && { showUndoBar: deps.showUndoBar }),
    ...(deps.startAiTask !== undefined && { startAiTask: deps.startAiTask }),
    ...(deps.plotAnchorAvailable !== undefined && { plotAnchorAvailable: deps.plotAnchorAvailable }),
    ...(deps.openPlotAnchorComposer !== undefined && { openPlotAnchorComposer: deps.openPlotAnchorComposer }),
    ...(deps.openPlotNodeRefs !== undefined && { openPlotNodeRefs: deps.openPlotNodeRefs }),
    ...(deps.openCharacterCard !== undefined && { openCharacterCard: deps.openCharacterCard }),
    ...(deps.openKnowledgeEntry !== undefined && { openKnowledgeEntry: deps.openKnowledgeEntry }),
    ...(deps.addEntityToGeneration !== undefined && { addEntityToGeneration: deps.addEntityToGeneration }),
  };
}

export interface EditorContextMenuHostProps {
  /** 当前 ProseMirror 视图（未就绪时不渲染菜单） */
  view?: EditorView | undefined;
  /** 插件上报的菜单请求；null 表示关闭 */
  request: { payload: ContextMenuRequest; trigger: ContextMenuTrigger } | null;
  deps: EditorMenuHostDeps;
  /** 关闭菜单（宿主清空请求） */
  onClose: () => void;
}

/** 菜单初始估算尺寸：测量完成前用于定位，实测后替换 */
const INITIAL_MENU_SIZE: Size = { width: 240, height: 320 };

export function EditorContextMenuHost({ view, request, deps, onClose }: EditorContextMenuHostProps) {
  const [size, setSize] = useState<Size>(INITIAL_MENU_SIZE);
  // 依赖随保存状态/角色标记变化而重建，但菜单打开瞬间的上下文必须冻结（C8）
  const depsRef = useRef(deps);
  depsRef.current = deps;

  // 三入口共用同一注册表（D12）：注释 + AI + 编辑 + 导出（M3c-12 T03 起由工厂统一组合）
  const registry = useMemo(() => createEditorCommandRegistry(), []);

  const context = useMemo<EditorCommandContext | null>(() => {
    if (!view || !request) return null;
    const latest = depsRef.current;
    // M3c-14 T02：打开瞬间算一次选区元数据（纯函数，150ms 预算内），随上下文冻结（C8）
    const selection = latest.selectionFlags
      ? buildSelectionMetadata({
          text: request.payload.snapshot.text,
          flags: latest.selectionFlags,
          entityMatches: latest.matchEntityCandidates?.(request.payload.snapshot.text) ?? [],
        })
      : undefined;
    const base = buildCommandContext(
      {
        snapshot: request.payload.snapshot,
        readonly: latest.readonly,
        saveState: latest.saveState,
        aiTaskRunning: latest.aiTaskRunning ?? false,
        capabilities: latest.capabilities ?? DEFAULT_CAPABILITIES,
        host: createEditorCommandHost(latest, view),
        ...(selection !== undefined && { selection }),
      },
      typeof localStorage !== 'undefined' ? localStorage : undefined
    );
    // M3c-14 T06：可发现性开关随快照冻结（关闭时不标耗时档位）
    return { ...base, discover: latest.selectionFlags?.discover === true };
  }, [view, request]);

  // M3c-14 T06：首次使用一次轻提示（只出现一次，写入本机标记后不再出现，SEL-09）
  useEffect(() => {
    if (!request) return;
    const latest = depsRef.current;
    if (!latest.selectionFlags?.discover) return;
    if (!shouldShowSelectionHint()) return;
    latest.showToast(SELECTION_HINT_TEXT, { durationMs: 4000 });
    markSelectionHintSeen();
  }, [request]);

  const groups = useMemo(
    () => (context ? buildCommandTree(context, registry).filter((group) => group.items.length > 0) : []),
    [context, registry]
  );

  const anchor = useMemo<PortalAnchor | null>(() => {
    if (!view || !request) return null;
    return {
      rect: request.payload.coords,
      size,
      viewport: {
        width: typeof window === 'undefined' ? 1024 : window.innerWidth,
        height: typeof window === 'undefined' ? 768 : window.innerHeight,
      },
    };
  }, [view, request, size]);

  // 归还焦点与选区（§3.4：Esc 与执行动作归还；快照范围钳制到当前文档）
  const restoreFocus = useCallback((): void => {
    if (!view || !request) return;
    view.focus();
    const { snapshot } = request.payload;
    const docSize = view.state.doc.content.size;
    const from = Math.max(0, Math.min(snapshot.from, docSize));
    const to = Math.max(from, Math.min(snapshot.to, docSize));
    if (from !== to) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    }
  }, [view, request]);

  const invoke = useCallback(
    (item: MenuItemModel): void => {
      if (!context) return;
      // 参数子项：子项 id 只作唯一键，实际执行父命令（T23 + §3.13）
      const targetId = item.parentId ?? item.id;
      const command = registry.get(targetId);
      if (!command) return;
      if (item.param) {
        // 改选立即写回记忆；空参数表示恢复默认（删除记忆）
        if (typeof localStorage !== 'undefined') applyParamChoice(targetId, item.param, localStorage);
      }
      const runContext: EditorCommandContext = item.param !== undefined
        ? { ...context, params: { ...context.params, [targetId]: item.param } }
        : context;
      void command.run(runContext);
    },
    [context, registry]
  );

  return (
    <EditorContextMenuPortal
      open={Boolean(view && request)}
      anchor={anchor}
      snapshot={request?.payload.snapshot ?? null}
      groups={groups}
      onClose={onClose}
      onInvoke={invoke}
      onRestoreFocus={restoreFocus}
      onMeasure={setSize}
      discoverEnabled={depsRef.current.selectionFlags?.discover === true}
    />
  );
}

export default EditorContextMenuHost;
