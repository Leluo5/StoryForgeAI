import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type JSX, type MutableRefObject } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { TextSelection } from 'prosemirror-state';
import { Button, Tabs } from '@storyforge/ui';
import { parseDocument } from '@storyforge/editor-schema';
import type { Chapter, Comment, EditorTabState, KnowledgeInjection, ProseMirrorNode, SaveChangeRequest, TreeResponse, WorkNavigationResponse, AnnotationRef } from '@storyforge/contracts';
import type { ChapterBatchRequest, ChapterBatchResponse, ChapterStage } from '@storyforge/contracts';
import type { ProseMirrorEditorHandle } from '../editor/prosemirror-editor';
import { EditorTabsBar } from '../editor/editor-tabs-bar';
import { useEditorTabs, SWITCH_FLUSH_TIMEOUT_MS, type TabViewState } from '../editor/use-editor-tabs';
import { ConflictDialog } from '../editor/conflict-dialog';
import { EditorPane } from '../editor/editor-pane';
import { SaveStatusView } from '../editor/save-status';
import { useChapterWriter, type SaveStatus, type WriterConflict } from '../editor/use-chapter-writer';
import type { EditorMenuHostDeps } from '../editor/context-menu/context-menu-host';
import { readAllFeatureFlags, readFeatureFlag } from '../editor/feature-flags';
import { useSelectionIndex } from '../editor/selection/use-selection-index';
import { SelectionDiscoveryHint } from '../editor/selection/discovery-hint';
import { bindChapterGranularityMenu, type GranularityMenuItem } from '../editor/commands/granularity';
import { showToast } from '../editor/lib/toast';
import { ToastHost } from '../editor/lib/toast-host';
import { showUndoBar } from '../editor/undo/undo-bar';
import type { CommentComposerPayload, PlotAnchorSelectionPayload, PlotNodeRefsSelectionPayload, SaveState } from '../editor/types';
import { CommentComposer } from '../revision/comment-composer';
import { useWorkbenchMode } from './mode/use-workbench-mode';
import {
  batchChapters, createChapter, createVolume, getChapter, getNavigation, getTree, renameChapter, renameVolume,
  reorderChapters, reorderVolumes, saveChange
} from '../works/writing-client';
import { ApiError } from '../api/client';
import { ChapterTree, type TreeAction } from './chapter-tree';
import { ChapterPanel } from './chapter-panel';
import { ChapterContextDialog } from './chapter-context-dialog';
import { ChapterMetaDialog } from './chapter-meta-dialog';
import { LayoutPresetBar } from './layout-preset-bar';
import { RhythmFooter } from './rhythm-footer';
import { MarkdownImportDialog } from './markdown-import-dialog';
import { SessionRestoreDialog } from './session-restore-dialog';
import { SpeechInputButton } from './speech-input-button';
import {
  defaultPanelForStage,
  presetFromCurrent,
  readLayoutState,
  removeCustomPreset,
  upsertCustomPreset,
  writeLayoutState,
  type LayoutLeftPanel,
  type LayoutPreset,
  type LayoutRightPanel,
  type LayoutState
} from './layout-presets';
import {
  clearSession,
  readSession,
  shouldOfferRestore,
  writeSession,
  type WorkbenchSession
} from './session-restore';
import { parseMarkdownImport, type ImportDraftVolume } from './markdown-import';
import { findJumpTarget, pushRecentChapter } from './chapter-navigation-model';
import {
  clearChapterEditor,
  clearChapterEditorActions,
  getChapterEditorActions,
  publishChapterEditor,
  registerChapterEditorActions
} from './chapter-editor-bridge';
import { FloatingChapterOutline } from './chapter-outline-panel';
import {
  findParagraphByIndex,
  findScrollContainer,
  getResumePoint,
  locateParagraph,
  RESUME_SAVE_INTERVAL_MS,
  saveResumePoint
} from './resume-position';
import { useSessionStats, type SessionCountReport, type SessionStats } from './use-session-stats';
import { useEditorTheme } from './appearance-setting';
import { AppearanceDialog } from './appearance-dialog';
import { WorkReplaceDialog } from './work-replace/work-replace-dialog';
import {
  DEFAULT_PANEL,
  PANEL_LABELS,
  WORKBENCH_PANELS,
  isAuxPanel,
  isPanelKey,
  isPendingGroup,
  nextWorkbenchPanel,
  normalizePanelRequest,
  normalizeStoredPanel,
  type PanelKey,
  type PendingGroup
} from './panel-model';
import { isPanelHotkeyEnabled, resolvePanelHotkey, setPanelHotkeyEnabled } from './panel-hotkeys';
import {
  layoutBandOf,
  planWorkbenchLayout,
  readLayoutMode,
  writeLayoutMode,
  type LayoutMode,
  type RightIntent
} from './layout/layout-plan';
import { useViewportWidth } from './layout/use-viewport-width';
import { planRightRail } from './layout/right-rail-priority';
import { GenerationExtrasBar } from './generation-extras-bar';
import { buildGenerationExtrasPayload, generationExtrasStore } from './recommendation/generation-extras-store';
import { useCommandPalette } from './use-command-palette';
import {
  buildAppPaletteItems,
  buildChapterPaletteItems,
  composePaletteItems,
  readRecentUsage,
  recordRecentUsage,
  type PaletteCommand,
  type RecentEntry
} from './commands/palette-items';
import type { AppCommandUi } from './commands/app-commands';
import { buildEditorPaletteItems, type EditorBridgeRef, type EditorBridgeState } from '../editor/command-bridge';
import { loadPendingCounts, type PendingCounts } from './pending-counts';
import { PendingPanel } from './pending-panel';
import { KnowledgeSummaryPanel } from './knowledge-summary-panel';
import { LinkageSelectionCard } from './linkage-selection-card';
import { PanelCollapseToggle } from './panel-collapse-toggle';
import { EditorModeSlotContext } from '../editor/editor-mode-slot';
import { KnowledgeDrawer, type KnowledgeDrawerHandle } from '../knowledge/knowledge-drawer';
import { knowledgeClient } from '../knowledge/knowledge-client';
import { chapterUrl } from './chapter-url';
import { chapterMarkdownFileName, chapterToMarkdown, downloadTextFile } from './chapter-export';
import { ChapterExportDialog } from './chapter-export-dialog';
import { listComments } from '../revision/collab-client';
import { useChapterAnnotations } from '../annotation/annotation-state';
import { AnnotationPanel } from '../annotation/annotation-panel';
import { findParagraphPosition } from '../annotation/annotation-index';
import { TodoPanel } from '../revision/todo-panel';
import { createAiTask } from '../ai/ai-client';
import { AgentTaskEntrySwitch } from '../agent-task/agent-task-entry-switch';
import { describeEntryLaunchFailure, launchAgentTaskEntry } from '../agent-task/agent-task-entry-adapter';
import { GenerationBar } from './generation-bar';
// M3c-13 A-4：生成态条带（右栏页签条上方一行，生成面板可见时让位）
import { GenerationStrip } from './generation-strip';
import { generationSelectionStore } from './generation-selection';
import type { GenerationSelectionItem } from './generation-selection';
import { buildKnowledgePack } from './knowledge-pack';
import { RecommendationPanel } from './recommendation/recommendation-panel';
import { sceneCharacterIdsForChapter } from './recommendation/scene-characters';
import { AgentPanel } from '../agent/agent-panel';
import { AgentWorkbenchPanel } from '../agent/agent-workbench-panel';
import { PlotWorkspace, PlotStoreProvider } from '../plot/plot-workspace';
import { PlotInspector } from '../plot/plot-inspector';
import { PlotAnchorComposer } from '../plot/plot-anchor-composer';
import { PlotNodeRefs } from '../plot/plot-node-refs';
import { PlotDerivationPanel } from '../plot/plot-derivation-panel';
import { PlotVersionPanel } from '../plot/plot-version-panel';
import { PlotHooksPanel } from '../plot/plot-hooks-panel';
import { plotHooksClient } from '../plot/plot-hooks-client';
import { PlotFactsPanel } from '../plot/plot-facts-panel';
import { ReaderFeedbackPanel } from '../plot/reader-feedback-panel';
import { PlotCausalPanel } from '../plot/plot-causal-panel';
import { PlotHealthPanel } from '../plot/plot-health-panel';
import { PlotTemplatePanel } from '../plot/plot-template-panel';
import { plotFactsClient } from '../plot/plot-facts-client';
// W25a 剧情 §2.8–§2.10：伏笔 / 时间线 / 一致性（一致性入口两处共用同一页面）
import { ForeshadowPanel } from '../plot/foreshadow-panel';
import { foreshadowClient } from '../plot/foreshadow-client';
import { TimelinePanel } from '../plot/timeline-panel';
import { timelineClient } from '../plot/timeline-client';
import { ConsistencyPanel } from '../plot/consistency-panel';
import { consistencyClient } from '../plot/consistency-client';
// F6 剧情推衍聊天室（默认关闭；入口在剧情工作区，面板走右栏辅助视图）
import { ChatRoomPanel } from '../plot/chat-room-panel';
import { chatRoomClient, type ChatRoomClient } from '../plot/chat-room-client';
import type { ChapterHook } from '@storyforge/contracts';
import { plotClient, type PlotClient } from '../plot/plot-client';
import { CharacterWorkspace } from '../character/character-workspace';
import { CharacterRolePanel } from '../character/character-role-panel';
import { characterClient } from '../character/character-client';
import type { ChapterRoleMarkNotice, RoleMark } from '../editor/role-marks';
import '../plot/plot.css';
import '../character/character.css';
import './workbench.css';

// M3c-12 T04：命令面板壳按需加载（palette.enabled 关闭时不下载、不渲染）
const LazyCommandPalette = lazy(() =>
  import('./command-palette').then((mod) => ({ default: mod.CommandPalette })));

export interface WorkbenchClient {
  getTree: typeof getTree;
  createVolume: typeof createVolume;
  renameVolume: typeof renameVolume;
  reorderVolumes: typeof reorderVolumes;
  createChapter: typeof createChapter;
  renameChapter: typeof renameChapter;
  reorderChapters: typeof reorderChapters;
  getChapter: typeof getChapter;
  saveChange: (workId: string, chapterId: string, input: SaveChangeRequest) => ReturnType<typeof saveChange>;
  /** 剧情页签客户端（测试可注入） */
  plot?: PlotClient;
  /** 钩子客户端（M3c-6 T03，测试可注入） */
  plotHooks?: typeof plotHooksClient;
  /** 信息差客户端（M3c-6 T08，测试可注入） */
  plotFacts?: typeof plotFactsClient;
  /** W21：导航聚合与批量操作客户端（测试可注入） */
  getNavigation?: typeof getNavigation;
  batchChapters?: typeof batchChapters;
  /** W25a：伏笔 / 时间线 / 一致性客户端（测试可注入） */
  foreshadow?: typeof foreshadowClient;
  timeline?: typeof timelineClient;
  consistency?: typeof consistencyClient;
  /** F6：剧情推衍聊天室客户端（测试可注入） */
  chatRooms?: ChatRoomClient;
}

// Esc 链当前无其它浮层（菜单/子菜单各自的 Esc 在组件内消费），保持稳定引用
const EMPTY_ESC_STACK = [] as const;

const defaultClient: WorkbenchClient = {
  getTree, createVolume, renameVolume, reorderVolumes, createChapter, renameChapter,
  reorderChapters, getChapter, saveChange, plot: plotClient, getNavigation, batchChapters,
  foreshadow: foreshadowClient, timeline: timelineClient, consistency: consistencyClient,
  chatRooms: chatRoomClient
};

// ────────────────────────────────────────────────────────────────────────────
// M-Ed-5 T03 · 单视图内层组件（key={activeChapterId}）
// 依据：docs/04-功能交付档案/M-Ed-5-多页签编辑/02-技术方案.md §三 §四 §六
//   架构硬约束：useChapterWriter 内部 lease = useRef(options.lease ?? new WriteLease(chapterId, clientId))，
//   useRef 首建即绑定首次 chapterId，故 writer 必须在 key={activeChapterId} 的内层组件中重建，
//   仅改 chapterId prop 无法重建 lease（否则多页签互相覆盖租约）。
//   本组件承载：useChapterWriter + 右键菜单 deps + chapter-info-bar + GenerationBar + EditorPane +
//   selection/scrollTop 快照与恢复（D02/D04/D10）。仅 activeId 页签挂载本组件（D04 单视图）。
//   writer 的 status / conflict / chapter 元数据经 onWriterSync 提升到外层供页头 SaveStatusView /
//   ConflictDialog / 右侧「章节信息」使用；flush/takeover/restoreFromServer/exportRecovery/
//   resolveConflict 经 writerApiRef 外抛。
// ────────────────────────────────────────────────────────────────────────────
/** 提升到外层的 writer 视图状态（不含正文，只含页头/右侧栏需要的元数据） */
export interface WriterViewState {
  status: SaveStatus;
  conflict: WriterConflict | undefined;
  chapterTitle: string | undefined;
  chapterVersion: number;
  readOnly: boolean;
}
/** 外抛给外层的 writer 操作（仅命令，不携带状态） */
export interface WriterApi {
  flush: () => Promise<boolean>;
  takeover: () => Promise<void>;
  restoreFromServer: () => Promise<void>;
  exportRecovery: () => Promise<string>;
  resolveConflict: (doc: ProseMirrorNode) => Promise<void>;
}

interface WorkbenchChapterViewProps {
  workId: string;
  /** 当前激活章节 id（= URL :chapterId，D02 硬约束） */
  chapterId: string;
  client: WorkbenchClient;
  clientId: string;
  /** 切回时恢复的页签快照（docJSON/selection/scrollTop） */
  snapshot: TabViewState | undefined;
  /** 切换前从 editorHandleRef.getView() 读取 docJSON/selection/scrollTop 写回页签 */
  onSaveSnapshot: (snapshot: TabViewState) => void;
  /** 正文变更 → 页签脏标记 */
  onDocumentChange: (dirty: boolean) => void;
  /** 提升 writer.status/conflict/chapter 元数据到外层 */
  onWriterSync: (state: WriterViewState) => void;
  /** 外抛 writer 操作 */
  writerApiRef: MutableRefObject<WriterApi | null>;
  /** 实时快照读取（切换前由外层调用，从 editorHandleRef 读 docJSON/selection/scrollTop） */
  liveSnapshotRef: MutableRefObject<TabViewState | null>;
  /** 页头富文本/Markdown 模式槽容器（EditorModeSlotContext 由外层提供） */
  modeSlotEl: HTMLDivElement | null;
  /** 正文装饰/锚点等 EditorPane 输入 */
  roleMarks: RoleMark[];
  chapterMarks: ChapterRoleMarkNotice[];
  commentAnchors: Comment[];
  /** M-Ed-6：正文批注与知识引用开关与本章聚合（关闭时不渲染边注点） */
  annotationLayerEnabled: boolean;
  annotations: readonly AnnotationRef[] | undefined;
  onOpenAnnotation: (pid: string) => void;
  /** M3c-12：命令面板 × 编辑器桥接（富文本且 view 就绪时注册） */
  commandBridgeRef?: EditorBridgeRef | undefined;
  highlightPid: string | undefined;
  onDismissMark: (mark: RoleMark) => void;
  onOpenComment: (commentId: string) => void;
  switchPanel: (panel: string) => void;
  /** 功能开关 */
  contextMenuEnabled: boolean;
  aiMenuEnabled: boolean;
  selectionBarEnabled: boolean;
  linkageEnabled: boolean;
  perfDecorationsEnabled: boolean;
  /** W22：可发现性首次提示开关（关闭时不挂载提示） */
  selectionDiscoverabilityEnabled: boolean;
  /** W22：段落把手开关（editor.selectionGranularity，关闭时不渲染把手） */
  paragraphHandleEnabled: boolean;
  /** W22：打开右栏角色卡（实体联动，同名纠正后也走这里） */
  onOpenCharacter: (characterId: string) => void;
  /** 剧情锚点可用（决定命令是否渲染） */
  plotTreeExists: boolean;
  setComposer: (payload: CommentComposerPayload | null) => void;
  setAnchorComposer: (payload: PlotAnchorSelectionPayload | null) => void;
  setNodeRefs: (payload: PlotNodeRefsSelectionPayload | null) => void;
  /** 生成前确认条 */
  injectionEnabled: boolean;
  generationSelection: { items: GenerationSelectionItem[]; rejected: GenerationSelectionItem[] };
  startGeneration: () => Promise<void>;
  handleRemoveSelection: (entryId: string) => void;
  /** 打开知识库抽屉（页面统一入口：记录抽屉打开态用于右栏让路） */
  onOpenKnowledge: (entryId?: string) => void;
  /** 章节信息条（章名/字数）—— 树节点不含正文，用轻量 Chapter 摘要 */
  currentChapter: ChapterSummary | undefined;
  renameCurrentChapter: () => void;
  /** 焦点/打字机模式 */
  isFocus: boolean;
  isTypewriter: boolean;
  /** 是否加载完成（决定 EditorPane 是否渲染；未加载时显示加载态） */
  loaded: boolean;
  /** 本章钩子回收章节候选（M3c-6 T03 §6.2）：同作品章节 {id,title} */
  hookChapterOptions: ReadonlyArray<{ id: string; title: string }>;
  /** W19 T09：语音输入开关（关闭时不渲染入口） */
  voiceEnabled: boolean;
  /** W1 5a：打开本章大纲（工具栏入口） */
  onOpenChapterOutline: () => void;
  /** W2 5c：章信息条「检查本章」入口 */
  chapterConsistencyEnabled: boolean;
  onCheckChapter: () => void;
  /** W3 6b：会话统计与上报 */
  sessionStats?: SessionStats | undefined;
  onSessionCount?: ((input: SessionCountReport) => void) | undefined;
  /** W3 6d：阅读模式 */
  readingMode?: boolean | undefined;
  /** W3 6e：章信息条导出入口 */
  chapterExportEnabled?: boolean | undefined;
  onExportChapter?: (() => void) | undefined;
  /** W4 6g：全书替换入口（仅开关开启） */
  onOpenWorkReplace?: (() => void) | undefined;
}

