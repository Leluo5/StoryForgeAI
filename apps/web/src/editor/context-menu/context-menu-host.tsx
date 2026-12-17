import { useCallback, useMemo, useRef, useState } from 'react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type {
  SelectionCharacterEntry,
  SelectionKnowledgeEntry,
  SelectionThresholds
} from '@storyforge/contracts';
import { createAiCommands } from '../commands/ai';
import { createAnnotateCommands } from '../commands/annotate';
import { buildCommandContext } from '../commands/context';
import { createEditCommands } from '../commands/edit';
import { createEntityCommands } from '../commands/entity';
import { createExportCommands } from '../commands/export';
import { createPlotCommands } from '../commands/plot';
import { applyParamChoice } from '../commands/params';
import { createCommandRegistry } from '../commands/registry';
import { buildCommandTree } from '../commands/tree';
import { recommendationForMenu } from '../selection/recommendations';
import { countSelectionBlocks } from '../selection/semantic';
import type { Size } from '../lib/place-menu';
import type { ContextMenuRequest, ContextMenuTrigger } from '../plugins/context-menu';
import type {
  AiSelectionTaskInput,
  ClipboardLike,
  CommentComposerPayload,
  EditorCommandContext,
  EditorCommandHost,
  EntitySelectionPayload,
  MenuItemModel,
  PlotAnchorSelectionPayload,
  PlotNodeRefsSelectionPayload,
  SaveState,
  ToastOptions,
} from '../types';
import type { UndoToken } from '../undo/undo-bar';
import { createTodo } from '../../revision/collab-client';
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

/** 菜单打开瞬间的实体索引快照（W22：由工作台注入，服务端为主 + 本地兜底） */
export interface SelectionMenuIndex {
  characters: readonly SelectionCharacterEntry[];
  knowledge: readonly SelectionKnowledgeEntry[];
  thresholds: SelectionThresholds;
}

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
  /** W22 实体索引快照；未开启语义/实体开关时可为空 */
  selectionIndex?: SelectionMenuIndex | null | undefined;
  /** W22 语义化开关（editor.selectionSemantic） */
  selectionSemanticEnabled?: boolean | undefined;
  /** W22 实体联动开关（editor.selectionEntity） */
  selectionEntityEnabled?: boolean | undefined;
  /** W22 实体动作：打开右栏角色卡 / 查关系 / 查看设定 / 加入生成 */
  openCharacterCard?: ((payload: EntitySelectionPayload) => void) | undefined;
  openCharacterRelations?: ((payload: EntitySelectionPayload) => void) | undefined;
  openKnowledgeEntry?: ((payload: EntitySelectionPayload) => void) | undefined;
  addKnowledgeToGeneration?: ((payload: EntitySelectionPayload) => void) | undefined;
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
    ...(deps.openCharacterRelations !== undefined && { openCharacterRelations: deps.openCharacterRelations }),
    ...(deps.openKnowledgeEntry !== undefined && { openKnowledgeEntry: deps.openKnowledgeEntry }),
    ...(deps.addKnowledgeToGeneration !== undefined && {
      addKnowledgeToGeneration: deps.addKnowledgeToGeneration
    }),
  };
}

/** 选区覆盖的顶层块数（W22 跨段信号）：坐标越界或异常时返回 0 */
export { countSelectionBlocks } from '../selection/semantic';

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

  // 三入口共用同一注册表（D12）：注释 + AI + 编辑 + 导出 + 实体联动（W22）
  const registry = useMemo(
    () => createCommandRegistry([
      ...createAnnotateCommands({ createTodo }),
      ...createAiCommands(),
      ...createEditCommands(),
      ...createExportCommands(),
      ...createPlotCommands(),
      ...createEntityCommands(),
    ]),
    []
  );

  const context = useMemo<EditorCommandContext | null>(() => {
    if (!view || !request) return null;
    const latest = depsRef.current;
    const snapshot = request.payload.snapshot;
    const index = latest.selectionIndex ?? undefined;
    const entityEnabled = latest.selectionEntityEnabled === true;
    const recommendation = recommendationForMenu(
      {
        text: snapshot.text,
        blockCount: countSelectionBlocks(view, snapshot.from, snapshot.to),
        characters: index?.characters ?? [],
        knowledge: index?.knowledge ?? [],
        ...(index?.thresholds ? { thresholds: index.thresholds } : {}),
      },
      { semantic: latest.selectionSemanticEnabled === true, entity: entityEnabled }
    );
    const base = buildCommandContext(
      {
        snapshot,
        readonly: latest.readonly,
        saveState: latest.saveState,
        aiTaskRunning: latest.aiTaskRunning ?? false,
        capabilities: latest.capabilities ?? DEFAULT_CAPABILITIES,
        host: createEditorCommandHost(latest, view),
      },
      typeof localStorage !== 'undefined' ? localStorage : undefined
    );
    return {
      ...base,
      ...(recommendation ? { recommendation } : {}),
      ...(entityEnabled && index
        ? { selectionEntities: { characters: index.characters, knowledge: index.knowledge } }
        : {}),
    };
  }, [view, request]);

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
      const runContext = {
        ...context,
        ...(item.param ? { params: { ...context.params, [targetId]: item.param } } : {}),
        // W22：同名角色/多设定候选子菜单选中的目标 id
        ...(item.entityId ? { entityId: item.entityId } : {}),
      };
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
    />
  );
}

export default EditorContextMenuHost;