/** 生成选择条目（与 GenerationBar 输入一致） */
interface GenerationEntry {
  entry_id: string;
}

/** 章节信息条所需的轻量章节摘要（树节点形态，无正文 document） */
interface ChapterSummary {
  id: string;
  title: string;
  word_count?: number | undefined;
}

function WorkbenchChapterView(props: WorkbenchChapterViewProps) {
  const {
    workId, chapterId, client, clientId, snapshot, onSaveSnapshot, onDocumentChange,
    onWriterSync, writerApiRef, liveSnapshotRef, modeSlotEl, roleMarks, chapterMarks, commentAnchors,
    annotationLayerEnabled, annotations, onOpenAnnotation, commandBridgeRef,
    highlightPid, onDismissMark, onOpenComment, switchPanel, contextMenuEnabled,
    aiMenuEnabled, selectionBarEnabled, linkageEnabled, perfDecorationsEnabled,
    selectionDiscoverabilityEnabled, paragraphHandleEnabled, onOpenCharacter,
    plotTreeExists, setComposer, setAnchorComposer, setNodeRefs,
    injectionEnabled, generationSelection, startGeneration, handleRemoveSelection,
    onOpenKnowledge, currentChapter, renameCurrentChapter, isFocus, isTypewriter, loaded,
    voiceEnabled,
    hookChapterOptions,
    onOpenChapterOutline,
    chapterConsistencyEnabled,
    onCheckChapter,
    sessionStats,
    onSessionCount,
    readingMode = false,
    chapterExportEnabled = false,
    onExportChapter,
    onOpenWorkReplace
  } = props;

  // writer：key={chapterId} 保证每次激活章节都重建（lease 绑定首次 chapterId，硬约束）
  const writer = useChapterWriter({
    workId, chapterId, clientId,
    loadChapter: () => client.getChapter(workId, chapterId),
    saveChange: client.saveChange
  });

  // 页签脏标记（T04 对接；EditorPane onDocument 每帧触发，用是否「有未落盘写入」判定）
  const hasPendingWrites =
    writer.status === 'local_saving' || writer.status === 'syncing'
    || writer.status === 'offline_pending' || writer.status === 'save_failed';
  useEffect(() => { onDocumentChange(hasPendingWrites); }, [hasPendingWrites, onDocumentChange]);

  // 提升 writer 视图状态到外层（页头 SaveStatusView / ConflictDialog / 右侧章节信息）
  useEffect(() => {
    onWriterSync({
      status: writer.status,
      conflict: writer.conflict,
      chapterTitle: writer.chapter?.title,
      chapterVersion: writer.chapter?.version ?? 0,
      readOnly: writer.readOnly
    });
  }, [writer.status, writer.conflict, writer.chapter?.title, writer.chapter?.version, writer.readOnly, onWriterSync]);

  // 外抛 writer 操作命令（flush 包装为 boolean，供页签切换/关闭门禁；takeover/restore/export/resolve 原样）
  useEffect(() => {
    writerApiRef.current = {
      flush: () => writer.flushAndWait({ timeoutMs: SWITCH_FLUSH_TIMEOUT_MS })
        .then((result) => result.status === 'confirmed')
        .catch(() => false),
      takeover: () => writer.takeover(),
      restoreFromServer: () => writer.restoreFromServer(),
      exportRecovery: () => writer.exportRecovery(),
      resolveConflict: (doc) => writer.resolveConflict(doc)
    };
    return () => { writerApiRef.current = null; };
  }, [writer, writerApiRef]);

  // 编辑器句柄：切换前读 selection/scrollTop/docJSON 写回页签快照
  const editorHandleRef = useRef<ProseMirrorEditorHandle>(null);
  // W1：一致性面板「统一为规范名」→ 查找条预填
  const [findRequest, setFindRequest] = useState<{ query: string; replacement: string; expand: boolean; nonce: number } | null>(null);

  // W1 5a/5c：向工作台外层发布活动章正文与光标位置（左栏大纲/一致性读取）
  useEffect(() => {
    const publish = (): void => {
      const view = editorHandleRef.current?.getView();
      publishChapterEditor({
        chapterId,
        document: writer.document,
        cursorPos: view?.state.selection.from ?? 0,
        readOnly: writer.readOnly
      });
    };
    publish();
    window.document.addEventListener('selectionchange', publish);
    return () => {
      window.document.removeEventListener('selectionchange', publish);
      clearChapterEditor(chapterId);
    };
  }, [chapterId, writer.document, writer.readOnly, loaded]);

  // W1 5a/5c：注册跳转、聚焦与预填查找动作；卸载时清空，避免外层持用失效视图
  useEffect(() => {
    registerChapterEditorActions({
      jumpToBlock: (pos: number) => {
        const handle = editorHandleRef.current;
        const view = handle?.getView();
        if (!handle || !view) return;
        const clamped = Math.max(0, Math.min(pos, view.state.doc.content.size));
        handle.focusAt(clamped);
        try {
          const $pos = view.state.doc.resolve(clamped);
          const blockPos = $pos.depth > 0 ? $pos.before($pos.depth) : 0;
          const dom = view.nodeDOM(blockPos);
          if (dom instanceof HTMLElement) {
            let scroller: HTMLElement | null = view.dom as HTMLElement;
            while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
              scroller = scroller.parentElement;
            }
            if (scroller) scroller.scrollTop = dom.offsetTop - scroller.clientHeight / 2;
            else dom.scrollIntoView({ block: 'center' });
          }
        } catch {
          // 布局异常时只保留 focusAt 的光标落点
        }
      },
      focus: () => editorHandleRef.current?.getView()?.focus(),
      jumpToParagraphOffset: (pid: string | null, offset: number, length: number) => {
        const view = editorHandleRef.current?.getView();
        if (!view) return;
        if (!pid) {
          editorHandleRef.current?.focusAt(0);
          return;
        }
        const textStart = findParagraphPosition(view.state.doc, pid);
        if (textStart === undefined) {
          // pid 失效：退回最近段落而不是章首（§6.4 / 6a 同一降级口径）
          editorHandleRef.current?.focusAt(Math.min(1, view.state.doc.content.size));
          showToast('上次位置已失效，已回到最近段落', { durationMs: 3000 });
          return;
        }
        const size = view.state.doc.content.size;
        const from = Math.max(0, Math.min(textStart + offset, size));
        const to = Math.max(from, Math.min(from + length, size));
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)).scrollIntoView());
        view.focus();
      },
      openFind: (query: string, replacement: string) => {
        setFindRequest({ query, replacement, expand: true, nonce: Date.now() });
      }
    });
    return () => clearChapterEditorActions();
  }, [chapterId]);

  // W3 6a：上次编辑位置（本机、按作品+章节）。每 5 秒输入节流 + 失焦/卸载前保存。
  const resumeEnabled = readFeatureFlag('editor.resumePosition');
  const lastResumeSaveRef = useRef(0);
  const saveResume = useCallback((): void => {
    if (!resumeEnabled) return;
    const view = editorHandleRef.current?.getView();
    if (!view) return;
    const located = locateParagraph(view.state.doc, view.state.selection.from);
    const scroller = findScrollContainer(view.dom);
    const size = Math.max(1, view.state.doc.content.size);
    saveResumePoint({
      work_id: workId,
      chapter_id: chapterId,
      pid: located.pid,
      offset: located.offset,
      paragraph_index: located.paragraphIndex,
      scroll_top: scroller?.scrollTop ?? 0,
      percent: Math.round((Math.min(located.from, size) / size) * 100)
    });
    lastResumeSaveRef.current = Date.now();
  }, [resumeEnabled, workId, chapterId]);

  useEffect(() => {
    if (!resumeEnabled || !loaded) return;
    const timer = setInterval(saveResume, RESUME_SAVE_INTERVAL_MS);
    const onBlur = (): void => saveResume();
    const onBeforeUnload = (): void => saveResume();
    window.addEventListener('blur', onBlur);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      clearInterval(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('beforeunload', onBeforeUnload);
      saveResume();
    };
  }, [resumeEnabled, loaded, saveResume]);

  // 深链带 pid 时以深链为准（§7.1）；否则恢复上次段落与滚动位置。
  useEffect(() => {
    if (!resumeEnabled || !loaded || highlightPid) return;
    const point = getResumePoint(workId, chapterId);
    if (!point) return;
    let cancelled = false;
    let frame = 0;
    const attempt = (): void => {
      if (cancelled) return;
      const view = editorHandleRef.current?.getView();
      if (!view) {
        if (frame < 60) {
          frame += 1;
          requestAnimationFrame(attempt);
        }
        return;
      }
      const scroller = findScrollContainer(view.dom);
      if (point.pid) {
        const textStart = findParagraphPosition(view.state.doc, point.pid);
        if (textStart !== undefined) {
          const from = Math.max(0, Math.min(textStart + point.offset, view.state.doc.content.size));
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from)).scrollIntoView());
          view.focus();
        } else {
          const fallback = findParagraphByIndex(view.state.doc, point.paragraph_index);
          if (fallback !== undefined) {
            editorHandleRef.current?.focusAt(fallback);
            showToast('上次位置已失效，已回到最近段落', { durationMs: 3000 });
          }
        }
      } else {
        const fallback = findParagraphByIndex(view.state.doc, point.paragraph_index);
        if (fallback !== undefined) editorHandleRef.current?.focusAt(fallback);
      }
      if (scroller) scroller.scrollTop = point.scroll_top;
    };
    const raf = requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [resumeEnabled, loaded, workId, chapterId, highlightPid]);

  // 切回恢复的 initialDocument：优先页签快照 docJSON，回退 writer.document（首载）
  const initialDocument = useMemo(() => {
    if (snapshot?.docJSON !== undefined) {
      try { return parseDocument(snapshot.docJSON) as unknown as ProseMirrorNode; } catch { /* 快照损坏回退权威 */ }
    }
    return writer.document;
  }, [snapshot?.docJSON, writer.document]);

  // 选区/滚动恢复（D02）：view 就绪后按快照设置 selection + scrollTop。
  // 在 useEffect 里读 editorHandleRef.current（ProseMirrorEditor 挂载后才赋值），
  // 用 rAF 等一轮确保 view 已建立；恢复后清理引用，避免重复触发。
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!snapshot || restoredRef.current) return;
    const frame = requestAnimationFrame(() => {
      const view = editorHandleRef.current?.getView();
      if (!view) return;
      restoredRef.current = true;
      const { from, to } = snapshot.selection ?? { from: 1, to: 1 };
      try {
        const sel = TextSelection.create(view.state.doc, Math.max(0, from), Math.min(to, view.state.doc.content.size));
        view.dispatch(view.state.tr.setSelection(sel));
      } catch { /* 选区越界回退默认（光标置顶） */ }
      // 滚动容器：ProseMirror 编辑区外层 overflow 容器（workbench.css .workbench-center 滚动），
      // 直接找 .ProseMirror 的最近可滚动祖先；找不到则回退 scrollDOM。
      let scroller: HTMLElement | null = view.dom as HTMLElement;
      while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
        const parent: HTMLElement | null = scroller.parentElement;
        if (!parent) break;
        scroller = parent;
      }
      if (scroller && snapshot.scrollTop > 0) scroller.scrollTop = snapshot.scrollTop;
      onSaveSnapshot({
        docJSON: snapshot.docJSON, selection: snapshot.selection, scrollTop: snapshot.scrollTop
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [snapshot, onSaveSnapshot, editorHandleRef]);

  // 实时快照：EditorPane 每次视图更新后写入 liveSnapshotRef，供外层切换前同步读取（D02/D03）。
  useEffect(() => {
    const view = editorHandleRef.current?.getView();
    if (!view) return;
    const { from, to } = view.state.selection;
    let scroller: HTMLElement | null = view.dom as HTMLElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
      const parent: HTMLElement | null = scroller.parentElement;
      if (!parent) break;
      scroller = parent;
    }
    liveSnapshotRef.current = {
      docJSON: view.state.doc.toJSON(),
      selection: { from, to },
      scrollTop: scroller?.scrollTop ?? 0
    };
  }, [editorHandleRef, liveSnapshotRef, writer.document]);
  // 卸载时清空，避免切走页签后外层读到陈旧快照
  useEffect(() => () => { liveSnapshotRef.current = null; }, [liveSnapshotRef]);

  // 右键菜单依赖（T08/T09/T10）：打开瞬间读取版本号作为快照 baseVersion（C8）
  const versionRef = useRef(0);
  versionRef.current = writer.chapter?.version ?? 0;
  const menuSaveState: SaveState = writer.status === 'conflict' ? 'conflict'
    : writer.status === 'recovering' ? 'recovering'
      : writer.status === 'local_saving' || writer.status === 'syncing' ? 'saving'
        : 'saved';
  // W22 选区菜单：语义化/实体联动独立灰度；索引走「服务端为主 + 本地持久化兜底」
  const selectionSemanticEnabled = readFeatureFlag('editor.selectionSemantic');
  const selectionEntityEnabled = readFeatureFlag('editor.selectionEntity');
  const selectionIndex = useSelectionIndex(workId, selectionSemanticEnabled || selectionEntityEnabled);
  const menuDeps = useMemo<EditorMenuHostDeps>(() => ({
    workId,
    chapterId,
    readonly: writer.readOnly,
    saveState: menuSaveState,
    aiTaskRunning: false,
    capabilities: { knowledge: false, recommend: false, roleMarks: roleMarks.length > 0, aiMenu: aiMenuEnabled },
    getBaseVersion: () => versionRef.current,
    openCommentComposer: (payload) => setComposer(payload),
    showToast,
    showUndoBar,
    // 剧情锚点命令（T15）：无树时 hidden（D22）
    plotAnchorAvailable: plotTreeExists,
    openPlotAnchorComposer: (payload) => setAnchorComposer(payload),
    openPlotNodeRefs: (payload) => setNodeRefs(payload),
    // W22 实体联动：索引 + 四项动作（未接线时命令 hidden）
    selectionSemanticEnabled,
    selectionEntityEnabled,
    ...(selectionIndex
      ? {
          selectionIndex: {
            characters: selectionIndex.characters,
            knowledge: selectionIndex.knowledge,
            thresholds: selectionIndex.thresholds
          }
        }
      : {}),
    openCharacterCard: (payload) => {
      if (payload.id) onOpenCharacter(payload.id);
    },
    openCharacterRelations: (payload) => {
      if (payload.id) onOpenCharacter(payload.id);
    },
    openKnowledgeEntry: (payload) => {
      onOpenKnowledge(payload.id);
    },
    addKnowledgeToGeneration: (payload) => {
      const entry = selectionIndex?.knowledge.find((item) => item.id === payload.id);
      if (!entry) return;
      generationSelectionStore.dispatch({
        type: 'ADD',
        items: [{ entry_id: entry.id, title: entry.title, entry_type: entry.entry_type }]
      });
      showToast(`已加入本轮生成：${entry.title}`, { durationMs: 2000 });
    }
    // startAiTask 由 EditorPane 用 useSelectionTask 包装（T24/T25），此处不直接发任务
  }), [
    workId,
    chapterId,
    writer.readOnly,
    menuSaveState,
    roleMarks.length,
    aiMenuEnabled,
    plotTreeExists,
    selectionSemanticEnabled,
    selectionEntityEnabled,
    selectionIndex,
    onOpenCharacter,
    onOpenKnowledge
  ]);

  // 未加载完成：显示加载态（EditorPane 需要 writer.document 有效才渲染）
  if (!loaded) {
    return <p role="status" className="chapter-view-loading">正在加载章节…</p>;
  }

  return (
    <>
      {/* M3c-5 T10：生成前确认条 —— 本轮从知识库抽屉「加入生成」的条目；开关关闭或无选择时不渲染 */}
      {injectionEnabled && generationSelection.items.length > 0 && (
        <GenerationBar
          workId={workId}
          selection={generationSelection.items}
          rejectedCount={generationSelection.rejected.length}
          onGenerate={startGeneration}
          onOpenDrawer={() => onOpenKnowledge()}
          onClear={() => generationSelectionStore.dispatch({ type: 'CLEAR' })}
          onRemove={handleRemoveSelection}
          onGenerateStarted={() => undefined}
          onGenerateSuccess={() => generationSelectionStore.dispatch({ type: 'CLEAR' })}
        />
      )}
      {/* 需求4：正文区章节信息模块 —— 章名（视觉强调，双击重命名）+ 本章字数，左对齐 */}
      <div className="chapter-info-bar" aria-label="章节信息">
        <h2 className="chapter-info-bar__title" title={currentChapter?.title ?? ''}>
          {/* 标题重命名：鼠标双击 / 键盘 Enter·F2 均可触发；h2 保留标题语义 */}
          <button
            type="button"
            className="chapter-info-bar__title-button"
            onDoubleClick={renameCurrentChapter}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); renameCurrentChapter(); }
            }}
          >{currentChapter?.title ?? '正在读取章节'}</button>
        </h2>
        <span className="chapter-info-bar__words">本章 {currentChapter?.word_count ?? 0} 字</span>
        {chapterConsistencyEnabled ? (
          <button type="button" className="chapter-info-bar__check" onClick={onCheckChapter}>
            检查本章
          </button>
        ) : null}
        {chapterExportEnabled ? (
          <button type="button" className="chapter-info-bar__check" onClick={onExportChapter}>
            导出本篇
          </button>
        ) : null}
        {/* W19 T09：语音输入 → 直接写入当前光标；不支持时按钮禁用并提示系统输入法 */}
        <SpeechInputButton
          enabled={voiceEnabled}
          onText={(text) => {
            const view = editorHandleRef.current?.getView();
            if (!view) return;
            const { from, to } = view.state.selection;
            view.dispatch(view.state.tr.insertText(text, from, to).scrollIntoView());
          }}
        />
      </div>
      {/* W22 可发现性：首次使用一次轻提示（可关闭，不重复；开关关闭时不渲染） */}
      {selectionDiscoverabilityEnabled && <SelectionDiscoveryHint />}
      <EditorPane
        key={chapterId}
        initialDocument={initialDocument} readOnly={writer.readOnly}
        chapterId={chapterId} menu={menuDeps} contextMenuEnabled={contextMenuEnabled}
        isFocus={isFocus} typewriter={isTypewriter} selectionBar={selectionBarEnabled}
        linkageEnabled={linkageEnabled} perfDecorationsEnabled={perfDecorationsEnabled}
        paragraphHandleEnabled={paragraphHandleEnabled}
        highlightPid={highlightPid}
        documentVersion={writer.chapter?.version ?? 0}
        hasPendingWrites={hasPendingWrites}
        onAiAccepted={async () => { await writer.restoreFromServer(); }}
        roleMarks={roleMarks} chapterMarks={chapterMarks}
        onDismissMark={onDismissMark}
        commentAnchors={commentAnchors}
        onOpenComment={onOpenComment}
        annotationLayerEnabled={annotationLayerEnabled}
        annotations={annotations}
        onOpenAnnotation={onOpenAnnotation}
        commandBridgeRef={commandBridgeRef}
        onOpenChapterOutline={onOpenChapterOutline}
        findRequest={findRequest}
        sessionStats={sessionStats}
        onSessionCount={onSessionCount}
        readingMode={readingMode}
        onOpenCharacter={onOpenCharacter}
        {...(onOpenWorkReplace ? { onOpenWorkReplace } : {})}
        onDocument={(operations, next) => {
          void writer.append(operations, next);
          if (resumeEnabled && Date.now() - lastResumeSaveRef.current >= RESUME_SAVE_INTERVAL_MS) {
            setTimeout(saveResume, 0);
          }
        }}
        onMarkdownDraft={writer.saveMarkdownDraft}
        editorHandleRef={editorHandleRef}
        hookChapterOptions={hookChapterOptions}
      />
    </>
  );
}

interface PanelState {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  // W20 T01/T07：按面板记忆宽度与滚动位置，切换面板各自恢复
  panelWidths: Record<string, number>;
  panelScroll: Record<string, number>;
}
/** 固定壳占宽：ModuleLayout 左侧共享导航工具栏预留 64px（布局避让 §一「已占用宽度」） */
const MODULE_SHELL_WIDTH = 64;
const defaults: PanelState = {
  leftWidth: 264, rightWidth: 280, leftCollapsed: false, rightCollapsed: false,
  panelWidths: {}, panelScroll: {}
};
// 只接受合法区间内的持久化宽度，损坏数据回退默认值
function readWidthMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && value >= 220 && value <= 420) out[key] = value;
  }
  return out;
}
function readPanelState(workId: string): PanelState {
  try {
    const value = JSON.parse(localStorage.getItem(`storyforge-workbench:${workId}`) ?? '{}') as Partial<PanelState>;
    return {
      leftWidth: typeof value.leftWidth === 'number' && value.leftWidth >= 200 && value.leftWidth <= 400 ? value.leftWidth : 264,
      rightWidth: typeof value.rightWidth === 'number' && value.rightWidth >= 220 && value.rightWidth <= 420 ? value.rightWidth : 280,
      leftCollapsed: value.leftCollapsed === true,
      rightCollapsed: value.rightCollapsed === true,
      panelWidths: readWidthMap(value.panelWidths),
      panelScroll: readWidthMap(value.panelScroll)
    };
  } catch { return defaults; }
}

interface Props { client?: WorkbenchClient }

// key 让章节切换时旧 hook 先完成卸载 flush，再为新章节建租约与恢复状态
export function WorkbenchRoute({ client = defaultClient }: Props) {
  const { workId = '', chapterId = '' } = useParams();
  return <WorkbenchPage key={workId} client={client} />;
}

export function WorkbenchPage({ client = defaultClient }: Props) {
  const { workId = '', chapterId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tree, setTree] = useState<TreeResponse>();
  const [error, setError] = useState('');
  const [panels, setPanels] = useState<PanelState>(() => readPanelState(workId));
  // 布局避让：作者偏好的右栏布局模式（wb.right.layoutMode，缺省 auto）
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() => readLayoutMode());
  // 知识库抽屉是否打开（互斥让路：抽屉打开时右栏临时收条带，关闭后按用户意图恢复）
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  // 窄屏右栏浮层是否由用户显式打开（会话态，不持久化；避免窄屏首屏自动弹浮层）
  const [rightOverlayOpen, setRightOverlayOpen] = useState(false);
  // W4 出入场对称：浮层关闭后保留 DOM 播退场（is-closing），定时器卸载（jsdom 不派发 animationend）；
  // 退场中重新打开必须取消退场。时长与 workbench.css 退场动画（--duration-base）一致。
  const [rightOverlayClosing, setRightOverlayClosing] = useState(false);
  const rightOverlayCloseTimerRef = useRef<number | null>(null);
  // 用户显式展开右栏后钉住右侧，由左栏承担退让（跨面协议 §八 开放问题 1）
  const [rightPinned, setRightPinned] = useState(false);
  // 生成态条带（五级优先级 ①）由 GenerationStrip 上报，供右栏槽位排序使用
  const [generationState, setGenerationState] = useState<'generating' | 'error' | null>(null);
  const viewportWidth = useViewportWidth();
  const [clientId] = useState(() => crypto.randomUUID());
  const [exporting, setExporting] = useState(false);
  // W3 6e：导出预览弹窗
  const exportPreviewEnabled = readFeatureFlag('editor.chapterExport');
  const [exportTarget, setExportTarget] = useState<{ chapterId: string; title: string } | null>(null);
  // W4 6g：全书替换（默认关；5b 稳定一个发布周期后才开）
  const workReplaceEnabled = readFeatureFlag('editor.workReplace');
  const [workReplaceOpen, setWorkReplaceOpen] = useState(false);
  // W3 6b：会话统计（跨章节、离开作品清零）
  const sessionStatsEnabled = readFeatureFlag('editor.sessionStats');
  const sessionTracker = useSessionStats(sessionStatsEnabled);
  // W3 6d：阅读模式（隐藏工具栏/状态栏/侧栏，只读展示；Esc 退出并恢复进入前模式）
  const readingModeEnabled = readFeatureFlag('editor.readingMode');
  const [reading, setReading] = useState(false);
  const readingPrevRef = useRef<{ focus: boolean; typewriter: boolean; scrollTop: number } | null>(null);
  // W3 6f：纸感主题（仅正文；偏好本机保存）
  const paperThemeEnabled = readFeatureFlag('editor.paperTheme');
  const [editorTheme, setEditorTheme] = useEditorTheme(paperThemeEnabled);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  useEffect(() => {
    if (sessionStatsEnabled) sessionTracker.reset();
    // 只在作品切换/开关变化时清零
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, sessionStatsEnabled]);
  // 页头「编辑模式切换」挂载点：state 承载，供 EditorPane 通过 context 拿到容器后 portal 富文本/Markdown 按钮
  const [modeSlotEl, setModeSlotEl] = useState<HTMLDivElement | null>(null);
  const leftDialog = useRef<HTMLDialogElement>(null);
  const knowledgeDrawer = useRef<KnowledgeDrawerHandle>(null);
  const rightRailRef = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  // 面板宽度拖动高频触发 onChange：用 rAF 把 setPanels 合并到每帧一次，并把 localStorage 写入移出 setState updater 且防抖，
  // 否则每次拖动都会同步阻塞主线程（实测约 12.6ms/次，超过 60fps 一帧预算）导致布局掉帧闪烁。
  const latestPanels = useRef(panels);
  const pendingPanels = useRef<Partial<PanelState> | undefined>(undefined);
  const panelFrame = useRef<number | undefined>(undefined);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const writerApiRef = useRef<WriterApi | null>(null);
  // M-Ed-5 T03：writer 视图状态提升（页头 SaveStatusView / ConflictDialog / 右侧章节信息共用）
  const [writerView, setWriterView] = useState<WriterViewState>({
    status: 'local_saving', conflict: undefined, chapterTitle: undefined, chapterVersion: 0, readOnly: false
  });
  const writerStatus: SaveStatus = writerView.status;
  const writerConflict = writerView.conflict;

  // M-Ed-5 T03：多页签开关（D08 默认关；关时行为与单页签完全一致）
  const multiTab = readFeatureFlag('editor.multiTab');

  // W21 章节导航开关（各切片独立，默认全关；关闭时保持旧章节树与知识库抽屉）
  const navHealthEnabled = readFeatureFlag('nav.health');
  const navPanelsEnabled = readFeatureFlag('nav.panels');
  const navSearchEnabled = readFeatureFlag('nav.search');
  const navBatchEnabled = readFeatureFlag('nav.batch');
  const navMetaEnabled = readFeatureFlag('nav.meta');
  const navLinkageEnabled = readFeatureFlag('nav.linkage');
  const navKeyboardEnabled = readFeatureFlag('nav.keyboard');
  const [navigation, setNavigation] = useState<WorkNavigationResponse>();
  const [pendingCounts, setPendingCounts] = useState<PendingCounts | null>(null);
  const [contextChapter, setContextChapter] = useState<{ id: string; title: string } | null>(null);
  const [metaChapter, setMetaChapter] = useState<{ id: string; title: string; stage: ChapterStage; wordTarget: number } | null>(null);

  // W19 工作台六项开关（各切片独立，默认全关；关闭时保持旧工作台行为）
  const wbLayoutEnabled = readFeatureFlag('workbench.layout');
  const wbSessionEnabled = readFeatureFlag('workbench.session');
  const wbStageEnabled = readFeatureFlag('workbench.stage');
  const wbRhythmEnabled = readFeatureFlag('workbench.rhythm');
  const wbImportEnabled = readFeatureFlag('workbench.import');
  const wbVoiceEnabled = readFeatureFlag('workbench.voice');
  // W1 5a：章内大纲（默认关）；Ctrl+Alt+O 或编辑器工具栏打开
  const chapterOutlineEnabled = readFeatureFlag('editor.chapterOutline');
  const [outlineNonce, setOutlineNonce] = useState(0);
  const [floatingOutlineOpen, setFloatingOutlineOpen] = useState(false);
  const [leftTab, setLeftTab] = useState<LayoutLeftPanel>('chapters');
  const [layoutState, setLayoutState] = useState<LayoutState>(() => readLayoutState());
  const [importDraft, setImportDraft] = useState<ImportDraftVolume[] | null>(null);
  const [sessionRestore, setSessionRestore] = useState<WorkbenchSession | null>(null);
  const sessionChecked = useRef(false);
  const focusStartedAt = useRef(Date.now());
  // 会话基线：首次进入某章时记录字数，用于「本次会话字数」
  const rhythmBaseline = useRef(new Map<string, number>());

  // 章节标题解析（页签打开/恢复用）：优先已加载树，回退「章节 N」占位
  const getChapterTitle = useCallback((chapterId: string): string => {
    return tree?.chapters.find((c) => c.id === chapterId)?.title ?? '章节';
  }, [tree]);

  // 切换前 flush 当前激活页签（D03）：writer.flushAndWait({timeoutMs:2000}) 成功才切。
  // 由内层 writerApiRef 提供；未挂载（如首载中）视为可切。
  const flushActive = useCallback(async (): Promise<boolean> => {
    const api = writerApiRef.current;
    if (!api) return true;
    return api.flush();
  }, []);

  const editorTabs = useEditorTabs({
    workId,
    activeChapterId: chapterId,
    initialChapterId: chapterId,
    getChapterTitle,
    flushActive
  });
  const tabsActiveId = editorTabs.activeId;
  const activeChapterId = multiTab ? (tabsActiveId ?? chapterId) : chapterId;

  // M-Ed-5 T03：切换前从活跃 EditorPane 读取 docJSON/selection/scrollTop 写回页签快照。
  // liveSnapshotRef 由内层 WorkbenchChapterView 在 EditorPane 就绪后挂载（读 editorHandleRef）。
  const liveSnapshotRef = useRef<TabViewState | null>(null);
  const snapshotActive = useCallback(() => {
    const snap = liveSnapshotRef.current;
    if (snap) editorTabs.saveSnapshot(activeChapterId, snap);
  }, [editorTabs, activeChapterId]);

  const loadTree = useCallback(async () => {
    try { setTree(await client.getTree(workId)); setError(''); }
    catch (cause) {
      // 未在作品库选择作品（或作品已被删除）直接进入工作台时，workId 无效返回 404，
      // 默认回到作品库，而不是停留在报错的工作台页面。
      if (cause instanceof ApiError && cause.status === 404) { navigate('/works', { replace: true }); return; }
      setError(cause instanceof Error ? cause.message : '作品结构加载失败');
    }
  }, [client, workId]);
  useEffect(() => { void loadTree(); }, [loadTree]);

  // W21 T01：导航聚合独立于章节列表；开关关闭或接口 404 时静默降级为无徽标。
  const loadNavigation = useCallback(async () => {
    if (!navHealthEnabled) { setNavigation(undefined); return; }
    try { setNavigation(await (client.getNavigation ?? getNavigation)(workId)); }
    catch { setNavigation(undefined); }
  }, [client, navHealthEnabled, workId]);
  useEffect(() => { void loadNavigation(); }, [loadNavigation, tree]);

  // W21 T04：Ctrl+G 跳章（输入序号或标题）；焦点在输入/编辑器内时不拦截
  useEffect(() => {
    if (!navSearchEnabled || !tree) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLocaleLowerCase() !== 'g' || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      const input = window.prompt('跳转章节：输入序号或标题');
      if (!input) return;
      const chapterId = findJumpTarget(tree, input);
      if (!chapterId) { showToast('没有找到匹配的章节'); return; }
      setNavigationRecent(chapterId);
      if (multiTab) {
        const result = editorTabs.open(chapterId);
        if (!result.ok && result.reason === 'limit_reached') {
          showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
        }
      } else {
        navigate(chapterUrl(workId, chapterId));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorTabs, multiTab, navSearchEnabled, navigate, tree, workId]);

  function setNavigationRecent(chapterId: string): void {
    pushRecentChapter(chapterId);
  }

  // M3c-6 T03：章末钩子数据（章节树徽标 + 作品级钩子面板共用）。
  // 开关关闭或 API 404（PLOT_HOOKS 关）时静默降级为空，不报错、不阻塞树展示。
  const [chapterHooks, setChapterHooks] = useState<Record<string, ChapterHook[]>>({});
  const hookApi = client.plotHooks ?? plotHooksClient;
  useEffect(() => {
    if (!readFeatureFlag('plot.hooks') || !tree) return;
    let cancelled = false;
    async function loadHooks(): Promise<void> {
      try {
        const result = await hookApi.listWorkHooks(workId);
        if (cancelled) return;
        const byChapter: Record<string, ChapterHook[]> = {};
        for (const hook of result.hooks) {
          (byChapter[hook.chapter_id] ??= []).push(hook);
        }
        setChapterHooks(byChapter);
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof ApiError && cause.code === 'PLOT_HOOKS_DISABLED') return;
        // 钩子加载失败静默降级（徽标/面板各自也有 catch），不污染树
      }
    }
    void loadHooks();
    return () => { cancelled = true; };
  }, [workId, tree, hookApi]);

  // M-Ed-5 T05（D07）：tree 就绪后恢复 sessionStorage['editor.tabs'] 页签列表与活动页签。
  //   恢复出的活动页签与 URL :chapterId 不一致时导航替换（硬约束：:chapterId 恒等于 active 页签）。
  //   multiTab 关闭时不恢复（D08 关时行为与单页签一致）。
  useEffect(() => {
    if (!tree || !multiTab) return;
    const restoredActive = editorTabs.restore();
    if (restoredActive && restoredActive !== chapterId) {
      navigate(chapterUrl(workId, restoredActive), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, multiTab, chapterId, workId, navigate]);

  // 角色归档段落标记（T39）：按章节读取命中段落，作为编辑器装饰层数据源；失败静默降级为无标记
  const [roleMarks, setRoleMarks] = useState<RoleMark[]>([]);
  const [chapterMarks, setChapterMarks] = useState<ChapterRoleMarkNotice[]>([]);
  const loadRoleMarks = useCallback(async () => {
    if (!workId || !activeChapterId) {
      setRoleMarks([]);
      setChapterMarks([]);
      return;
    }
    try {
      const marks = await characterClient.getChapterRoleMarks(workId, activeChapterId);
      setRoleMarks(
        marks.paragraph_marks
          .filter((mark) => mark.status === 'active')
          .map((mark) => ({ pid: mark.paragraph_pid, label: `${mark.character_name}（${mark.matched_name}）`, anchorId: mark.id }))
      );
      setChapterMarks(marks.chapter_marks.map((mark) => ({ label: mark.label })));
    } catch {
      setRoleMarks([]);
      setChapterMarks([]);
    }
  }, [workId, activeChapterId]);
  useEffect(() => { void loadRoleMarks(); }, [loadRoleMarks]);

  // 评论锚点内联装饰（T05）：与右侧评论面板共用同一份数据源。
  // 首次进入工作台即拉取，正文标记与评论面板无需重复请求；失败静默降级为无标记。
  const [commentAnchors, setCommentAnchors] = useState<Comment[]>([]);
  const loadComments = useCallback(async () => {
    if (!workId || !activeChapterId) {
      setCommentAnchors([]);
      return;
    }
    try {
      const result = await listComments(workId, activeChapterId);
      setCommentAnchors(result.comments);
    } catch {
      setCommentAnchors([]);
    }
  }, [workId, activeChapterId]);
  useEffect(() => { void loadComments(); }, [loadComments]);

  // 焦点/打字机模式（T11/T12）：根节点挂 class，Ctrl+\ / Ctrl+Shift+\ 切换，Esc 链退出
  const mode = useWorkbenchMode({
    saveState: writerStatus,
    leftExpanded: !panels.leftCollapsed,
    rightExpanded: !panels.rightCollapsed,
    escStack: EMPTY_ESC_STACK
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '\\' || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      event.preventDefault();
      if (event.shiftKey) mode.toggleTypewriter();
      else mode.toggleFocus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode.toggleFocus, mode.toggleTypewriter]);

  // W1 5a：打开本章大纲。普通模式展开左栏「大纲」；焦点模式用 240px 浮层不挤压正文。
  const openChapterOutline = useCallback((): void => {
    if (!chapterOutlineEnabled) return;
    if (mode.isFocus) {
      setFloatingOutlineOpen(true);
      return;
    }
    setFloatingOutlineOpen(false);
    setOutlineNonce((nonce) => nonce + 1);
    if (wbLayoutEnabled) {
      setLeftTab('outline');
      updatePanels({ leftCollapsed: false });
    }
  }, [chapterOutlineEnabled, mode.isFocus, wbLayoutEnabled]);

  // W1 5a：Ctrl+Alt+O（与既有 Ctrl+\ 等快捷键不冲突）
  useEffect(() => {
    if (!chapterOutlineEnabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.key.toLowerCase() !== 'o') return;
      event.preventDefault();
      openChapterOutline();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [chapterOutlineEnabled, openChapterOutline]);

  const enterReading = useCallback((): void => {
    if (!readingModeEnabled) return;
    const center = window.document.querySelector<HTMLElement>('.workbench-center');
    readingPrevRef.current = {
      focus: mode.isFocus,
      typewriter: mode.isTypewriter,
      scrollTop: center?.scrollTop ?? 0
    };
    setReading(true);
  }, [readingModeEnabled, mode.isFocus, mode.isTypewriter]);

  const exitReading = useCallback((): void => {
    const previous = readingPrevRef.current;
    readingPrevRef.current = null;
    setReading(false);
    if (previous?.focus && !mode.isFocus) mode.toggleFocus();
    if (previous?.typewriter && !mode.isTypewriter) mode.toggleTypewriter();
    requestAnimationFrame(() => {
      const center = window.document.querySelector<HTMLElement>('.workbench-center');
      if (center && previous) center.scrollTop = previous.scrollTop;
      getChapterEditorActions()?.focus();
    });
  }, [mode.isFocus, mode.isTypewriter]);

  // 阅读模式 Esc 优先退出（不触发焦点模式/预览等其他 Esc 链）
  useEffect(() => {
    if (!reading) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      exitReading();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [reading, exitReading]);

  // 评论输入浮层（T09 §3.7）：菜单「添加评论」锚定快照后弹出
  const [composer, setComposer] = useState<CommentComposerPayload | null>(null);
  // 剧情锚点（T15）：无剧情树时命令不渲染；命令触发后由浮层完成关联 / 反查
  const [plotTreeExists, setPlotTreeExists] = useState(false);
  const [anchorComposer, setAnchorComposer] = useState<PlotAnchorSelectionPayload | null>(null);
  const [nodeRefs, setNodeRefs] = useState<PlotNodeRefsSelectionPayload | null>(null);
  const plotApi = client.plot ?? plotClient;
  const contextMenuEnabled = readFeatureFlag('editor.contextMenu');
  // AI 组开关（T23）：默认关（M-Ed-1 整组不渲染），打开后菜单出现 AI 四项
  const aiMenuEnabled = readFeatureFlag('editor.aiMenu');
  // 划词浮条（T27）：默认关，开启后仅 4 个高频 AI 动作
  const selectionBarEnabled = readFeatureFlag('editor.selectionBar');
  // 选区联动（T04，M-Ed-4）：默认开；关闭后不装联动插件，行为与当前一致（D12）
  const linkageEnabled = readFeatureFlag('editor.linkage');
  // 装饰层开关（M-Ed-3/4 D12）：默认开；关闭后不渲染任何正文装饰，回到装饰层引入前的行为
  const perfDecorationsEnabled = readFeatureFlag('editor.perfDecorations');
  // W22 选区菜单：可发现性提示与粒度扩展独立灰度（默认关）
  const selectionDiscoverabilityEnabled = readFeatureFlag('editor.selectionDiscoverability');
  const selectionGranularityEnabled = readFeatureFlag('editor.selectionGranularity');
  // D-1=A：节点「起草本章」入口认 plot.nodeDraft（与后端 PLOT_NODE_DRAFT dual），
  // 不再借 editor.selectionGranularity；后者只负责段落粒度（把手/段落命令组）
  const plotNodeDraftEnabled = readFeatureFlag('plot.nodeDraft');
  // M-Ed-6 T06：正文批注与知识引用（默认关）；关闭时不请求聚合、不渲染边注点，数据保留（D17）
  const annotationLayerEnabled = readFeatureFlag('editor.annotationLayer');
  const annotationState = useChapterAnnotations({
    workId,
    chapterId: activeChapterId,
    version: writerView.chapterVersion,
    enabled: annotationLayerEnabled
  });
  // 点击段落边注点：打开统一批注面板并把该段作为跳转目标（不移动光标）
  const openAnnotationPanel = useCallback((pid: string): void => {
    const next = new URLSearchParams(searchParams);
    next.set('panel', 'annotation');
    next.set('pid', pid);
    setSearchParams(next);
  }, [searchParams, setSearchParams]);

  // M-Ed-6 T08：面板跳转正文（按 pid 定位段落并滚动；找不到段落时静默忽略）
  const jumpToAnnotation = useCallback((ref: AnnotationRef): void => {
    const pid = (ref.anchor as { pid?: string }).pid;
    if (!pid) return;
    // 定位正文：写回 pid 查询参数由编辑器高亮并滚动，与 M-Ed-4 锚点跳转同口径
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'manuscript');
    next.set('pid', pid);
    setSearchParams(next, { replace: true });
    const el = document.querySelector(`.ProseMirror [data-pid="${pid}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [searchParams, setSearchParams]);
  // M3c-5 T10：生成前知识注入开关；关闭时不渲染生成前确认条（D18：行为与改造前一致）
  const injectionEnabled = readAllFeatureFlags()['knowledge-injection'];
  // M-Rec-1 T01：智能推荐开关（recommendation.v1 默认关闭，灰度按作者开启，T08）
  const recommendEnabled = readFeatureFlag('knowledge.recommend');
  // D-4=B：当前场景角色取「选区索引里最近出场章节 = 当前章节」的角色（去重、保持索引顺序），
  // 供推荐请求填 scene_character_ids；text_window 按 D-4=B 暂不填。
  // 开关关闭时不请求、不读缓存（与改造前一致）；索引数据源复用选区索引，不新增接口。
  const recommendSceneIndex = useSelectionIndex(workId, recommendEnabled);
  const sceneCharacterIds = useMemo(
    () => sceneCharacterIdsForChapter(recommendSceneIndex?.characters, activeChapterId),
    [recommendSceneIndex, activeChapterId]
  );
  const sceneCharacterKey = sceneCharacterIds.join(',');
  // 推荐上下文版本号：章节切换或场景角色集合变化即触发面板防抖刷新
  const recommendContextVersion = useMemo(() => {
    let hash = 0;
    const key = `${workId}:${activeChapterId}:${sceneCharacterKey}`;
    for (let index = 0; index < key.length; index += 1) {
      hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
    }
    return hash;
  }, [workId, activeChapterId, sceneCharacterKey]);
  // 本轮「已选待带入条目」store 订阅（跨抽屉与工作台的共享单例）
  const generationSelection = useSyncExternalStore(
    useCallback((listener) => generationSelectionStore.subscribe(listener), []),
    () => generationSelectionStore.getState()
  );
  // 右键菜单依赖（T08/T09/T10）与 menuSaveState 已随 M-Ed-5 T03 移入内层 WorkbenchChapterView

  // M3c-5 T10：确认条「生成」——复用创作工具同一通路 createAiTask。
  // 落点：契约 createAiTaskRequestSchema 的 input_summary 为 z.record(z.unknown())，
  // 故可直接承载 knowledge_injection；服务端读取点在创建任务时（apps/api 的 AI 任务创建处理器
  // 按 02-技术方案 §3.3/§5.4 读 input_summary.knowledge_injection，用 knowledgeInjectionSchema 校验，
  // 失败按空注入处理），前端不改 packages/contracts。
  // 这里把已解析注入包原样写入；解析失败（含开关关闭 503）则降级只带 entry_ids，任务照旧发起。
  async function startGeneration(): Promise<void> {
    const { items } = generationSelectionStore.getState();
    if (items.length === 0) return;
    const entryIds = items.map((entry) => entry.entry_id);
    let injection: KnowledgeInjection | null = null;
    try {
      injection = await knowledgeClient.fetchKnowledgeInjection(workId, entryIds);
    } catch {
      injection = null;
    }
    // P3-4：开关开启时知识注入确认也走浮窗（同一触发不双请求）；关闭时保持旧 createAiTask
    const launch = await launchAgentTaskEntry({
      scope: 'chapter',
      entry: 'workbench',
      title: '章节续写 · 知识注入',
      workId,
      chapterId,
      context: {
        work_id: workId,
        chapter_id: chapterId,
        entry_ids: entryIds,
        ...(injection ? { knowledge_injection: injection } : {})
      },
      prefillMessage: '请结合已选知识条目续写当前章节。'
    });
    if (launch.opened) return;
    if (launch.reason !== 'disabled') {
      const message = describeEntryLaunchFailure(launch);
      if (message) showToast(message, { durationMs: 3000 });
      return;
    }
    await createAiTask(workId, chapterId, {
      tool: 'continue',
      input_summary: {
        entry_ids: entryIds,
        // M-Rec-1 T06：任务创建快照。extras 是「将带入生成」的唯一事实来源（确认条为视图），
        // 快照同时记录 extras 的推荐条目与展示文案，供审计/重放追溯本任务实际带入了什么。
        knowledgePack: buildKnowledgePack(items, injection),
        // 空对象表示无注入，与「校验失败按空注入处理」同一口径
        ...(injection ? { knowledge_injection: injection } : {}),
        // 卷 F 第五部：推荐「加入生成」extras 一并下发（后端按 input_summary 读取）；
        // 去重保序、各 ≤3，无 extras 时不新增字段，保持原载荷兼容。
        ...buildGenerationExtrasPayload(generationExtrasStore.getState().extras)
      },
      idempotency_key: crypto.randomUUID()
    });
  }

  // M-Rec-1 T06：确认条逐条移除 —— 双向同步。extras 是事实来源，确认条是视图：
  // 同时从两个 store 移除，保证「推荐条目经面板加入生成 → 确认条移除 → 面板已加入态解除」闭环。
  function handleRemoveSelection(entryId: string): void {
    generationSelectionStore.dispatch({ type: 'REMOVE', entryId });
    generationExtrasStore.dispatch({ type: 'REMOVE', id: entryId });
  }

  // 探测是否存在剧情树：决定锚点命令是否渲染；失败按无树处理（不渲染）
  useEffect(() => {
    if (!workId) {
      setPlotTreeExists(false);
      return;
    }
    let cancelled = false;
    plotApi.fetchTree(workId)
      .then((response) => {
        if (!cancelled) setPlotTreeExists(Boolean(response.tree));
      })
      .catch(() => {
        if (!cancelled) setPlotTreeExists(false);
      });
    return () => {
      cancelled = true;
    };
  }, [plotApi, workId]);

  // W20 T01：右栏收口为五个固定身份（推荐/角色/生成/待处理/知识）；剧情类视图作为辅助视图保留。
  // 旧 panel 参数（chapter/agent/plot/revision/version/comment/todo）在下方 effect 里一次性重定向。
  const panelRequest = normalizePanelRequest(searchParams.get('panel'), searchParams.get('tab'));
  const currentPanel: PanelKey = panelRequest.panel;
  const pendingGroup: PendingGroup | undefined =
    (isPendingGroup(searchParams.get('pendingGroup')) ? searchParams.get('pendingGroup') as PendingGroup : undefined)
    ?? panelRequest.pendingGroup;
  const templatePanelEnabled = readFeatureFlag('plot.template');
  // M3c-6 T23：读者反馈（默认关闭）
  const readerFeedbackEnabled = readFeatureFlag('reader.feedback');
  // W17 T06：树可观测性体检（默认关闭）
  const healthPanelEnabled = readFeatureFlag('plot.health');
  // W25a：伏笔 / 时间线 / 一致性（默认关闭；关闭时入口与页签不渲染，API 404）
  const foreshadowEnabled = readFeatureFlag('plot.foreshadow');
  const timelineEnabled = readFeatureFlag('plot.timeline');
  const consistencyEnabled = readFeatureFlag('plot.consistency');
  // F6：剧情推衍聊天室（默认关闭；关闭时剧情工作区入口不渲染，不请求 chat-rooms）
  const chatRoomEnabled = readFeatureFlag('plot.chatRoom');
  // W25a：检查器「标记伏笔」把节点带进伏笔面板（一次性的上下文，切换面板不重复携带）
  const [foreshadowNodeId, setForeshadowNodeId] = useState<string | null>(null);
  // 中央页签：写作 / 剧情 / 角色版图 / 创作工具；非法深链参数就地归一化
  const currentTab = searchParams.get('tab') === 'plot' ? 'plot'
    : searchParams.get('tab') === 'roles' ? 'roles'
      : searchParams.get('tab') === 'tools' ? 'tools' : 'manuscript';
  // 角色深链：?tab=roles&panel=role&characterId=...；画布/列表打开详情与成长线跳转都写这里
  const currentCharacterId = searchParams.get('characterId');

  // ───────────────── 布局避让：三面空间仲裁（跨面协议 §二 §三 + 布局避让 §三）─────────────────
  // 意图 → 引擎：左栏是否隐藏（剧情/角色版图/创作工具）、右栏是否被知识库抽屉临时让路、窄屏浮层是否显式打开。
  const leftNavHiddenForLayout = currentTab === 'plot' || currentTab === 'roles' || currentTab === 'tools';
  const band = layoutBandOf(viewportWidth);
  const rightIntent: RightIntent = panels.rightCollapsed
    ? 'collapsed'
    : knowledgeOpen && band === 'mid' ? 'strip' // 布局避让 §3.2：常规桌面抽屉打开 → 推荐收条带（TC-LAY-001）
      : band === 'narrow' && !rightOverlayOpen ? 'collapsed' // 窄屏：浮层由用户显式打开，首屏不自动弹出
        : 'expanded';
  const layoutPlan = planWorkbenchLayout({
    viewportWidth,
    shellWidth: MODULE_SHELL_WIDTH,
    left: leftNavHiddenForLayout ? 'hidden' : panels.leftCollapsed ? 'collapsed' : 'expanded',
    right: rightIntent,
    leftWidth: panels.leftWidth,
    rightWidth: panels.rightWidth,
    layoutMode,
    focusMode: mode.isFocus,
    pinned: rightPinned ? 'right' : null
  });
  // 窄屏右栏浮层：窄屏需用户显式打开；宽/常规断点由 layoutMode=overlay 直接生效（非模态，编辑器可继续输入）
  const rightOverlayVisible = layoutPlan.right === 'overlay'
    && !panels.rightCollapsed
    && (rightOverlayOpen || band !== 'narrow');
  // 右栏在本断点是否以浮层形态存在（收起时也成立）：决定「打开{面板}」入口是否可见
  const rightOverlayCapable = layoutPlan.right === 'overlay' || (band === 'narrow' && layoutMode !== 'dock');
  // 右栏五级优先级：① 生成态 ② 生成前确认条 ③ 角色详情 ④ 推荐 ⑤ 空态
  const extrasState = useSyncExternalStore(generationExtrasStore.subscribe, generationExtrasStore.getState);
  const rightRailPlan = planRightRail({
    generating: generationState === 'generating',
    failed: generationState === 'error',
    extrasCount: extrasState.extras.extra_entry_ids.length + extrasState.extras.extra_focus_ids.length,
    explicitCharacterId: currentCharacterId,
    recommendAvailable: recommendEnabled,
    requestedPanel: currentPanel
  });
  // 断点/让路变化后回收窄屏浮层与临时钉住，避免回到宽屏时残留浮层
  useEffect(() => {
    if (band !== 'narrow' && rightOverlayOpen) setRightOverlayOpen(false);
    if (band === 'narrow' && rightPinned && layoutPlan.right === 'overlay') setRightPinned(false);
  }, [band, rightOverlayOpen, rightPinned, layoutPlan.right]);
  // 浮层关闭后把焦点归还触发按钮（与左右侧栏 dialog 一致）
  function closeRightOverlay(): void {
    setRightOverlayOpen(false);
    updatePanels({ rightCollapsed: true });
    // W4 出入场对称：状态机立即复位，closing 态保留 DOM 播退场，150ms（= --duration-base）定时器卸载
    if (rightOverlayCloseTimerRef.current !== null) window.clearTimeout(rightOverlayCloseTimerRef.current);
    setRightOverlayClosing(true);
    rightOverlayCloseTimerRef.current = window.setTimeout(() => {
      rightOverlayCloseTimerRef.current = null;
      setRightOverlayClosing(false);
    }, 150);
    const trigger = window.document.querySelector<HTMLElement>('.right-trigger');
    trigger?.focus();
  }

  // 退场动画未完成时重新打开：取消退场（清定时器 + 复位 closing），避免退场/入场叠加
  function cancelRightOverlayExit(): void {
    if (!rightOverlayClosing) return;
    if (rightOverlayCloseTimerRef.current !== null) {
      window.clearTimeout(rightOverlayCloseTimerRef.current);
      rightOverlayCloseTimerRef.current = null;
    }
    setRightOverlayClosing(false);
  }
  // 组件卸载时清理退场定时器，避免卸载后 setState
  useEffect(() => () => {
    if (rightOverlayCloseTimerRef.current !== null) window.clearTimeout(rightOverlayCloseTimerRef.current);
  }, []);
  // 浮层 Esc：焦点通常在编辑器，需在 window 层消费（面板/浮层优先级高于编辑器）
  useEffect(() => {
    if (!rightOverlayVisible) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeRightOverlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightOverlayVisible]);
  // 用户显式展开右栏：宽/常规断点直接并排（钉住右侧），窄屏打开非模态浮层
  function openRightPanel(): void {
    cancelRightOverlayExit();
    updatePanels({ rightCollapsed: false });
    setRightPinned(true);
    if (band === 'narrow') setRightOverlayOpen(true);
  }
  function toggleRightPanel(): void {
    if (band === 'narrow') {
      if (rightOverlayOpen) closeRightOverlay();
      else openRightPanel();
      return;
    }
    updatePanels({ rightCollapsed: !panels.rightCollapsed });
  }
  // 知识库抽屉：打开即记录（右栏临时让路），关闭后意图自动复原（TC-LAY-003）
  function openKnowledgeDrawer(entryId?: string): void {
    setKnowledgeOpen(true);
    // 窄屏只保留一个浮层在最前（布局避让 §3.3）：抽屉打开时先收起右栏浮层
    if (band === 'narrow' && rightOverlayOpen) setRightOverlayOpen(false);
    if (entryId) knowledgeDrawer.current?.open(entryId);
    else knowledgeDrawer.current?.open();
  }
  function changeLayoutMode(next: LayoutMode): void {
    setLayoutMode(next);
    writeLayoutMode(next);
  }
  const characterChapters = tree?.chapters.map((chapter) => ({ id: chapter.id, title: chapter.title }));
  // M3c-6 T08：信息差地图的列顺序（卷序 → 章序）与跳章用，卷标题用于下拉展示
  const factChapters = useMemo(() => {
    if (!tree) return [];
    const volumeOrder = new Map(tree.volumes.map((volume, index) => [volume.id, index]));
    const volumeTitle = new Map(tree.volumes.map((volume) => [volume.id, volume.title]));
    return [...tree.chapters]
      .sort((a, b) =>
        (volumeOrder.get(a.volume_id) ?? 0) - (volumeOrder.get(b.volume_id) ?? 0) || a.position - b.position)
      .map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        volumeTitle: volumeTitle.get(chapter.volume_id) ?? ''
      }));
  }, [tree]);
  // W20 T01：旧 panel 参数一次性重定向（chapter→章节树、agent→生成、plot→剧情页签、
  // revision/version/comment/todo→待处理分组）；同时归一化非法 tab。
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    const rawTab = next.get('tab') ?? '';
    const rawPanel = next.get('panel') ?? '';
    const request = normalizePanelRequest(rawPanel, rawTab);
    if (!['manuscript', 'plot', 'roles', 'tools'].includes(rawTab)) next.set('tab', request.centerTab);
    if (request.panel !== rawPanel) next.set('panel', request.panel);
    if (request.centerTab !== (next.get('tab') ?? '')) next.set('tab', request.centerTab);
    if (request.pendingGroup) next.set('pendingGroup', request.pendingGroup);
    else if (rawPanel !== 'pending') next.delete('pendingGroup');
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // W20 T01：切回面板时恢复该面板的滚动位置（右栏自身是滚动容器）
  useEffect(() => {
    const node = rightRailRef.current;
    if (!node) return;
    node.scrollTop = panels.panelScroll[currentPanel] ?? 0;
  }, [currentPanel, panels.panelScroll]);

  // W20 T06：待处理计数复用 W21 /navigation 聚合（60s 客户端缓存），失败不影响面板
  useEffect(() => {
    let cancelled = false;
    void loadPendingCounts(workId, chapterId).then((counts) => {
      if (!cancelled) setPendingCounts(counts);
    });
    return () => { cancelled = true; };
  }, [workId, chapterId]);

  // W20 T07：Ctrl+Alt+←/→ 切面板，↑/↓ 展开/折叠右栏；默认开，可在右栏关闭；输入框内不拦截
  const [hotkeysEnabled, setHotkeysEnabled] = useState(() => isPanelHotkeyEnabled());
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const action = resolvePanelHotkey(event, hotkeysEnabled);
      if (!action) return;
      event.preventDefault();
      if (action === 'expand' || action === 'collapse') {
        // 窄屏右栏是浮层：展开走浮层、折叠走关闭（不改变用户偏好以外的宽度）
        if (band === 'narrow') {
          if (action === 'expand') openRightPanel();
          else closeRightOverlay();
          return;
        }
        updatePanels({ rightCollapsed: action === 'collapse' });
        return;
      }
      switchPanel(nextWorkbenchPanel(currentPanel, action === 'next' ? 1 : -1));
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hotkeysEnabled, currentPanel, panels, searchParams, band, rightOverlayOpen]);

  // ─────────────────────── M3c-12 T04：命令面板接线（应用命令 / 编辑器桥接 / 章节动态项） ───────────────────────
  // 真源：02-技术方案 §5.2 §5.4 §六。`palette.enabled` 关闭时不监听、不渲染入口（回滚只需关开关）。
  const paletteEnabled = readFeatureFlag('palette.enabled');
  const palette = useCommandPalette(paletteEnabled);
  const editorBridgeRef = useRef<EditorBridgeState | null>(null);
  const [paletteItems, setPaletteItems] = useState<readonly PaletteCommand[]>([]);
  const [recentUsage, setRecentUsage] = useState<RecentEntry[]>(() => readRecentUsage());
  // 打开时冻结的上下文：执行前校验 active 页签未变化（多页签只对 active 生效）
  const paletteFrozenRef = useRef<{ chapterId: string } | null>(null);
  const prevPaletteChapterRef = useRef(activeChapterId);

  function openChapterFromPalette(targetChapterId: string): void {
    if (!tree?.chapters.some((chapter) => chapter.id === targetChapterId)) {
      showToast('章节尚未加载，无法跳转', { durationMs: 3000 });
      return;
    }
    if (multiTab) {
      const result = editorTabs.open(targetChapterId);
      if (!result.ok && result.reason === 'limit_reached') {
        showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
      }
      return;
    }
    navigate(chapterUrl(workId, targetChapterId), { replace: true });
  }

  /** Ctrl/Cmd+T（多页签设计 §七）：打开章节选择器并在新页签打开 */
  function openNewTabFromPicker(): void {
    if (!tree) {
      showToast('章节尚未加载，无法新建页签', { durationMs: 3000 });
      return;
    }
    const input = window.prompt('新建页签：输入章节序号或标题');
    if (!input) return;
    const target = findJumpTarget(tree, input);
    if (!target) {
      showToast('没有找到匹配的章节');
      return;
    }
    const result = editorTabs.open(target);
    if (!result.ok && result.reason === 'limit_reached') {
      showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
    }
  }

  function makeAppCommandUi(): AppCommandUi {
    return {
      openTab: (tab) => switchTab(tab),
      toggleLeftPanel: () => updatePanels({ leftCollapsed: !panels.leftCollapsed }),
      toggleRightPanel: () => toggleRightPanel(),
      openKnowledge: () => openKnowledgeDrawer(),
      openSettings: () => { navigate('/settings'); },
      toggleFocusMode: () => mode.toggleFocus(),
      openChapter: (targetChapterId) => openChapterFromPalette(targetChapterId)
    };
  }

  // 打开瞬间构建并冻结条目（列表存活期间不随编辑器状态变化）
  useEffect(() => {
    if (!palette.open) return;
    const chapters = (tree?.chapters ?? []).map((chapter) => ({ id: chapter.id, title: chapter.title }));
    const appItems = buildAppPaletteItems({
      ui: makeAppCommandUi(),
      chapters,
      knowledgeMounted: knowledgeDrawer.current !== null
    });
    const editorItems = buildEditorPaletteItems(
      editorBridgeRef.current,
      typeof localStorage === 'undefined' ? undefined : localStorage
    );
    const chapterItems = buildChapterPaletteItems(chapters, '', openChapterFromPalette);
    setPaletteItems(composePaletteItems(appItems, editorItems, chapterItems));
    setRecentUsage(readRecentUsage());
    paletteFrozenRef.current = { chapterId: activeChapterId };
    // 只在打开瞬间重建：其余依赖刻意不列入，保证面板存活期间上下文冻结
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette.open]);

  // 切页签即关闭面板并提示重开（不跨页签执行旧命令）
  useEffect(() => {
    if (prevPaletteChapterRef.current === activeChapterId) return;
    prevPaletteChapterRef.current = activeChapterId;
    if (!palette.open) return;
    palette.closePalette();
    showToast('页签已切换，请重新打开命令面板', { durationMs: 3000 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChapterId]);

  // 执行条目：校验冻结上下文 → 执行 → 成功才写最近使用；失败给提示不吞错
  function executePaletteItem(item: PaletteCommand): void {
    const frozen = paletteFrozenRef.current;
    if (!frozen || frozen.chapterId !== activeChapterId) {
      showToast('上下文已变化，请重开命令面板', { durationMs: 3000 });
      return;
    }
    if (item.chapterId !== undefined && !tree?.chapters.some((chapter) => chapter.id === item.chapterId)) {
      showToast('章节尚未加载，无法跳转', { durationMs: 3000 });
      return;
    }
    try {
      const result = item.run();
      if (result instanceof Promise) {
        void result
          .then((consumed) => { if (consumed) setRecentUsage(recordRecentUsage(item.itemId)); })
          .catch((cause: unknown) => {
            showToast(cause instanceof Error ? cause.message : '命令执行失败', { durationMs: 0 });
          });
      } else if (result) {
        setRecentUsage(recordRecentUsage(item.itemId));
      }
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : '命令执行失败', { durationMs: 0 });
    }
  }

  // W19 T06：会话恢复提示 —— 章节树就绪后检查一次，章节已删除时不提示
  useEffect(() => {
    if (!wbSessionEnabled || !tree || sessionChecked.current) return;
    sessionChecked.current = true;
    const saved = readSession(workId);
    if (saved && shouldOfferRestore(saved, tree.chapters.map((chapter) => chapter.id))) setSessionRestore(saved);
  }, [wbSessionEnabled, tree, workId]);

  // W19 T06：布局/章节变化后 500ms 防抖写本地会话；不写正文，只写布局与滚动/光标
  useEffect(() => {
    if (!wbSessionEnabled || !tree) return;
    const timer = setTimeout(() => {
      const snapshot = liveSnapshotRef.current;
      writeSession({
        workId,
        chapterId: activeChapterId,
        leftWidth: panels.leftWidth,
        rightWidth: panels.rightWidth,
        leftCollapsed: panels.leftCollapsed,
        rightCollapsed: panels.rightCollapsed,
        leftTab,
        rightPanel: currentPanel,
        scrollTop: snapshot?.scrollTop ?? 0,
        cursor: snapshot?.selection
          ? { anchor: snapshot.selection.from, head: snapshot.selection.to }
          : null,
        savedAt: new Date().toISOString()
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [wbSessionEnabled, tree, workId, activeChapterId, panels, leftTab, currentPanel]);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)');
    const close = () => { if (query.matches) { leftDialog.current?.close(); } };
    query.addEventListener('change', close);
    return () => query.removeEventListener('change', close);
  }, []);

  // 卸载时清理面板拖动的 rAF 与持久化防抖定时器，避免泄漏
  useEffect(() => {
    return () => {
      if (panelFrame.current !== undefined) cancelAnimationFrame(panelFrame.current);
      if (persistTimer.current) clearTimeout(persistTimer.current);
    };
  }, []);

  function updatePanels(patch: Partial<PanelState>): void {
    // 合并连续拖动中的多次 patch，每帧只触发一次 setPanels（避免高频 onChange 整页重渲染掉帧）
    pendingPanels.current = { ...pendingPanels.current, ...patch };
    if (panelFrame.current !== undefined) return;
    panelFrame.current = requestAnimationFrame(() => {
      panelFrame.current = undefined;
      const pending = pendingPanels.current;
      pendingPanels.current = undefined;
      if (!pending) return;
      setPanels((current) => {
        const next = { ...current, ...pending };
        latestPanels.current = next;
        return next;
      });
      // localStorage 写入是同步 IO，从 setState updater 移出并防抖，避免拖动时阻塞主线程
      if (persistTimer.current) clearTimeout(persistTimer.current);
      persistTimer.current = setTimeout(() => {
        localStorage.setItem(`storyforge-workbench:${workId}`, JSON.stringify(latestPanels.current));
      }, 150);
    });
  }

  async function performAction(action: TreeAction): Promise<string | undefined> {
    let createdId: string | undefined;
    if (action.type === 'create_volume') await client.createVolume(workId, { title: action.title });
    if (action.type === 'rename_volume') await client.renameVolume(workId, action.volumeId, { title: action.title });
    if (action.type === 'move_volume' && tree) {
      const ordered = [...tree.volumes].sort((a, b) => a.position - b.position).map((volume) => volume.id);
      const index = ordered.indexOf(action.volumeId);
      const target = index + action.direction;
      if (index >= 0 && target >= 0 && target < ordered.length) {
        [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
        await client.reorderVolumes(workId, ordered);
      }
    }
    if (action.type === 'create_chapter') {
      createdId = (await client.createChapter(workId, action.volumeId, { title: action.title })).id;
    }
    if (action.type === 'rename_chapter') await client.renameChapter(workId, action.chapterId, { title: action.title });
    if (action.type === 'move_chapter' && tree) {
      const ordered = tree.chapters.filter((chapter) => chapter.volume_id === action.volumeId)
        .sort((a, b) => a.position - b.position).map((chapter) => chapter.id);
      const index = ordered.indexOf(action.chapterId);
      const target = index + action.direction;
      if (index >= 0 && target >= 0 && target < ordered.length) {
        [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
        await client.reorderChapters(workId, action.volumeId, ordered);
      }
    }
    await loadTree();
    return createdId;
  }

  function openDialog(dialog: HTMLDialogElement | null): void {
    if (!dialog) return;
    returnFocus.current = window.document.activeElement instanceof HTMLElement ? window.document.activeElement : null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('button, a, input')?.focus();
  }
  // 关闭侧栏对话框后把焦点还给触发按钮
  function restoreDialogFocus(): void {
    returnFocus.current?.focus();
    returnFocus.current = null;
  }

  async function downloadRecovery(): Promise<void> {
    if (exporting) return;
    setExporting(true); setError('');
    try {
      const api = writerApiRef.current;
      if (!api) return;
      const blob = new Blob([await api.exportRecovery()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement('a');
      anchor.href = url; anchor.download = `chapter-${activeChapterId}-recovery.json`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复数据导出失败');
    } finally { setExporting(false); }
  }

  function openChapter(id: string, paragraphPid?: string): void {
    if (paragraphPid) pushRecentChapter(id);
    const url = paragraphPid ? `${chapterUrl(workId, id)}&pid=${encodeURIComponent(paragraphPid)}` : chapterUrl(workId, id);
    // M-Ed-5 T03：多页签 → 打开/激活页签（满则提示上限）；单页签 → 深链导航（行为与改造前一致）
    if (multiTab) {
      const result = editorTabs.open(id);
      if (!result.ok && result.reason === 'limit_reached') {
        showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
        return;
      }
      if (paragraphPid) navigate(url);
    } else {
      navigate(url);
    }
  }

  async function handleBatch(input: ChapterBatchRequest): Promise<ChapterBatchResponse> {
    const result = await (client.batchChapters ?? batchChapters)(workId, input);
    await loadTree();
    await loadNavigation();
    return result;
  }

  function openChapterContext(chapterId: string): void {
    if (!navLinkageEnabled) return;
    const chapter = tree?.chapters.find((item) => item.id === chapterId);
    setContextChapter({ id: chapterId, title: chapter?.title ?? '章节' });
  }

  function openChapterMeta(chapterId: string): void {
    if (!navMetaEnabled) return;
    const chapter = tree?.chapters.find((item) => item.id === chapterId);
    if (!chapter) return;
    const stats = navigation?.volumes.flatMap((volume) => volume.chapters).find((item) => item.id === chapterId);
    setMetaChapter({
      id: chapterId,
      title: chapter.title,
      stage: (stats?.stage ?? 'draft') as ChapterStage,
      wordTarget: stats?.word_target ?? 0
    });
  }

  /** W21 T02：徽标点击 → 打开章节并定位右侧对应面板（W20 起收口到待处理分组） */
  function openChapterBadge(chapterId: string, badge: 'revisions' | 'todos' | 'comments' | 'words'): void {
    openChapter(chapterId);
    if (badge === 'revisions') openPendingGroup('revisions');
    else if (badge === 'todos') openPendingGroup('todos');
    else if (badge === 'comments') openPendingGroup('comments');
    if (badge !== 'words') updatePanels({ rightCollapsed: false });
  }

  /** W20 T06：打开待处理面板的指定分组 */
  function openPendingGroup(group: PendingGroup): void {
    const next = new URLSearchParams(searchParams);
    next.set('panel', 'pending');
    next.set('pendingGroup', group);
    setSearchParams(next);
  }

  const navigationPanel = tree ? (
    navPanelsEnabled ? <ChapterPanel
      tree={tree}
      navigation={navHealthEnabled ? navigation : undefined}
      currentChapterId={activeChapterId}
      onOpen={openChapter}
      onAction={performAction}
      hooksByChapter={readFeatureFlag('plot.hooks') ? chapterHooks : undefined}
      healthEnabled={navHealthEnabled}
      metaEnabled={navMetaEnabled}
      searchEnabled={navSearchEnabled}
      batchEnabled={navBatchEnabled}
      keyboardEnabled={navKeyboardEnabled}
      dragEnabled={navBatchEnabled}
      linkageEnabled={navLinkageEnabled}
      onBatch={handleBatch}
      onChapterContext={openChapterContext}
      onEditMeta={navMetaEnabled ? openChapterMeta : undefined}
      onBadgeClick={navHealthEnabled ? openChapterBadge : undefined}
      panel={wbLayoutEnabled ? leftTab : undefined}
      onPanelChange={wbLayoutEnabled ? setLeftTab : undefined}
      outlineChapterNonce={outlineNonce}
      onResume={(point) => {
        if (point.chapter_id === activeChapterId) {
          getChapterEditorActions()?.jumpToParagraphOffset(point.pid, point.offset, 0);
        } else {
          openChapter(point.chapter_id);
        }
      }}
      granularityItems={selectionGranularityEnabled ? chapterGranularityItems : undefined}
    /> : <ChapterTree tree={tree} currentChapterId={activeChapterId}
      hooksByChapter={readFeatureFlag('plot.hooks') ? chapterHooks : undefined}
      navigation={navHealthEnabled ? navigation : undefined}
      batchEnabled={navBatchEnabled}
      onBatch={handleBatch}
      keyboardEnabled={navKeyboardEnabled}
      dragEnabled={navBatchEnabled}
      linkageEnabled={navLinkageEnabled}
      onChapterContext={openChapterContext}
      onEditMeta={navMetaEnabled ? openChapterMeta : undefined}
      onBadgeClick={navHealthEnabled ? openChapterBadge : undefined}
      metaEnabled={navMetaEnabled}
      granularityItems={selectionGranularityEnabled ? chapterGranularityItems : undefined}
      onOpen={(id) => openChapter(id)} onAction={performAction} />
  ) : <p role="status">正在加载章节</p>;
  // 当前章节信息（需求4）：章名 + 字数，正文区左侧展示；章名双击可重命名（复用现有 prompt 编辑规范）
  const currentChapter = tree?.chapters.find((chapter) => chapter.id === activeChapterId);
  // W19 T07：节奏反馈基线 —— 首次进入某章时记录字数；纯本地计算，不上传正文
  if (!rhythmBaseline.current.has(activeChapterId)) {
    rhythmBaseline.current.set(activeChapterId, currentChapter?.word_count ?? 0);
  }
  const rhythmBaselineWords = rhythmBaseline.current.get(activeChapterId) ?? 0;
  const currentNavChapter = navigation?.volumes
    .flatMap((volume) => volume.chapters)
    .find((chapter) => chapter.id === activeChapterId);
  function renameCurrentChapter(): void {
    if (!currentChapter) return;
    const title = window.prompt('章节名称', currentChapter.title)?.trim();
    if (title && title !== currentChapter.title) void performAction({ type: 'rename_chapter', chapterId: activeChapterId, title });
  }
  // 切换右侧面板：持久化到 ?panel= 查询参数，刷新/深链不丢；只接受新身份与辅助视图
  function switchPanel(panel: string, options: { keepWidth?: boolean } = {}): void {
    if (!isPanelKey(panel)) return;
    if (panel !== 'foreshadow') setForeshadowNodeId(null);
    // W20 T01：按面板记忆宽度，切走时保存当前宽度、切回时恢复各自宽度
    if (!options.keepWidth) {
      const widths = { ...panels.panelWidths };
      widths[currentPanel] = panels.rightWidth;
      const target = typeof widths[panel] === 'number' ? widths[panel] : panels.rightWidth;
      const scroll = { ...panels.panelScroll };
      if (rightRailRef.current) scroll[currentPanel] = rightRailRef.current.scrollTop;
      updatePanels({ panelWidths: widths, rightWidth: target, panelScroll: scroll });
    }
    const next = new URLSearchParams(searchParams);
    next.set('panel', panel);
    if (panel !== 'pending') next.delete('pendingGroup');
    // W22：从入口进入一致性页签默认按全书检查；按章检查只在章节右键深链里带 chapter
    if (panel === 'consistency') next.delete('chapter');
    setSearchParams(next);
  }
  // 切换中央页签：剧情 → 默认推荐面板（剧情内容在中央），角色版图 → 角色面板
  function switchTab(tab: 'manuscript' | 'plot' | 'roles' | 'tools'): void {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    if (tab === 'plot') next.set('panel', DEFAULT_PANEL);
    else if (tab === 'roles') next.set('panel', 'role');
    setSearchParams(next);
  }
  // 打开角色详情：切到角色页签与角色面板，并把 characterId 写入深链，返回/刷新不丢
  function openCharacter(characterId: string): void {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'roles');
    next.set('panel', 'role');
    next.set('characterId', characterId);
    setSearchParams(next);
  }
  function closeCharacter(): void {
    const next = new URLSearchParams(searchParams);
    next.delete('characterId');
    setSearchParams(next);
  }

  // W22 粒度扩展：章节右键菜单「一致性检查（本章）」直接打开 W25a 现有入口（口径 5），
  // 用 ?chapter= 传章节，页面内按章检查（耗时「中」）。
  // 章节导出复用既有 GET /chapters/:chapterId 读取正文，前端序列化 Markdown（不新增导出端点）。
  async function exportChapterMarkdown(chapterId: string): Promise<void> {
    // W3 6e：开关开启时先打开预览弹窗，由弹窗 flush 后再读取并导出
    if (exportPreviewEnabled) {
      const chapter = tree?.chapters.find((item) => item.id === chapterId);
      setExportTarget({ chapterId, title: chapter?.title ?? '未命名章节' });
      return;
    }
    try {
      const chapter = await client.getChapter(workId, chapterId);
      downloadTextFile(
        chapterMarkdownFileName(chapter.title),
        chapterToMarkdown({ title: chapter.title, document: chapter.document })
      );
      showToast('已导出章节 Markdown', { durationMs: 2000 });
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : '章节导出失败', { durationMs: 0 });
    }
  }

  function openChapterConsistency(chapterId: string): void {
    const next = new URLSearchParams(searchParams);
    next.set('panel', 'consistency');
    next.set('chapter', chapterId);
    setSearchParams(next);
  }

  function chapterGranularityItems(targetChapterId: string): GranularityMenuItem[] {
    return bindChapterGranularityMenu(
      {
        ...(consistencyEnabled
          ? { checkConsistency: (chapterId: string) => openChapterConsistency(chapterId) }
          : {}),
        ...(getResumePoint(workId, targetChapterId)
          ? {
              resumeChapter: (chapterId: string) => {
                if (chapterId === activeChapterId) {
                  const point = getResumePoint(workId, chapterId);
                  if (point) getChapterEditorActions()?.jumpToParagraphOffset(point.pid, point.offset, 0);
                } else {
                  openChapter(chapterId);
                }
              }
            }
          : {}),
        exportChapter: (chapterId) => { void exportChapterMarkdown(chapterId); }
      },
      targetChapterId
    );
  }

  // 剧情节点右键「起草本章」：按当前打开章节创建节点起草任务（W17 T08 既有端点，
  // 结果只进修订集、不直接写正文）；入口由 plot.nodeDraft 控制，未开启时不注册该命令。
  async function draftChapterFromNode(nodeId: string): Promise<void> {
    const plot = client.plot ?? plotClient;
    await plot.createNodeDraft(workId, nodeId, { chapter_id: activeChapterId });
  }

  // W19 T01/T02：应用布局预设 —— 先触发一次 flush（不阻塞切换，编辑器保持挂载不会丢正文），
  // 再一次性写入左右宽度/开合、左栏页签、中央页签与右栏面板
  function applyLayoutPreset(preset: LayoutPreset): void {
    void flushActive();
    updatePanels({
      leftWidth: preset.leftWidth,
      rightWidth: preset.rightWidth,
      leftCollapsed: preset.leftCollapsed,
      rightCollapsed: preset.rightCollapsed
    });
    setLeftTab(preset.leftTab);
    const next = new URLSearchParams(searchParams);
    next.set('tab', preset.centerTab);
    next.set('panel', preset.rightPanel);
    next.delete('characterId');
    setSearchParams(next);
    const state = { ...layoutState, activeId: preset.id };
    setLayoutState(state);
    writeLayoutState(state);
  }

  function saveLayoutPreset(name: string): 'LIMIT_REACHED' | undefined {
    const preset = presetFromCurrent(
      `custom-${Date.now()}`,
      name,
      {
        leftTab,
        centerTab: currentTab,
        rightPanel: currentPanel as LayoutRightPanel,
        leftWidth: panels.leftWidth,
        rightWidth: panels.rightWidth,
        leftCollapsed: panels.leftCollapsed,
        rightCollapsed: panels.rightCollapsed
      }
    );
    const result = upsertCustomPreset(layoutState, preset);
    if (result.error) return result.error;
    setLayoutState(result.state);
    writeLayoutState(result.state);
    return undefined;
  }

  function deleteLayoutPreset(id: string): void {
    const state = removeCustomPreset(layoutState, id);
    setLayoutState(state);
    writeLayoutState(state);
  }

  // W19 T06：恢复上次会话（只恢复布局/面板/章节，不覆盖未保存正文）
  function applySessionRestore(): void {
    if (!sessionRestore) return;
    updatePanels({
      leftWidth: sessionRestore.leftWidth,
      rightWidth: sessionRestore.rightWidth,
      leftCollapsed: sessionRestore.leftCollapsed,
      rightCollapsed: sessionRestore.rightCollapsed
    });
    setLeftTab(sessionRestore.leftTab);
    const next = new URLSearchParams(searchParams);
    next.set('panel', normalizeStoredPanel(sessionRestore.rightPanel));
    setSearchParams(next);
    openChapter(sessionRestore.chapterId);
    setSessionRestore(null);
    showToast('已恢复上次布局', { durationMs: 2000 });
  }

  function dismissSessionRestore(): void {
    if (sessionRestore) clearSession(workId);
    setSessionRestore(null);
  }

  // W19 T08：拖入 Markdown / 大纲 → 本地解析预览，确认后单请求落库
  async function handleDropMarkdown(event: DragEvent<HTMLElement>): Promise<void> {
    if (!wbImportEnabled) return;
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name)) {
      showToast('仅支持拖入 Markdown / 文本大纲', { durationMs: 3000 });
      return;
    }
    event.preventDefault();
    try {
      const draft = parseMarkdownImport(await file.text(), file.name);
      if (draft.length === 0) {
        showToast('文件为空，未导入', { durationMs: 3000 });
        return;
      }
      setImportDraft(draft);
    } catch {
      showToast('读取文件失败', { durationMs: 3000 });
    }
  }
  // 反查定位（T15 / D21）：切到剧情页签，plotNode 交给 PlotWorkspace 选中居中
  function openPlotNode(nodeId: string): void {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'plot');
    next.set('panel', DEFAULT_PANEL);
    next.set('plotNode', nodeId);
    setSearchParams(next);
  }
  function context(idSuffix: string) {
    const widthId = `right-width-${idSuffix}`;
    const tabs = <Tabs
      label="右侧面板"
      items={[
        ...WORKBENCH_PANELS.map((key) => ({
          key,
          label: PANEL_LABELS[key],
          ...(key === 'pending' && pendingCounts && pendingCounts.total > 0
            ? { badge: pendingCounts.total, badgeLabel: `待处理 ${pendingCounts.total} 条` }
            : {})
        })),
        // 辅助视图（伏笔/时间线/一致性等）只在当前生效时挂一个临时页签，避免挤占五个身份
        ...(isAuxPanel(currentPanel) ? [{ key: currentPanel, label: PANEL_LABELS[currentPanel] }] : [])
      ]}
      activeKey={currentPanel}
      onChange={(key) => switchPanel(key)}
    />;
    let body: JSX.Element;
    if (currentPanel === 'recommend') {
      body = <section role="tabpanel" aria-label="推荐">
        {recommendEnabled
          ? <RecommendationPanel
            workId={workId}
            chapterId={activeChapterId || null}
            surface="editor"
            enabled={recommendEnabled}
            context={{ sceneCharacterIds }}
            contextVersion={recommendContextVersion}
            onOpen={(entryId) => openKnowledgeDrawer(entryId)}
            onEnterContent={() => openKnowledgeDrawer()}
          />
          : <p className="panel-hint">智能推荐未开启；可在设置里按作者开启灰度。</p>}
      </section>;
    } else if (currentPanel === 'ai') {
      body = <section role="tabpanel" aria-label="生成">
        <AgentTaskEntrySwitch workId={workId} chapterId={chapterId} />
      </section>;
    } else if (currentPanel === 'pending') {
      body = <PendingPanel
        workId={workId}
        chapterId={chapterId}
        counts={pendingCounts}
        {...(pendingGroup ? { activeGroup: pendingGroup } : {})}
        onChanged={setCommentAnchors}
      />;
    } else if (currentPanel === 'knowledge') {
      body = <KnowledgeSummaryPanel workId={workId} onOpenDrawer={() => openKnowledgeDrawer()} />;
    } else if (currentPanel === 'foreshadow') {
      body = <section role="tabpanel" aria-label="伏笔台账" className="plot-side">
        {foreshadowEnabled
          ? <ForeshadowPanel
            workId={workId}
            client={client.foreshadow ?? foreshadowClient}
            chapters={factChapters}
            currentChapterId={activeChapterId}
            nodeId={foreshadowNodeId ?? undefined}
            onNotice={(message) => showToast(message, { durationMs: 2000 })}
          />
          : <p className="panel-hint">伏笔台账未开启；可在设置里按作者开启灰度。</p>}
      </section>;
    } else if (currentPanel === 'timeline') {
      body = <section role="tabpanel" aria-label="时间线" className="plot-side">
        {timelineEnabled
          ? <TimelinePanel
            workId={workId}
            client={client.timeline ?? timelineClient}
            chapters={factChapters}
            onOpenChapter={(targetChapterId) => {
              if (multiTab) {
                const result = editorTabs.open(targetChapterId);
                if (!result.ok && result.reason === 'limit_reached') {
                  showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
                }
              } else {
                navigate(chapterUrl(workId, targetChapterId));
              }
            }}
            onFocusNode={openPlotNode}
          />
          : <p className="panel-hint">时间线未开启；可在设置里按作者开启灰度。</p>}
      </section>;
    } else if (currentPanel === 'consistency') {
      body = <section role="tabpanel" aria-label="一致性检查" className="plot-side">
        {consistencyEnabled
          ? <ConsistencyPanel
            workId={workId}
            client={client.consistency ?? consistencyClient}
            chapterId={searchParams.get('chapter') ?? undefined}
            characterChapterId={activeChapterId}
            onFocusNode={openPlotNode}
            characterClient={characterClient}
            onOpenCharacter={openCharacter}
            loadTree={client.getTree}
            loadChapter={client.getChapter}
            onOpenChapter={(targetChapterId) => {
              if (multiTab) {
                const result = editorTabs.open(targetChapterId);
                if (!result.ok && result.reason === 'limit_reached') {
                  showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
                }
              } else {
                navigate(chapterUrl(workId, targetChapterId));
              }
            }}
          />
          : <p className="panel-hint">一致性检查未开启；可在设置里按作者开启灰度。</p>}
      </section>;
    } else if (currentPanel === 'chatroom') {
      body = <section role="tabpanel" aria-label="聊天室" className="plot-side">
        {chatRoomEnabled
          ? <ChatRoomPanel workId={workId} client={client.chatRooms ?? chatRoomClient} />
          : <p className="panel-hint">聊天室未开启；可在设置里按作者开启灰度。</p>}
      </section>;
    } else if (currentPanel === 'plot-version') {
      body = <section role="tabpanel" aria-label="剧情版本" className="plot-side">
        <PlotVersionPanel />
      </section>;
    } else if (currentPanel === 'hooks') {
      body = <section role="tabpanel" aria-label="章末钩子" className="plot-side">
        <PlotHooksPanel
          workId={workId}
          client={client.plotHooks ?? plotHooksClient}
          chapters={Object.fromEntries((tree?.chapters ?? []).map((chapter) => [chapter.id, chapter.title]))}
          onOpenChapter={(targetChapterId) => {
            if (multiTab) {
              const result = editorTabs.open(targetChapterId);
              if (!result.ok && result.reason === 'limit_reached') {
                showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
              }
            } else {
              navigate(chapterUrl(workId, targetChapterId));
            }
          }}
        />
      </section>;
    } else if (currentPanel === 'annotation') {
      body = <section role="tabpanel" aria-label="批注" className="annotation-panel-host">
        {annotationLayerEnabled
          ? <AnnotationPanel
            annotations={annotationState.response?.annotations ?? []}
            loading={annotationState.loading}
            error={annotationState.error}
            onRetry={() => { annotationState.reload(); }}
            onJump={jumpToAnnotation}
            onCreateCitation={() => {
              const next = new URLSearchParams(searchParams);
              next.set('panel', 'knowledge');
              setSearchParams(next);
            }}
          />
          : <p className="muted">批注功能未开启。</p>}
      </section>
    } else if (currentPanel === 'facts') {
      body = <section role="tabpanel" aria-label="信息差" className="plot-side">
        <PlotFactsPanel
          workId={workId}
          client={client.plotFacts ?? plotFactsClient}
          chapters={factChapters}
          currentChapterId={activeChapterId}
          onOpenChapter={(targetChapterId) => {
            if (multiTab) {
              const result = editorTabs.open(targetChapterId);
              if (!result.ok && result.reason === 'limit_reached') {
                showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
              }
            } else {
              navigate(chapterUrl(workId, targetChapterId));
            }
          }}
        />
      </section>;
    } else if (currentPanel === 'causal') {
      body = <section role="tabpanel" aria-label="因果体检" className="plot-side">
        <PlotCausalPanel
          workId={workId}
          client={client.plot ?? plotClient}
          onFocusNode={openPlotNode}
        />
      </section>;
    } else if (currentPanel === 'health' && healthPanelEnabled) {
      body = <section role="tabpanel" aria-label="剧情体检" className="plot-side">
        {/* W25a：工作台「体检」入口 → 同一一致性页面（与剧情面板共用） */}
        {consistencyEnabled ? (
          <div className="plot-extra-entries" aria-label="一致性入口">
            <button type="button" onClick={() => switchPanel('consistency')}>一致性检查</button>
          </div>
        ) : null}
        <PlotHealthPanel
          workId={workId}
          client={client.plot ?? plotClient}
          onFocusNode={openPlotNode}
          onClose={() => switchPanel(DEFAULT_PANEL)}
        />
      </section>;
    } else if (currentPanel === 'template' && templatePanelEnabled) {
      body = <section role="tabpanel" aria-label="节拍模板" className="plot-side">
        <PlotTemplatePanel
          workId={workId}
          client={client.plot ?? plotClient}
          onCommitted={(result) => {
            showToast(`已创建 ${result.node_ids.length} 个节拍节点`, { durationMs: 3000 });
            const next = new URLSearchParams(searchParams);
            next.set('tab', 'plot');
            next.set('panel', DEFAULT_PANEL);
            setSearchParams(next);
          }}
        />
      </section>;
    } else if (currentPanel === 'feedback' && readerFeedbackEnabled) {
      body = <section role="tabpanel" aria-label="读者反馈" className="plot-side">
        <ReaderFeedbackPanel
          workId={workId}
          chapters={factChapters}
          currentChapterId={activeChapterId}
          onOpenChapter={(targetChapterId) => {
            if (multiTab) {
              const result = editorTabs.open(targetChapterId);
              if (!result.ok && result.reason === 'limit_reached') {
                showToast(`最多同时打开 ${editorTabs.MAX_TABS} 个页签`, { durationMs: 3000 });
              }
            } else {
              navigate(chapterUrl(workId, targetChapterId));
            }
          }}
          onNotify={(message, kind) => showToast(message, { durationMs: kind === 'error' ? 0 : 3000 })}
        />
      </section>;
    } else if (currentPanel === 'role') {
      body = (
        <section id={`role-panel-${idSuffix}`} role="tabpanel" aria-labelledby={`role-tab-${idSuffix}`} className="character-side-panel">
          <CharacterRolePanel
            workId={workId}
            characterId={currentCharacterId}
            chapters={characterChapters}
            onOpenChapter={(chapterId, characterId) => {
              navigate(`/works/${workId}/write/${chapterId}?tab=roles&panel=role&characterId=${characterId}`);
            }}
          />
          {currentCharacterId ? (
            <button type="button" className="character-role-close" onClick={closeCharacter}>关闭角色详情</button>
          ) : null}
        </section>
      );
    } else {
      // W20 T01：章节信息不再占右栏（字数/目标/状态在左栏章节行与底栏）；这里只保留宽度记忆入口
      body = <section aria-label="面板设置">
        <h2>面板设置</h2>
        <p>章节信息已移到左侧章节行与底栏。</p>
        <label htmlFor={widthId}>右侧栏宽度</label>
        <input id={widthId} aria-label="右侧栏宽度" type="range" min="220" max="420" step="8"
          value={panels.rightWidth} onChange={(event) => updatePanels({ rightWidth: Number(event.target.value) })} />
      </section>;
    }
    return <div className="context-body">
      {tabs}
      {/* M-Ed-4 D10：选区联动卡片只读订阅联动总线，固定在右栏任一身份之上展示；
          W20 收口五个身份后若只放在旧「面板设置」兜底分支，默认推荐面板下永远不会出现。 */}
      {linkageEnabled ? <LinkageSelectionCard /> : null}
      {body}
    </div>;
  }
  // 需求9：访问角色版图 / 剧情树 / 创作工具（独立中央视图）时，自动隐藏写作工作台左侧章节导航栏，
  // 让这些功能获得整宽展示空间；回到写作页签时恢复。复用 leftCollapsed 的 0px 宽度机制，不改 DOM。
  const leftNavHidden = leftNavHiddenForLayout;
  // 列宽由布局引擎（480px 硬下限 + ①→④ 退让）给出：并排取展开宽、条带取 44/48、overlay 与关闭为 0。
  const leftStripped = layoutPlan.left === 'strip';
  const style = {
    '--left-width': reading ? '0px' : `${layoutPlan.leftFootprint}px`,
    '--right-width': reading ? '0px' : `${layoutPlan.rightFootprint}px`
  } as CSSProperties;

  return <EditorModeSlotContext.Provider value={modeSlotEl}>
  <PlotStoreProvider workId={workId}
    enabled={currentTab === 'plot' || currentPanel === 'plot-version'
      || anchorComposer !== null || nodeRefs !== null}
    client={client.plot ?? plotClient}>
    <div className={`workbench${mode.isFocus ? ' is-focus' : ''}${mode.isTypewriter ? ' is-typewriter' : ''}${reading ? ' is-reading' : ''}${paperThemeEnabled && editorTheme !== 'default' ? ` theme-${editorTheme}` : ''}`}
      data-band={layoutPlan.band}
      data-left-mode={layoutPlan.left}
      data-right-mode={layoutPlan.right}
      data-right-overlay={rightOverlayCapable ? 'true' : 'false'}
      data-editor-width={layoutPlan.editorWidth}>
      {reading ? (
        <button type="button" className="reading-exit" onClick={exitReading}>退出阅读（Esc）</button>
      ) : null}
    <header className="workbench-header">
      {/* 第一行：最左作品名称 + 保存状态（小字淡灰，紧跟），占满整宽 */}
      <div className="workbench-header-row">
        <h1>{tree?.work.title ?? '正在加载作品'}</h1>
        <SaveStatusView status={writerStatus}
          onRetry={() => void writerApiRef.current?.flush()}
          onTakeover={() => writerApiRef.current?.takeover()}
          onRestore={() => writerApiRef.current?.restoreFromServer()
            ?.catch((cause) => { setError(cause instanceof Error ? cause.message : '服务端恢复失败'); })} />
      </div>
      {/* 第二行：左侧数据动作（接管写入 / 导出恢复数据 / 打开章节导航 / 打开章节信息）→ 中间空白 →
          功能区（写作 / 角色版图 / 剧情树 / 创作工具）+ 返回作品库（强调色）。所有按钮统一 ghost 视觉，
          仅返回作品库用 --btn-accent-bg 强调，语义为「离开当前作品」。 */}
      <div className="workbench-header-row workbench-header-actions">
        {writerView.readOnly && <Button variant="ghost" size="sm" onClick={() => writerApiRef.current?.takeover()}>接管写入</Button>}
        <Button variant="primary" size="sm" disabled={exporting} onClick={() => void downloadRecovery()}>{exporting ? '导出中' : '导出恢复数据'}</Button>
        <Button variant="ghost" size="sm" className="panel-trigger left-trigger" onClick={() => openDialog(leftDialog.current)}>打开章节导航</Button>
        <Button variant="ghost" size="sm" className="panel-trigger knowledge-trigger" onClick={() => openKnowledgeDrawer()}>知识库</Button>
        {wbLayoutEnabled ? <LayoutPresetBar state={layoutState} onApply={applyLayoutPreset}
          onSaveCurrent={saveLayoutPreset} onDelete={deleteLayoutPreset} /> : null}
        <Button variant="primary" size="sm" className="panel-trigger right-trigger" onClick={openRightPanel}>打开{PANEL_LABELS[currentPanel]}</Button>
        {paletteEnabled ? (
          <Button variant="ghost" size="sm" title="打开命令面板（Ctrl/Cmd+K）" onClick={palette.openPalette}>命令面板</Button>
        ) : null}
        {/* 右侧功能区：入口组（写作/角色版图/剧情树/创作工具）+ 返回作品库。
            整体作为单一 flex item，margin-left:auto 推到最右；容器宽度不足换行时整组仍强制右对齐（需求2），
            避免返回按钮单独换行后出现左对齐/居中异常。 */}
        <div className="workbench-right-actions">
          <div className="workbench-feature-entries" role="group" aria-label="创作功能入口">
            <Button variant="primary" size="sm" onClick={() => switchTab('manuscript')}>写作</Button>
            <Button variant="primary" size="sm" onClick={() => switchTab('roles')}>角色版图</Button>
            <Button variant="primary" size="sm" onClick={() => switchTab('plot')}>剧情树</Button>
            <Button variant="primary" size="sm" onClick={() => switchTab('tools')}>创作工具</Button>
            {/* 焦点/打字机模式（D08/D09）：Ctrl+\ 与 Ctrl+Shift+\ 同效 */}
            <Button variant="ghost" size="sm" aria-pressed={mode.isFocus} onClick={mode.toggleFocus}>焦点模式</Button>
            <Button variant="ghost" size="sm" aria-pressed={mode.isTypewriter} onClick={mode.toggleTypewriter}>打字机</Button>
            {readingModeEnabled ? (
              <Button variant="ghost" size="sm" aria-pressed={reading} onClick={reading ? exitReading : enterReading}>阅读</Button>
            ) : null}
            {paperThemeEnabled ? (
              <Button variant="ghost" size="sm" aria-pressed={editorTheme !== 'default'} onClick={() => setAppearanceOpen(true)}>外观</Button>
            ) : null}
          </div>
          <Button variant="ghost" size="sm" className="btn-accent" onClick={() => navigate('/works')}>返回作品库</Button>
        </div>
      </div>
      {/* 第三行：富文本 / Markdown 编辑模式切换。正文编辑器通过 portal 把切换按钮挂到此容器（右对齐），
          模式状态仍留在 EditorPane 内；正文文本框填满剩余空间 */}
      <div className="workbench-editor-mode" aria-label="编辑模式切换"
        ref={(node) => { setModeSlotEl(node); }} />
    </header>
    {error && <p role="alert">{error}</p>}
    <div className="workbench-grid" style={style}>
      {/* 需求9：角色版图/剧情树/创作工具时隐藏左侧章节导航栏（grid 列宽 0 + display:none 彻底移除，避免 padding 残留窄缝）
          布局引擎判定为 overlay 时同样移出文档流，改由「打开章节导航」浮层承载（④ 左面板转 overlay）；
          ② 收为仅图标时只保留展开按钮，章节树不渲染 */}
      <aside className={`workbench-left${leftNavHidden ? ' is-hidden' : ''}${leftStripped ? ' is-collapsed' : ''}${layoutPlan.left === 'overlay' ? ' is-overlay' : ''}`} aria-label="章节导航栏">
        {/* 折叠/展开按钮：与左侧共享导航工具栏的「展开/收起」同款样式（图标 + 文字 + 悬停底） */}
        <PanelCollapseToggle collapsed={leftStripped} onToggle={() => updatePanels({ leftCollapsed: !panels.leftCollapsed })} />
        {!leftStripped && navigationPanel}
      </aside>
      <main className="workbench-center" aria-label="正文工作区"
        onDragOver={wbImportEnabled ? (event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); } : undefined}
        onDrop={wbImportEnabled ? (event) => void handleDropMarkdown(event) : undefined}>
        {chapterOutlineEnabled && mode.isFocus && floatingOutlineOpen ? (
          <FloatingChapterOutline chapterId={activeChapterId} onClose={() => setFloatingOutlineOpen(false)} />
        ) : null}
        {/* M-Ed-5 T02/T03：多页签编辑页签栏 —— 仅在开启时渲染；关时行为与单页签完全一致（D08） */}
        {multiTab && (
          <EditorTabsBar
            tabs={editorTabs.tabs}
            activeId={editorTabs.activeId}
            onActivate={(chapterId) => {
              snapshotActive();
              return editorTabs.activate(chapterId);
            }}
            onClose={(chapterId) => {
              snapshotActive();
              return editorTabs.close(chapterId);
            }}
            onCloseOthers={(keepChapterId) => {
              snapshotActive();
              return editorTabs.closeOthers(keepChapterId);
            }}
            onCloseToRight={(chapterId) => {
              snapshotActive();
              return editorTabs.closeToRight(chapterId);
            }}
            titleOf={(tab) => tab.title}
            limitReached={editorTabs.tabs.length >= editorTabs.MAX_TABS}
            onNewTab={openNewTabFromPicker}
            hotkeysEnabled={currentTab === 'manuscript'}
            onFlushFailed={(reason) => {
              showToast(
                reason === 'activate'
                  ? '当前章节仍在保存，请稍后再切换'
                  : '当前章节仍在保存，请稍后再关闭',
                { durationMs: 3000 }
              );
            }}
          />
        )}
        {/* 用 hidden 而不是卸载：切页签不能丢掉正文编辑器的未保存状态；角色版图未来也保持挂载以保留筛选状态 */}
        <div hidden={currentTab !== 'manuscript'}>
          {/* M-Ed-5 T03：单视图内层组件 —— 仅 activeId 页签挂载 writer + EditorPane（D04），
              key={activeChapterId} 保证 lease 随章节重建（架构硬约束）。 */}
          <WorkbenchChapterView
            key={activeChapterId}
            workId={workId}
            chapterId={activeChapterId}
            client={client}
            clientId={clientId}
            snapshot={multiTab ? editorTabs.getSnapshot(activeChapterId) : undefined}
            onSaveSnapshot={(snap) => { if (multiTab) editorTabs.saveSnapshot(activeChapterId, snap); }}
            onDocumentChange={(dirty) => { if (multiTab) editorTabs.markDirty(activeChapterId, dirty); }}
            onWriterSync={setWriterView}
            writerApiRef={writerApiRef}
            liveSnapshotRef={liveSnapshotRef}
            modeSlotEl={modeSlotEl}
            roleMarks={roleMarks}
            chapterMarks={chapterMarks}
            commentAnchors={commentAnchors}
            annotationLayerEnabled={annotationLayerEnabled}
            annotations={annotationState.response?.annotations}
            commandBridgeRef={editorBridgeRef}
            onOpenAnnotation={openAnnotationPanel}
            highlightPid={searchParams.get('pid') ?? undefined}
            onDismissMark={(mark) => {
              if (!mark.anchorId) return;
              void characterClient.dismissAnchor(workId, activeChapterId, mark.anchorId)
                .then(() => loadRoleMarks())
                .catch(() => {});
            }}
            onOpenComment={() => switchPanel('comment')}
            switchPanel={switchPanel}
            contextMenuEnabled={contextMenuEnabled}
            aiMenuEnabled={aiMenuEnabled}
            selectionBarEnabled={selectionBarEnabled}
            linkageEnabled={linkageEnabled}
            perfDecorationsEnabled={perfDecorationsEnabled}
            selectionDiscoverabilityEnabled={selectionDiscoverabilityEnabled}
            paragraphHandleEnabled={selectionGranularityEnabled}
            onOpenCharacter={openCharacter}
            plotTreeExists={plotTreeExists}
            setComposer={setComposer}
            setAnchorComposer={setAnchorComposer}
            setNodeRefs={setNodeRefs}
            injectionEnabled={injectionEnabled}
            generationSelection={generationSelection}
            startGeneration={startGeneration}
            handleRemoveSelection={handleRemoveSelection}
            onOpenKnowledge={(entryId) => openKnowledgeDrawer(entryId)}
            currentChapter={currentChapter}
            renameCurrentChapter={renameCurrentChapter}
            isFocus={mode.isFocus}
            isTypewriter={mode.isTypewriter}
            loaded={Boolean(writerView.chapterTitle)}
            hookChapterOptions={characterChapters ?? []}
            voiceEnabled={wbVoiceEnabled}
            sessionStats={sessionStatsEnabled ? sessionTracker.stats : undefined}
            onSessionCount={sessionStatsEnabled ? sessionTracker.report : undefined}
            readingMode={readingModeEnabled && reading}
            chapterExportEnabled={exportPreviewEnabled}
            onExportChapter={() => { void exportChapterMarkdown(activeChapterId); }}
            {...(workReplaceEnabled ? { onOpenWorkReplace: () => setWorkReplaceOpen(true) } : {})}
            onOpenChapterOutline={openChapterOutline}
            chapterConsistencyEnabled={consistencyEnabled && readFeatureFlag('editor.consistencyChapter')}
            onCheckChapter={() => openChapterConsistency(activeChapterId)}
          />
        </div>
        <div hidden={currentTab !== 'plot'} className="plot-tab-layout">
          <PlotWorkspace
            focusNodeId={searchParams.get('plotNode')}
            nodeMenuEnabled={selectionGranularityEnabled || plotNodeDraftEnabled}
            onDraftChapter={plotNodeDraftEnabled ? draftChapterFromNode : undefined}
          />
          {/* W20 T01：剧情不再占右栏，检查器随中央剧情页签就地展示；
              W25a 的伏笔/时间线/一致性入口一并留在这里（与工作台「体检」共用同一页面）。 */}
          <aside className="plot-tab-inspector" aria-label="剧情检查器">
            {foreshadowEnabled || timelineEnabled || consistencyEnabled || chatRoomEnabled ? (
              <div className="plot-extra-entries" aria-label="剧情强化入口">
                {foreshadowEnabled ? <button type="button" onClick={() => switchPanel('foreshadow')}>伏笔台账</button> : null}
                {timelineEnabled ? <button type="button" onClick={() => switchPanel('timeline')}>时间线</button> : null}
                {consistencyEnabled ? <button type="button" onClick={() => switchPanel('consistency')}>一致性检查</button> : null}
                {chatRoomEnabled ? <button type="button" onClick={() => switchPanel('chatroom')}>聊天室</button> : null}
              </div>
            ) : null}
            <PlotInspector
              chapters={characterChapters}
              onOpenChapter={(targetChapterId, paragraphPid) => {
                navigate(`/works/${workId}/write/${targetChapterId}?pid=${paragraphPid}`);
              }}
              {...(foreshadowEnabled
                ? {
                  onMarkForeshadow: (nodeId: string) => {
                    setForeshadowNodeId(nodeId);
                    switchPanel('foreshadow');
                  }
                }
                : {})}
            />
            <PlotDerivationPanel workId={workId} client={client.plot ?? plotClient} />
          </aside>
        </div>
        <div className="roles-tab-panel" hidden={currentTab !== 'roles'}>
          <CharacterWorkspace
            workId={workId}
            onOpenCharacter={openCharacter}
            onArchiveRequest={openCharacter}
            chapters={characterChapters}
          />
        </div>
        {/* 创作工具独立中央视图：由 header「创作工具」按钮进入（tools 页签），独立展示 AI 创作面板 */}
        <div hidden={currentTab !== 'tools'}>
          <section role="tabpanel" aria-label="创作工具">
            <AgentTaskEntrySwitch workId={workId} chapterId={chapterId} />
            {/* W20 T01：Agent 管理不再占右栏，随中央「创作工具」页签展示 */}
            <AgentPanel />
            {/* T3.2：作品级 Agent 工作台（provision / 分组树 / 角色进度 / 工具开关），门控 COLLAB_AGENT */}
            <AgentWorkbenchPanel workId={workId} />
          </section>
        </div>
      </main>
      <aside className={`workbench-right${layoutPlan.right === 'strip' ? ' is-strip' : ''}${layoutPlan.right === 'closed' ? ' is-closed' : ''}`} aria-label="右侧面板栏" data-rail-body={rightRailPlan.body} ref={rightRailRef}>
        <div className="workbench-right-head">
          <Button variant="ghost" size="sm" block onClick={toggleRightPanel}>
            {panels.rightCollapsed && layoutPlan.right !== 'strip' ? '展开右侧栏' : '折叠右侧栏'}
          </Button>
          {/* 布局避让 §3.2：layoutMode 可选配置（auto 按空间自动 / dock 并排 / overlay 浮层），本机持久化 */}
          <label className="workbench-layout-mode" title="右侧面板布局模式（本机记忆）">
            <span>布局</span>
            <select
              aria-label="右侧面板布局模式"
              value={layoutMode}
              onChange={(event) => changeLayoutMode(event.target.value as LayoutMode)}
            >
              <option value="auto">自动</option>
              <option value="dock">并排</option>
              <option value="overlay">浮层</option>
            </select>
          </label>
          {/* W20 T07：面板快捷键默认开启，可随时关闭；输入框内不拦截 */}
          <button type="button" className="workbench-hotkey-toggle" aria-pressed={hotkeysEnabled}
            title="Ctrl+Alt+左/右切换面板，上/下展开或折叠右栏"
            onClick={() => {
              const next = !hotkeysEnabled;
              setPanelHotkeyEnabled(next);
              setHotkeysEnabled(next);
            }}>
            面板快捷键：{hotkeysEnabled ? '开' : '关'}
          </button>
        </div>
        {/* 五级优先级 ①：生成态条带（生成中 / 失败提示） */}
        <GenerationStrip
          workId={workId}
          chapterId={chapterId}
          activePanel={currentPanel}
          onOpenPanel={() => switchPanel('ai')}
          onStateChange={setGenerationState}
        />
        {/* 五级优先级 ②：生成前确认条固定在列表上方 */}
        {rightRailPlan.showExtras ? <GenerationExtrasBar /> : null}
        {context('desktop')}
        {/* ① 条带态：只保留可展开的窄条（内容仍在 DOM 内，CSS 隐藏，便于恢复时零重挂） */}
        {layoutPlan.right === 'strip' && (
          <button
            type="button"
            className="workbench-right-strip"
            aria-label={`展开${PANEL_LABELS[currentPanel]}`}
            onClick={() => { setKnowledgeOpen(false); knowledgeDrawer.current?.close(); openRightPanel(); }}
          >
            <span aria-hidden="true">{PANEL_LABELS[currentPanel].slice(0, 1)}</span>
          </button>
        )}
      </aside>
    </div>
    <dialog ref={leftDialog} className="workbench-dialog left-dialog" aria-labelledby="left-dialog-title" onClose={restoreDialogFocus}>
      <h2 id="left-dialog-title">章节导航</h2>
      <Button variant="ghost" size="sm" block onClick={() => leftDialog.current?.close()}>关闭章节导航</Button>
      {navigationPanel}
    </dialog>
    {/* 窄屏右栏浮层（布局避让 §3.3 / TC-LAY-002）：非模态 + 0.3 遮罩，不占文档流，
        编辑器保持可输入（打开时不抢焦点）；Esc 或点遮罩关闭并把焦点归还触发按钮。
        W4 出入场对称：closing 态保留 DOM 播退场（is-closing），定时器卸载（见 closeRightOverlay） */}
    {rightOverlayVisible || rightOverlayClosing ? (
      <>
        <div
          className={`workbench-overlay-scrim${rightOverlayClosing ? ' is-closing' : ''}`}
          data-testid="right-overlay-scrim"
          aria-hidden="true"
        />
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 非模态浮层容器：Esc 在容器层监听，事件来自面板内焦点元素冒泡 */}
        <aside
          className={`workbench-right is-overlay-panel${rightOverlayClosing ? ' is-closing' : ''}`}
          role="dialog"
          aria-label={PANEL_LABELS[currentPanel]}
          style={{ width: `${Math.min(panels.rightWidth, Math.round(viewportWidth * 0.88))}px` }}
          onKeyDown={(event) => { if (event.key === 'Escape') closeRightOverlay(); }}
        >
          <div className="workbench-right-head">
            <h2 className="workbench-overlay-title">{PANEL_LABELS[currentPanel]}</h2>
            <Button variant="ghost" size="sm" onClick={closeRightOverlay}>关闭右侧面板</Button>
          </div>
          <GenerationExtrasBar />
          {context('overlay')}
        </aside>
      </>
    ) : null}
    {/* 知识库抽屉（T29）：浮层覆盖，不改三栏宽度；关闭后焦点归还「知识库」触发按钮，正文编辑器保持挂载（D01） */}
    <KnowledgeDrawer ref={knowledgeDrawer} workId={workId}
      recommendation={{
        enabled: recommendEnabled,
        chapterId: activeChapterId || null,
        // D-5=A（T3.2）：与右栏推荐共用同一上下文快照与版本号，不另拼请求
        context: { sceneCharacterIds },
        contextVersion: recommendContextVersion
      }}
      onClose={() => {
        // 布局避让 §3.2：抽屉关闭即解除临时让路，右栏按用户上次意图恢复（TC-LAY-003）
        setKnowledgeOpen(false);
        // 归还焦点到触发按钮（复用 returnFocus 机制，与左右侧栏 dialog 一致）
        const trigger = window.document.querySelector<HTMLElement>('.knowledge-trigger');
        trigger?.focus();
      }} />
    <ConflictDialog conflict={writerView.conflict}
      onResolve={(doc) => writerApiRef.current?.resolveConflict(doc) ?? Promise.resolve()}
      onRestore={() => writerApiRef.current?.restoreFromServer() ?? Promise.resolve()}
      onExport={() => writerApiRef.current?.exportRecovery() ?? Promise.resolve('')} />
    {/* W21 T07：章节右键「查看剧情节点 / 关联知识」 */}
    {contextChapter && (
      <ChapterContextDialog
        workId={workId}
        chapterId={contextChapter.id}
        chapterTitle={contextChapter.title}
        onClose={() => setContextChapter(null)}
        onOpenPlotNode={(nodeId) => { setContextChapter(null); openPlotNode(nodeId); }}
      />
    )}
    {metaChapter && (
      <ChapterMetaDialog
        workId={workId}
        chapterId={metaChapter.id}
        chapterTitle={metaChapter.title}
        stage={metaChapter.stage}
        wordTarget={metaChapter.wordTarget}
        stagePipelineEnabled={wbStageEnabled}
        onClose={() => setMetaChapter(null)}
        onSaved={(stage) => {
          void loadNavigation();
          // W19 T05：阶段切换后按阶段给默认右栏面板（不强制锁死，作者仍可自行切换）
          if (wbStageEnabled && stage) switchPanel(defaultPanelForStage(stage));
        }}
      />
    )}
    {/* 评论输入浮层（T09 §3.7）：菜单「添加评论」锚定快照后弹出 */}
    {composer ? (
      <CommentComposer workId={workId} chapterId={chapterId} payload={composer}
        onClose={() => setComposer(null)} />
    ) : null}
    {/* M3c-12 T04：命令面板（palette.enabled 关闭时不渲染入口与浮层，回滚只需关开关） */}
    {paletteEnabled && (
      <Suspense fallback={null}>
        <LazyCommandPalette
          open={palette.open}
          items={paletteItems}
          recent={recentUsage}
          onClose={palette.closePalette}
          onExecute={executePaletteItem}
        />
      </Suspense>
    )}
    {/* 全局 Toast 宿主（T09）：命令层与状态栏共用 */}
    <ToastHost />
    {/* 剧情锚点浮层（T15）：命令触发，Provider 内渲染以复用整树与提示 */}
    {anchorComposer ? (
      <PlotAnchorComposer payload={anchorComposer} onClose={() => setAnchorComposer(null)} />
    ) : null}
    {nodeRefs ? (
      <PlotNodeRefs payload={nodeRefs} onLocate={openPlotNode} onClose={() => setNodeRefs(null)} />
    ) : null}
    {/* W3 6e：章导出预览（先 flush，再读取最新章节；失败可重试或仍然导出） */}
    {exportPreviewEnabled && exportTarget ? (
      <ChapterExportDialog
        workId={workId}
        workTitle={tree?.work.title ?? '作品'}
        chapterId={exportTarget.chapterId}
        chapterTitle={exportTarget.title}
        client={client}
        onFlush={flushActive}
        onClose={() => setExportTarget(null)}
        onNotify={(message) => showToast(message, { durationMs: 2000 })}
      />
    ) : null}
    {/* W3 6f：外观设置（仅纸感主题；开关关闭时不渲染入口） */}
    {paperThemeEnabled && appearanceOpen ? (
      <AppearanceDialog
        theme={editorTheme}
        onChange={setEditorTheme}
        onClose={() => setAppearanceOpen(false)}
      />
    ) : null}
    {/* W4 6g：全书替换（预览零写入、按章独立事务、失败不回滚） */}
    {workReplaceEnabled && workReplaceOpen && tree ? (
      <WorkReplaceDialog
        workId={workId}
        workTitle={tree.work.title}
        chapters={tree.chapters.map((chapter) => ({ id: chapter.id, title: chapter.title, version: chapter.version }))}
        activeChapterId={activeChapterId}
        clientId={clientId}
        client={client}
        onClose={() => setWorkReplaceOpen(false)}
        onApplied={() => { void loadTree(); void loadNavigation(); }}
        onNotify={(message) => showToast(message, { durationMs: 3000 })}
      />
    ) : null}
    {/* W19 T07：底栏写作节奏（本地统计，不进右栏） */}
    {wbRhythmEnabled ? (
      <RhythmFooter
        baselineWords={rhythmBaselineWords}
        currentWords={currentChapter?.word_count ?? 0}
        focusStartedAt={focusStartedAt.current}
        pendingRevisions={currentNavChapter?.pending.revisions ?? 0}
        wordTarget={currentNavChapter?.word_target ?? 0}
      />
    ) : null}
    {/* W19 T08：拖入 Markdown 预览与确认导入 */}
    {importDraft ? (
      <MarkdownImportDialog
        workId={workId}
        draft={importDraft}
        onClose={() => setImportDraft(null)}
        onImported={(result) => {
          void loadTree();
          void loadNavigation();
          // A-5：导入时识别的知识引用块与未匹配标记一并回报
          const parts = ['导入完成'];
          if (result.citation_count > 0) parts.push(`已建立 ${result.citation_count} 条知识引用`);
          if (result.unresolved_citations.length > 0) {
            parts.push(`${result.unresolved_citations.length} 条引用标记未匹配`);
          }
          showToast(parts.join('，'), { durationMs: 3000 });
        }}
      />
    ) : null}
    {/* W19 T06：会话恢复确认 */}
    {sessionRestore ? (
      <SessionRestoreDialog session={sessionRestore} onRestore={applySessionRestore} onDismiss={dismissSessionRestore} />
    ) : null}
  </div>
  </PlotStoreProvider>
  </EditorModeSlotContext.Provider>;
}
