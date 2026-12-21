import type { Candidate, ProseMirrorNode } from '@storyforge/contracts';
import { canonicalizeContent, parseDocument } from '@storyforge/editor-schema';
import { baseKeymap } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { EditorState, Selection, TextSelection, type Plugin } from 'prosemirror-state';
import { DecorationSet, EditorView } from 'prosemirror-view';
import { PreviewDecorationSource, type PreviewActions } from './ai/inline-preview';
import './ai/inline-preview.css';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef, type DragEvent as ReactDragEvent, type ForwardedRef, type MouseEvent as ReactMouseEvent } from 'react';
import 'prosemirror-view/style/prosemirror.css';
import { EditorContextMenuHost, type EditorMenuHostDeps, DEFAULT_CAPABILITIES, createEditorCommandHost } from './context-menu/context-menu-host';
import { buildCommandContext } from './commands/context';
import { createEditorCommandRegistry } from './commands/registry';
import { buildGranularityMenu, createGranularityRegistry, createParagraphGranularityCommands } from './commands/granularity';
import { moveTopLevelBlock, textBlockAt, topLevelBlockStart, type TextBlockRange } from './paragraph-handle';
import { ParagraphHandleMenu, type ParagraphMenuItem } from './paragraph-handle-menu';
import { resolveAvailability, type CommandId, type EditorCommandContext } from './types';
import { createContextMenuPlugin, type ContextMenuRequest, type ContextMenuTrigger } from './plugins/context-menu';
import { createSelectionBarPlugin, type SelectionBarInfo } from './plugins/selection-bar';
import { createTypewriterPlugin } from './plugins/typewriter';
import { createLinkageSelectionPlugin } from './linkage/linkage-selection-plugin';
import type { SelectionContext } from './linkage/types';
import { SelectionBar } from './selection-bar';
import { RoleDecorationSource, marksSignature, type ChapterRoleMarkNotice, type RoleMark } from './role-marks';
import type { Comment, AnnotationRef } from '@storyforge/contracts';
import { COMMENT_ANCHOR_DATA_ATTR, CommentDecorationSource, type CommentDecorationContext } from './decorations/comment-anchors';
import './decorations/comment-anchors.css';
import { AnnotationGutterSource } from '../annotation/annotation-gutter';
import '../annotation/annotation.css';
import { buildPidHighlight } from './lib/pid-highlight';
import { buildFindDecorations, type FindRange } from './find/find-decorations';
import {
  getSessionPasteMode,
  insertSanitizedPaste,
  isRichHtml,
  setSessionPasteMode,
  type PastePayload,
  type PasteSanitizeMode
} from './paste/paste-sanitize';
import { findCharacterAtPosition, type CharacterHoverHit } from '../character/character-hover';
import type { CharacterTermIndex } from '../character/character-name-index';
import {
  createViewportPlugin,
  getViewport,
  resolveScroller,
  resolveViewportRange,
  viewportPluginKey
} from './decorations/viewport';
import { DECORATION_CONFIG } from './decorations/config';
import {
  initialTierState,
  planForTier,
  reduceTier,
  isAutoTierWarmup,
  type DecorationTier,
  type DecorationTierState
} from './decorations/tier';
import {
  createBuildTimer,
  createFpsSampler,
  defaultFrameScheduler,
  defaultNow,
  readMetrics,
  startFpsSampler,
  type DecorationMetrics,
  type FpsSampler
} from './decorations/metrics';
import { UndoBar } from './undo/undo-bar-view';

/** AI 候选预览视图（T25）：装饰层渲染，不接受时正文零写入（D13/D22） */
export interface AiPreviewView {
  /** 发起任务时的选区快照坐标（装饰定位用，不用于请求） */
  anchor: { from: number; to: number } | null;
  candidates: readonly Candidate[];
  activeIndex: number;
  onAccept(candidateId: string): void;
  onReject(candidateId: string): void;
  onRegenerate(): void;
  /** 下一条（候选数 > 1 时操作条展示） */
  onNext?: (() => void) | undefined;
}

export interface ProseMirrorEditorProps {
  initialDocument: ProseMirrorNode;
  readOnly: boolean;
  onDocument(operations: Array<Record<string, unknown>>, document: ProseMirrorNode): void;
  roleMarks?: RoleMark[] | undefined;
  chapterMarks?: ChapterRoleMarkNotice[] | undefined;
  onDismissMark?: ((mark: RoleMark) => void) | undefined;
  /** 右键菜单宿主依赖（缺省不装菜单插件，保留系统菜单作为逃生阀） */
  menu?: EditorMenuHostDeps | undefined;
  /** editor.contextMenu 开关（关时不装插件，回退系统菜单） */
  contextMenuEnabled?: boolean | undefined;
  /** 打字机模式（T12：当前行稳定在 35%–50% 带内） */
  typewriter?: boolean | undefined;
  /** AI 候选内联预览（T25）；缺省不渲染任何装饰 */
  aiPreview?: AiPreviewView | undefined;
  /** 划词浮条（T27，editor.selectionBar；默认关） */
  selectionBar?: boolean | undefined;
  /** 正文锚点定位高亮（T15）：按段落 pid 高亮对应块 */
  highlightPid?: string | undefined;
  /** W1·5b 查找命中（全部浅色 + 当前强调；只做装饰，不写 doc） */
  findMatches?: readonly FindRange[] | undefined;
  /** 当前命中序号 */
  findActiveIndex?: number | undefined;
  /** W1·E1 粘贴净化开关（editor.pasteSanitize） */
  pasteSanitizeEnabled?: boolean | undefined;
  /** 首次粘贴富文本时请求宿主弹选择框 */
  onPastePrompt?: ((payload: PastePayload) => void) | undefined;
  /** W3·6c 角色名索引；缺省不启用悬停识别 */
  characterHoverIndex?: CharacterTermIndex | undefined;
  /** W3·6c 悬停命中回调（null 表示离开） */
  onCharacterHover?: ((hit: (CharacterHoverHit & { rect: { left: number; top: number; bottom: number } }) | null) => void) | undefined;
  /** 评论锚点内联装饰（T05）：与右侧评论面板共用同一份数据源 */
  commentAnchors?: Comment[] | undefined;
  /** 点击评论锚点标记（T05）：由工作台打开评论面板 */
  onOpenComment?: ((commentId: string) => void) | undefined;
  /** M-Ed-6：段落边注点开关（editor.annotationLayer）；关闭时不合并边注点装饰 */
  annotationLayerEnabled?: boolean | undefined;
  /** M-Ed-6：本章批注聚合（与统一批注面板共用一份数据源） */
  annotations?: readonly AnnotationRef[] | undefined;
  /** M-Ed-6：点击段落边注点 → 打开统一批注面板（不移动光标） */
  onOpenAnnotation?: ((pid: string) => void) | undefined;
  /** 装饰降级档位变化（T08）：状态栏展示与手动控制联动；仅在实际变化时回调 */
  onDecorationsTierChange?: ((tier: DecorationTier) => void) | undefined;
  /** 装饰构建指标（T08）：构建耗时 / widget 数 / FPS，驱动自动降级与埋点 */
  onDecorationMetrics?: ((metrics: DecorationMetrics) => void) | undefined;
  /**
   * 装饰层开关（editor.perfDecorations，M-Ed-3/4 D12）：
   * 关闭时不渲染任何正文装饰（角色底纹/归档底纹/评论锚点/AI 预览/段落高亮），行为回到装饰层引入前。
   */
  perfDecorationsEnabled?: boolean | undefined;
  /** 联动开关（editor.linkage，M-Ed-4 T04）：关时不装联动插件，行为与当前一致（D12） */
  linkageEnabled?: boolean | undefined;
  /** 当前章节 id（T04：注入联动上下文） */
  linkageChapterId?: string | undefined;
  /** 联动选区变化（T04）：context 非空 = 有选区；null = 清空。宿主（EditorPane）发布到总线 */
  onLinkageContext?: ((context: SelectionContext | null) => void) | undefined;
  /** W22 段落把手（editor.selectionGranularity）：悬停段落左侧显示把手，点击开段落命令组、拖动重排 */
  paragraphHandleEnabled?: boolean | undefined;
}

/** 跳转目标（T07）：按 pid 强制渲染角色归档 widget，或按 commentId 强制渲染评论锚点 */
export interface FocusDecorationTarget {
  /** 目标文档位置（scrollIntoView 与选区恢复用） */
  pos: number;
  /** 角色归档跳转目标 pid：不受视口与 widget 上限限制，强制以 widget 呈现 */
  pid?: string | undefined;
  /** 评论跳转目标 commentId：即使处于 L3 也渲染该评论锚点 */
  commentId?: string | undefined;
}

/** 编辑器句柄（T09）：暴露 EditorView 给命令层做锚点采集 / 坐标定位 / 选区恢复 */
export interface ProseMirrorEditorHandle {
  /** 当前 EditorView（挂载后可用；卸载后为 undefined） */
  getView(): EditorView | undefined;
  /** 聚焦并恢复到指定位置（§3.4 归还规则） */
  focusAt(pos: number): void;
  /** 跳转目标装饰强制升级（T07）：先滚动到目标，再更新视口，再强制渲染目标装饰，下一帧清除 */
  focusDecoration(target: FocusDecorationTarget): void;
  /** 手动设档（T08）：锁定自动判定；供状态栏「性能模式」等手动控制转发 */
  setTier(tier: DecorationTier): void;
  /** 手动恢复（T08）：解除锁定并回到 L0；供状态栏「恢复装饰」转发 */
  restoreTier(): void;
  /** W1·5b：把指定正文位置滚动到可视区中部（不聚焦、不改选区、不产生事务） */
  scrollToPos(pos: number): void;
  /** W1·E1：应用待定的粘贴（mode 由粘贴选择框决定） */
  applyPendingPaste(mode: PasteSanitizeMode, remember: boolean): boolean;
  /** W1·E1：取消待定粘贴 */
  cancelPendingPaste(): void;
}

export const ProseMirrorEditor = forwardRef<ProseMirrorEditorHandle, ProseMirrorEditorProps>(
  function ProseMirrorEditor(
    { initialDocument, readOnly, onDocument, roleMarks, chapterMarks, menu, contextMenuEnabled = true, typewriter, aiPreview, selectionBar = false, highlightPid, findMatches, findActiveIndex = 0, pasteSanitizeEnabled = false, onPastePrompt, characterHoverIndex, onCharacterHover, commentAnchors, onOpenComment, onDecorationsTierChange, onDecorationMetrics, perfDecorationsEnabled = true, linkageEnabled = false, linkageChapterId, onLinkageContext, annotationLayerEnabled = false, annotations, onOpenAnnotation, paragraphHandleEnabled = false },
    ref: ForwardedRef<ProseMirrorEditorHandle>
  ) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  // 插件在挂载时创建一次，通过 ref 读取最新依赖（保存状态/版本号），避免重建 EditorState
  const menuDeps = useRef(menu);
  menuDeps.current = menu;
  const menuEnabled = useRef(contextMenuEnabled);
  menuEnabled.current = contextMenuEnabled;
  // W22 段落把手：开关与菜单依赖都经 ref 读取，避免重建 EditorState
  const paragraphHandleEnabledRef = useRef(paragraphHandleEnabled);
  paragraphHandleEnabledRef.current = paragraphHandleEnabled;
  const [paragraphHandle, setParagraphHandle] = useState<{ left: number; top: number; block: TextBlockRange } | null>(null);
  const [paragraphMenu, setParagraphMenu] = useState<{ left: number; top: number; items: ParagraphMenuItem[] } | null>(null);
  const paragraphDragRef = useRef<TextBlockRange | null>(null);
  // 三入口共用同一注册表（D12）；段落组只复用既有 AI / 注释命令，不新写第二套执行逻辑
  const paragraphRegistry = useMemo(() => createEditorCommandRegistry(), []);
  const typewriterEnabled = useRef(typewriter === true);
  typewriterEnabled.current = typewriter === true;
  // 菜单请求：插件上报后渲染宿主；选区塌陷时清空（§3.4）
  const [menuRequest, setMenuRequest] = useState<{ payload: ContextMenuRequest; trigger: ContextMenuTrigger } | null>(null);
  const menuOpen = useRef(false);
  menuOpen.current = menuRequest !== null;
  // 划词浮条（T27）：插件上报选区坐标，React 渲染浮条
  const selectionBarEnabled = useRef(selectionBar);
  selectionBarEnabled.current = selectionBar;
  const [selectionBarInfo, setSelectionBarInfo] = useState<SelectionBarInfo | null>(null);
  // TEMP-DIAG：记录浮条状态变化（定位 med2 1024 档，定位后移除）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as unknown as { __sfBar2?: string[] };
    (w.__sfBar2 ??= []).push(`info:${selectionBarInfo ? 'set' : 'null'}`);
  }, [selectionBarInfo]);
  // T04 联动：开关与回调经 ref 读取最新值，避免重建 EditorState / 插件。
  const linkageEnabledRef = useRef(linkageEnabled);
  linkageEnabledRef.current = linkageEnabled;
  const linkageChapterIdRef = useRef(linkageChapterId);
  linkageChapterIdRef.current = linkageChapterId;
  const onLinkageContextRef = useRef(onLinkageContext);
  onLinkageContextRef.current = onLinkageContext;
  // 装饰层开关（editor.perfDecorations，D12）：关闭时不渲染任何正文装饰，回到装饰层引入前的行为。
  const perfDecorationsEnabledRef = useRef(perfDecorationsEnabled);
  perfDecorationsEnabledRef.current = perfDecorationsEnabled;
  // T31：view 就绪后触发重渲染，使 UndoBar 拿到最新 EditorView（ref 变化不触发 React 重渲染）
  const [viewReady, setViewReady] = useState<EditorView | undefined>(undefined);
  const callback = useRef(onDocument);
  callback.current = onDocument;
  // 评论锚点点击（T05）：经 ref 读取最新回调，避免重建 EditorView
  const openCommentRef = useRef(onOpenComment);
  openCommentRef.current = onOpenComment;
  // T07：combinedDecorations 在组件主体稍后才定义；focusDecoration 经 ref 读取最新值。
  const decorationsRef = useRef<((state: EditorState) => DecorationSet) | undefined>(undefined);
  // T08：装饰降级 FSM 状态（ref 持有，避免重建 EditorState；档位变化时经 applyTier 刷新装饰）。
  const tierRef = useRef<DecorationTierState>(initialTierState());
  // T08：档位变化后刷新装饰并上报；经 ref 转发，useImperativeHandle 先于其定义。
  const applyTierRef = useRef<(next: DecorationTierState) => void>(() => {});
  // T08：装饰构建中的 FSM 推进（threshold/buildSample）。只更新 tierRef 与上报，异步刷新装饰，
  // 避免在 setProps 触发的 decorations 回调内再 setProps 造成递归。
  const advanceTierRef = useRef<(next: DecorationTierState) => void>(() => {});
  // T08：构建计时器与 FPS 采样器；装饰每次构建前后打点，驱动自动降级与埋点。
  const buildTimerRef = useRef(createBuildTimer());
  const fpsSamplerRef = useRef<FpsSampler>(createFpsSampler());
  const stopFpsRef = useRef<(() => void) | undefined>(undefined);
  // T08：最近一次构建样本的时间戳（用于 buildSample 的 elapsedMs）；0 表示尚无前次。
  const lastSampleRef = useRef(0);
  // 自动降级预热起点（编辑器挂载时刻）；0 表示尚未挂载。
  const mountedAtRef = useRef(0);
  // T08：tick 定时器句柄（驱动 L2→L3 自动升级）。
  const tickTimerRef = useRef(0);
  // T08：单调时钟（performance.now 或 Date.now），与 buildTimer/FPS 采样共用同一基准。
  const nowRef = useRef(defaultNow);
  // T08：回调经 ref 读取最新 props，避免重建 EditorView / 装饰源。
  const onDecorationsTierChangeRef = useRef(onDecorationsTierChange);
  onDecorationsTierChangeRef.current = onDecorationsTierChange;
  const onDecorationMetricsRef = useRef(onDecorationMetrics);
  onDecorationMetricsRef.current = onDecorationMetrics;
  // T08：评论锚点数据（锚点计数驱动 threshold 判定），经 ref 读取最新值。
  const commentAnchorsRef = useRef(commentAnchors);
  commentAnchorsRef.current = commentAnchors;

  useImperativeHandle(ref, () => ({
    getView: () => view.current,
    focusAt: (pos: number) => {
      const editor = view.current;
      if (!editor) return;
      editor.focus();
      const { state } = editor;
      const clamped = Math.max(0, Math.min(pos, state.doc.content.size));
      editor.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(clamped))));
    },
    // T07：跳转目标强制升级。先滚动目标进视口，再重算视口区间，再设 forced 目标并刷新装饰，
    // 下一帧清除 forced 使装饰恢复正常视口逻辑。全程只做 DOM 装饰，不写 doc、不产生保存事务。
    focusDecoration: (target: FocusDecorationTarget) => {
      const editor = view.current;
      if (!editor) return;
      const { state } = editor;
      const clamped = Math.max(0, Math.min(target.pos, state.doc.content.size));
      // 1) 滚动目标进视口：直接对 DOM 坐标 scrollIntoView，交由视口插件在下一帧重算区间。
      const node = state.doc.nodeAt(clamped);
      const dom = node ? editor.nodeDOM(clamped) : null;
      if (dom instanceof HTMLElement) {
        const scroller = resolveScroller(editor.dom);
        // 优先在工作台滚动容器内滚动；找不到时退化到自身滚动。
        if (scroller) scroller.scrollTop = dom.offsetTop - scroller.clientHeight / 2;
        else dom.scrollIntoView({ block: 'center' });
      }
      // 2) 立即用当前视口重算区间并写入插件状态，确保 forced 装饰与最新视口一致。
      //    视口插件本身在滚动后也会重算，这里提前同步避免一帧内视口区间未更新的窗口。
      const scroller = resolveScroller(editor.dom);
      if (scroller) {
        const bounds = resolveViewportRange(editor, DECORATION_CONFIG.bufferPx, scroller);
        const current = getViewport(editor.state);
        editor.dispatch(
          editor.state.tr
            .setMeta(viewportPluginKey, { ...bounds, version: current.version + 1 })
            .setMeta('addToHistory', false)
        );
      }
      // 3) 设置 forced 目标并刷新装饰：目标即使处于 L1/L2 也以 widget 呈现。
      forcedRef.current = { pid: target.pid ?? null, commentId: target.commentId ?? null };
      const refresh = decorationsRef.current;
      if (!refresh) return;
      editor.setProps({ decorations: refresh });
      // 4) 下一帧清除 forced，恢复正常视口装饰；同时聚焦到目标位置（归还规则）。
      cancelAnimationFrame(forcedFrame.current);
      forcedFrame.current = requestAnimationFrame(() => {
        forcedRef.current = { pid: null, commentId: null };
        const next = decorationsRef.current;
        if (next) editor.setProps({ decorations: next });
      });
      editor.focus();
      editor.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(clamped))));
    },
    // T08：手动设档 / 恢复。经 tierRef 驱动 FSM（manualSet/restore 不受视口影响），
    // 刷新装饰并上报档位变化；只做 DOM 装饰，不写 doc、不产生事务。
    setTier: (tier: DecorationTier) => {
      const next = reduceTier(tierRef.current, { type: 'manualSet', tier });
      applyTierRef.current(next);
    },
    restoreTier: () => {
      const next = reduceTier(tierRef.current, { type: 'restore' });
      applyTierRef.current(next);
    },
    // W1·5b：只滚动，不聚焦、不改选区；供查找条把当前命中滚到可视区中部。
    scrollToPos: (pos: number) => {
      const editor = view.current;
      if (!editor) return;
      const clamped = Math.max(0, Math.min(pos, editor.state.doc.content.size));
      let dom: HTMLElement | null = null;
      try {
        const $pos = editor.state.doc.resolve(clamped);
        const blockPos = $pos.depth > 0 ? $pos.before($pos.depth) : 0;
        const resolved = editor.nodeDOM(blockPos);
        if (resolved instanceof HTMLElement) dom = resolved;
      } catch {
        dom = null;
      }
      const scroller = resolveScroller(editor.dom);
      if (scroller && dom) {
        scroller.scrollTop = dom.offsetTop - scroller.clientHeight / 2;
        return;
      }
      if (dom) {
        dom.scrollIntoView({ block: 'center' });
        return;
      }
      try {
        const coords = editor.coordsAtPos(clamped);
        scroller?.scrollBy?.({ top: coords.top - (scroller.getBoundingClientRect().top + scroller.clientHeight / 2) });
      } catch {
        // 布局异常时忽略
      }
    },
    // W1·E1：应用 / 取消待定粘贴
    applyPendingPaste: (mode: PasteSanitizeMode, remember: boolean) => {
      const editor = view.current;
      const pending = pendingPasteRef.current;
      if (!editor || !pending) return false;
      pendingPasteRef.current = null;
      try {
        const max = editor.state.doc.content.size;
        editor.dispatch(editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, Math.min(pending.from, max), Math.min(pending.to, max))
        ));
      } catch {
        // 选区失效时退回到当前选区插入
      }
      const ok = insertSanitizedPaste(editor, pending.payload, mode);
      if (remember) setSessionPasteMode(mode);
      editor.focus();
      return ok;
    },
    cancelPendingPaste: () => {
      pendingPasteRef.current = null;
    },
  }), []);

  // 装饰源常驻；React 重渲染不会重建 EditorState，也不会产生 transaction。
  const decorationSource = useRef<RoleDecorationSource | undefined>(undefined);
  if (!decorationSource.current) decorationSource.current = new RoleDecorationSource();
  // AI 预览装饰源（T25）：动作回调经 ref 读取最新 props，source 只创建一次
  const aiPreviewRef = useRef(aiPreview);
  aiPreviewRef.current = aiPreview;
  const previewActions = useRef<PreviewActions>({
    accept: (candidateId) => aiPreviewRef.current?.onAccept(candidateId),
    reject: (candidateId) => aiPreviewRef.current?.onReject(candidateId),
    regenerate: () => aiPreviewRef.current?.onRegenerate(),
    next: () => aiPreviewRef.current?.onNext?.(),
  }).current;
  const previewSource = useRef<PreviewDecorationSource | undefined>(undefined);
  if (!previewSource.current) previewSource.current = new PreviewDecorationSource(previewActions);
  // 评论锚点装饰源（T05）：与右侧评论面板共用同一份数据，点击命中打开评论面板
  const commentSource = useRef<CommentDecorationSource | undefined>(undefined);
  if (!commentSource.current) commentSource.current = new CommentDecorationSource();
  // M-Ed-6 边注点装饰源：段首 widget，点击只打开统一批注面板（不移动光标、不写 doc）
  const openAnnotationRef = useRef(onOpenAnnotation);
  openAnnotationRef.current = onOpenAnnotation;
  const annotationSource = useRef<AnnotationGutterSource | undefined>(undefined);
  if (!annotationSource.current) {
    annotationSource.current = new AnnotationGutterSource((pid) => openAnnotationRef.current?.(pid));
  }
  // 开关经 ref 读取，避免重建 EditorView；关闭时不合并任何边注点装饰（D04）
  const annotationLayerRef = useRef(annotationLayerEnabled);
  annotationLayerRef.current = annotationLayerEnabled;
  // 锚点定位高亮（T15）：经 ref 读取最新 pid，重算装饰不重建 EditorState
  const highlightPidRef = useRef(highlightPid);
  highlightPidRef.current = highlightPid;
  // W1·5b 查找装饰：经 ref 读取最新命中，重算装饰不重建 EditorState
  const findMatchesRef = useRef(findMatches);
  findMatchesRef.current = findMatches;
  const findActiveIndexRef = useRef(findActiveIndex);
  findActiveIndexRef.current = findActiveIndex;
  // W1·E1 粘贴净化：开关与宿主弹框回调经 ref 保持最新
  const pasteSanitizeEnabledRef = useRef(pasteSanitizeEnabled);
  pasteSanitizeEnabledRef.current = pasteSanitizeEnabled;
  const onPastePromptRef = useRef(onPastePrompt);
  onPastePromptRef.current = onPastePrompt;
  const pendingPasteRef = useRef<{ payload: PastePayload; from: number; to: number } | null>(null);
  // W3·6c 悬停角色：索引与回调经 ref 保持最新，鼠标监听只注册一次
  const characterHoverIndexRef = useRef(characterHoverIndex);
  characterHoverIndexRef.current = characterHoverIndex;
  const onCharacterHoverRef = useRef(onCharacterHover);
  onCharacterHoverRef.current = onCharacterHover;
  // T07 跳转目标：forcedRef 命中后角色归档/评论锚点即使降级也强制渲染；下一帧清除。
  const forcedRef = useRef<{ pid: string | null; commentId: string | null }>({ pid: null, commentId: null });
  const forcedFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(forcedFrame.current), []);
  // 角色标记 / AI 预览 / 段落高亮共用同一 decorations 入口；均不触发 transaction。
  // T08：每次构建按 planForTier 生成档位计划（widget 预算 / 允许优先级 / 是否全隐藏），
  // 构建前后调用 buildTimer 与 FPS 采样，并用 buildSample/threshold 事件驱动降级 FSM。
  const combinedDecorations = useMemo(
    () => (state: EditorState) => {
      // W1·5b：查找装饰先于装饰层开关计算。关闭正文装饰或处于 L3 时仍保留当前命中（§5.7）。
      const find = buildFindDecorations(
        state.doc,
        findMatchesRef.current ?? [],
        findActiveIndexRef.current,
        !perfDecorationsEnabledRef.current || tierRef.current.tier === 'L3'
      );
      // 装饰层开关（editor.perfDecorations，D12）：关闭时不渲染任何正文装饰，
      // 角色底纹 / 归档底纹 / 评论锚点 / AI 预览 / 段落高亮全部不出现，行为回到装饰层引入前。
      if (!perfDecorationsEnabledRef.current) {
        return find;
      }
      buildTimerRef.current.start();
      const viewport = getViewport(state);
      const forced = forcedRef.current;
      const range = viewport.full ? undefined : { from: viewport.from, to: viewport.to };
      const plan = planForTier(tierRef.current.tier);
      const docChars = state.doc.content.size;
      // 锚点总数 = 评论锚点 + 角色归档标记（两者是正文装饰的主要成本来源）
      const anchorCount = (commentAnchorsRef.current?.length ?? 0) + (marksRef.current?.length ?? 0);
      // 阈值事件：仅在 L0 时可能升 L1；FSM 内部对非 L0/锁定状态自处理，重复发送无害。
      const afterThreshold = reduceTier(tierRef.current, { type: 'threshold', docChars, anchorCount });
      if (afterThreshold !== tierRef.current) advanceTierRef.current(afterThreshold);
      // L3 性能模式：关闭全部正文内联装饰（角色底纹、段落高亮、AI 预览均不渲染；评论也隐藏，仅 forced 目标保留）。
      const role = plan.hideAll
        ? DecorationSet.empty
        : (decorationSource.current?.decorations(state, {
            ...(range ? { range } : {}),
            maxWidgets: plan.allowedWidgetPriorities.includes('P1') ? plan.widgetBudget : 0,
            forcedPid: forced.pid
          }) ?? DecorationSet.empty);
      // AI 预览为 P3：档位不允许 P3 时不渲染（降级为不显示，预览天然只在可见区）。
      const preview = plan.allowedWidgetPriorities.includes('P3')
        ? (previewSource.current?.decorations(state) ?? DecorationSet.empty)
        : DecorationSet.empty;
      // 评论锚点：P0 在 L0–L2 正常渲染；L3 隐藏（forced 目标除外）。档位经 commentContext 传递。
      const commentTier = plan.hideAll ? 'L3' : tierRef.current.tier;
      const commentContext: CommentDecorationContext = forced.commentId
        ? { ...(range ? { range } : {}), tier: 'L0', forcedCommentId: forced.commentId }
        : { ...(range ? { range } : {}), tier: commentTier };
      const comments = commentSource.current?.decorations(state, commentContext) ?? DecorationSet.empty;
      // 边注点优先级 P2：L1/L2/L3 降级时随 P2 关闭（02 §八）；开关关闭时不生成（D04）
      const annotations =
        annotationLayerRef.current && plan.allowedWidgetPriorities.includes('P2')
          ? (annotationSource.current?.decorations(state, {
              ...(range ? { range } : {}),
              maxWidgets: plan.widgetBudget
            }) ?? DecorationSet.empty)
          : DecorationSet.empty;
      const highlight = plan.hideAll
        ? DecorationSet.empty
        : buildPidHighlight(state.doc, highlightPidRef.current);
      // DecorationSet.add(doc, decorations[])：把预览、评论锚点与高亮装饰并入角色标记集合
      let merged = preview === DecorationSet.empty ? role : role.add(state.doc, preview.find());
      if (comments !== DecorationSet.empty) merged = merged.add(state.doc, comments.find());
      if (annotations !== DecorationSet.empty) merged = merged.add(state.doc, annotations.find());
      if (highlight !== DecorationSet.empty) merged = merged.add(state.doc, highlight.find());
      if (find !== DecorationSet.empty) merged = merged.add(state.doc, find.find());
      // T08：构建打点。widget 数 = 装饰总数（node+inline+widget 条目）；FPS 由 rAF 采样循环写入。
      const widgetCount = merged.find().length;
      const buildMs = buildTimerRef.current.end();
      const now = nowRef.current();
      const elapsedMs = lastSampleRef.current > 0 ? now - lastSampleRef.current : 0;
      lastSampleRef.current = now;
      const fps = fpsSamplerRef.current.fps(now);
      const metrics = readMetrics(buildTimerRef.current, widgetCount, fpsSamplerRef.current, now);
      // FSM 驱动：buildSample 只在慢帧/FPS 异常时可能升降档；hardFloor 可无视手动锁定。
      // 预热窗口（章节打开后的首屏渲染与首次排版）内的慢帧/FPS 不代表持续性能，不参与自动降级：
      // 否则大章节在负载较高的机器上一打开就降到 L2，角色归档 widget 全部被隐藏。
      const sinceMountMs = mountedAtRef.current > 0 ? now - mountedAtRef.current : 0;
      if (!isAutoTierWarmup(sinceMountMs)) {
        const next = reduceTier(tierRef.current, { type: 'buildSample', buildMs, fps, elapsedMs });
        if (next !== tierRef.current) advanceTierRef.current(next);
      }
      // 埋点上报延迟到渲染后（onDecorationMetrics 在 editor-pane 触发 setState，不能在渲染期调用）。
      queueMicrotask(() => onDecorationMetricsRef.current?.(metrics));
      return merged;
    },
    []
  );
  // T07：focusDecoration 经 ref 读取最新装饰函数（useImperativeHandle 在其之前声明）。
  decorationsRef.current = combinedDecorations;
  // T08：档位变化落地。更新 tierRef、刷新装饰（setProps，不产生事务）、上报档位变化。
  // 仅在 tier 实际变化时回调，避免手动 setTier 到当前档位或自动判定抖动造成重复上报。
  applyTierRef.current = (next: DecorationTierState) => {
    const prev = tierRef.current.tier;
    tierRef.current = next;
    if (next.tier !== prev) onDecorationsTierChangeRef.current?.(next.tier);
    view.current?.setProps({ decorations: combinedDecorations });
  };
  // T08：构建中 FSM 推进（threshold/buildSample）。更新档位并上报，装饰刷新延后到构建完成之后，
  // 避免 setProps 触发 decorations 回调再 setProps 的递归（ProseMirror 会在渲染循环中警告/死循环）。
  advanceTierRef.current = (next: DecorationTierState) => {
    const prev = tierRef.current.tier;
    tierRef.current = next;
    if (next.tier !== prev) {
      onDecorationsTierChangeRef.current?.(next.tier);
      queueMicrotask(() => view.current?.setProps({ decorations: combinedDecorations }));
    }
  };
  const marksRef = useRef(roleMarks);
  marksRef.current = roleMarks;
  const signature = marksSignature(roleMarks);

  const [dismissedNotices, setDismissedNotices] = useState<string[]>([]);
  const notices = (chapterMarks ?? [])
    .map((notice, index) => ({ key: `${index}:${notice.label}`, label: notice.label }))
    .filter((notice) => !dismissedNotices.includes(notice.key));

  useEffect(() => {
    if (!host.current) return;
    const source = decorationSource.current;
    if (!source) return;
    source.setMarks(marksRef.current);
    const plugins: Plugin[] = [
      history(),
      keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
      keymap(baseKeymap),
      // 打字机行位跟随（T12）：默认关闭，由工作台模式驱动；滚动容器为工作台正文区
      createTypewriterPlugin({ getEnabled: () => typewriterEnabled.current, scrollerSelector: '.workbench-center' }),
      // 视口追踪（T02）：装饰源只生成视口 ± buffer 内的内容
      createViewportPlugin()
    ];
    // 划词浮条（T27）：默认关；打开后插件只上报选区坐标
    if (selectionBarEnabled.current) {
      (window as unknown as { __sfBar2?: string[] }).__sfBar2 ??= [];
      ((window as unknown as { __sfBar2: string[] }).__sfBar2).push('install');
      plugins.push(createSelectionBarPlugin({ onSelectionChange: setSelectionBarInfo }));
    }
    // 联动选区（T04，editor.linkage）：开关打开时上报选区上下文；关闭时不装，行为与当前一致（D12）
    if (linkageEnabledRef.current) {
      plugins.push(createLinkageSelectionPlugin({
        chapterId: linkageChapterIdRef.current ?? '',
        enabled: true,
        onContext: (context) => onLinkageContextRef.current?.(context)
      }));
    }
    // 右键菜单（T08）：宿主导入依赖且开关打开时安装，否则保留浏览器系统菜单
    if (menuDeps.current && menuEnabled.current) {
      plugins.push(createContextMenuPlugin({
        getBaseVersion: () => menuDeps.current?.getBaseVersion() ?? 0,
        onRequestMenu: (payload, trigger) => setMenuRequest({ payload, trigger })
      }));
    }
    const state = EditorState.create({ doc: parseDocument(initialDocument), plugins });
    const editor = new EditorView(host.current, {
      state,
      editable: () => !readOnly,
      decorations: combinedDecorations,
      // 点击评论锚点标记（T05）：命中 data-comment-id 时打开评论面板，不落选区
      handleClick(view, _pos, event) {
        const target = event.target as HTMLElement | null;
        if (!target) return false;
        const id = target.closest<HTMLElement>(`[${COMMENT_ANCHOR_DATA_ATTR}]`)?.getAttribute(COMMENT_ANCHOR_DATA_ATTR);
        if (!id) return false;
        openCommentRef.current?.(id);
        return true;
      },
      // W1·E1：粘贴净化。首次富文本粘贴交给宿主弹选择框，之后按会话选择直接净化。
      handlePaste(pasteView, event) {
        if (!pasteSanitizeEnabledRef.current) return false;
        const clipboard = event.clipboardData;
        if (!clipboard) return false;
        const html = clipboard.getData('text/html');
        const text = clipboard.getData('text/plain');
        if (!html || !html.trim()) return false;
        event.preventDefault();
        const payload = { html, text };
        const sessionMode = getSessionPasteMode();
        if (sessionMode) {
          insertSanitizedPaste(pasteView, payload, sessionMode);
          return true;
        }
        if (!isRichHtml(html)) {
          insertSanitizedPaste(pasteView, payload, 'basic');
          setSessionPasteMode('basic');
          return true;
        }
        pendingPasteRef.current = {
          payload,
          from: pasteView.state.selection.from,
          to: pasteView.state.selection.to
        };
        if (onPastePromptRef.current) {
          onPastePromptRef.current(payload);
        } else {
          // 无宿主弹框（嵌入场景）时按基本格式处理，避免粘贴被吞掉
          insertSanitizedPaste(pasteView, payload, 'basic');
          pendingPasteRef.current = null;
        }
        return true;
      },
      dispatchTransaction(transaction) {
        const next = editor.state.apply(transaction);
        editor.updateState(next);
        // 菜单打开期间选区塌陷 → 关闭菜单且不执行动作（§3.4）
        if (menuOpen.current && next.selection.empty) {
          menuOpen.current = false;
          setMenuRequest(null);
        }
        if (transaction.docChanged) {
          callback.current(transaction.steps.map((step) => step.toJSON()), next.doc.toJSON() as ProseMirrorNode);
        }
      }
    });
    view.current = editor;
    // 自动降级预热起点：从此时刻起的预热窗口内不采信慢帧/FPS（见 combinedDecorations）。
    mountedAtRef.current = nowRef.current();
    setViewReady(editor);
    // T08：启动 rAF FPS 采样循环（装饰构建时读取 FPS 驱动自动降级）。
    stopFpsRef.current = startFpsSampler(fpsSamplerRef.current, defaultFrameScheduler);
    // T08：每 1s 发 tick 驱动 L2→L3 自动升级（tick 只在 L2 时累计持续时长）。
    tickTimerRef.current = window.setInterval(() => {
      const next = reduceTier(tierRef.current, { type: 'tick', elapsedMs: 1000 });
      if (next !== tierRef.current) applyTierRef.current(next);
    }, 1000);
    // T08：首帧上报当前档位（L0），让状态栏在编辑器挂载后立即显示装饰控制区。
    queueMicrotask(() => onDecorationsTierChangeRef.current?.(tierRef.current.tier));
    return () => {
      stopFpsRef.current?.();
      stopFpsRef.current = undefined;
      window.clearInterval(tickTimerRef.current);
      editor.destroy();
      view.current = undefined;
      setViewReady(undefined);
    };
  }, []);

  // W3·6c：悬停角色识别（250ms 延迟；离开编辑器 300ms 后清除，给悬停卡留出移入时间）
  useEffect(() => {
    const dom = view.current?.dom;
    if (!dom) return;
    let moveTimer: ReturnType<typeof setTimeout> | undefined;
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;
    const onMouseMove = (event: MouseEvent): void => {
      if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = undefined; }
      if (moveTimer) clearTimeout(moveTimer);
      moveTimer = setTimeout(() => {
        const editor = view.current;
        const index = characterHoverIndexRef.current;
        if (!editor || !index) return;
        const coords = editor.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!coords) { onCharacterHoverRef.current?.(null); return; }
        const hit = findCharacterAtPosition(editor.state.doc, coords.pos, index);
        if (!hit) { onCharacterHoverRef.current?.(null); return; }
        let rect = { left: event.clientX, top: event.clientY, bottom: event.clientY };
        try {
          const start = editor.coordsAtPos(hit.from);
          const end = editor.coordsAtPos(hit.to);
          rect = { left: start.left, top: start.top, bottom: end.bottom };
        } catch {
          // 布局异常时退回鼠标位置
        }
        onCharacterHoverRef.current?.({ ...hit, rect });
      }, 250);
    };
    const onMouseLeave = (): void => {
      if (moveTimer) { clearTimeout(moveTimer); moveTimer = undefined; }
      leaveTimer = setTimeout(() => onCharacterHoverRef.current?.(null), 300);
    };
    dom.addEventListener('mousemove', onMouseMove);
    dom.addEventListener('mouseleave', onMouseLeave);
    return () => {
      if (moveTimer) clearTimeout(moveTimer);
      if (leaveTimer) clearTimeout(leaveTimer);
      dom.removeEventListener('mousemove', onMouseMove);
      dom.removeEventListener('mouseleave', onMouseLeave);
    };
  }, []);
  useEffect(() => {
    const source = decorationSource.current;
    if (!source) return;
    if (!source.setMarks(roleMarks)) return;
    view.current?.setProps({ decorations: combinedDecorations });
  }, [signature, combinedDecorations]);

  // 评论锚点变化：只刷新装饰，不触发 dispatch、不重建文档。
  useEffect(() => {
    const source = commentSource.current;
    if (!source) return;
    if (!source.setComments(commentAnchors)) return;
    view.current?.setProps({ decorations: combinedDecorations });
  }, [commentAnchors, combinedDecorations]);

  // M-Ed-6 批注变化：只刷新装饰，不触发 dispatch、不重建文档。
  useEffect(() => {
    const source = annotationSource.current;
    if (!source) return;
    if (!source.setAnnotations(annotations)) return;
    view.current?.setProps({ decorations: combinedDecorations });
  }, [annotations, combinedDecorations]);

  // 锚点定位高亮变化（T07/T15）：高亮目标 pid 走 forced 路径，即使处于 L1/L2 也以 widget 呈现，
  // 下一帧清除 forced 恢复正常视口装饰；只刷新装饰，不修改文档。
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (highlightPid) {
      forcedRef.current = { pid: highlightPid, commentId: null };
      editor.setProps({ decorations: combinedDecorations });
      cancelAnimationFrame(forcedFrame.current);
      forcedFrame.current = requestAnimationFrame(() => {
        forcedRef.current = { pid: null, commentId: null };
        editor.setProps({ decorations: combinedDecorations });
      });
    } else {
      // 清空高亮：直接刷新装饰，不设 forced。
      editor.setProps({ decorations: combinedDecorations });
    }
  }, [highlightPid, combinedDecorations]);

  // W1·5b 查找命中变化：只刷新装饰，不产生事务。
  useEffect(() => {
    view.current?.setProps({ decorations: combinedDecorations });
  }, [findMatches, findActiveIndex, combinedDecorations]);

  // AI 预览变化：重建当前激活候选的装饰（候选到达 / 切换下一条 / 任务清空）
  useEffect(() => {
    const source = previewSource.current;
    if (!source) return;
    const active = aiPreview ? aiPreview.candidates[aiPreview.activeIndex] : undefined;
    const anchor = active && aiPreview?.anchor
      ? { candidate: active, position: aiPreview.anchor }
      : null;
    const changed = source.setAnchor(anchor, aiPreview?.activeIndex ?? 0, aiPreview?.candidates.length ?? 0);
    if (!changed) return;
    view.current?.setProps({ decorations: combinedDecorations });
  });

  useEffect(() => { view.current?.setProps({ editable: () => !readOnly }); }, [readOnly]);

  // 「更多」：以浮条位置与当前选区打开同构菜单（§3.1）
  const openMenuAtSelection = useCallback((): void => {
    const editor = view.current;
    const deps = menuDeps.current;
    if (!editor || !deps) return;
    const { from, to } = editor.state.selection;
    let coords = selectionBarInfo?.coords;
    if (!coords) {
      try {
        const at = editor.coordsAtPos(to);
        coords = { top: at.top, bottom: at.bottom, left: at.left, right: at.right };
      } catch {
        return;
      }
    }
    setSelectionBarInfo(null);
    setMenuRequest({
      payload: {
        snapshot: {
          from,
          to,
          text: editor.state.doc.textBetween(from, to, '\n', '\n'),
          baseVersion: deps.getBaseVersion()
        },
        coords
      },
      trigger: 'keyboard'
    });
  }, [selectionBarInfo]);

  // ───────────────────────── W22 段落把手（粒度扩展补齐） ─────────────────────────
  // 悬停顶层文本块 → 左侧把手；点击开段落命令组（润色/扩写/改写/加待办），拖动重排顶层块。
  // 命令一律复用同一 EditorCommand 注册表与宿主，不新写执行逻辑；关闭开关时完全不渲染。
  function buildParagraphContext(block: TextBlockRange): EditorCommandContext | null {
    const deps = menuDeps.current;
    const editor = view.current;
    if (!deps || !editor) return null;
    return buildCommandContext(
      {
        snapshot: {
          from: block.from,
          to: block.to,
          text: block.text,
          baseVersion: deps.getBaseVersion()
        },
        readonly: deps.readonly,
        saveState: deps.saveState,
        aiTaskRunning: deps.aiTaskRunning ?? false,
        capabilities: deps.capabilities ?? DEFAULT_CAPABILITIES,
        host: createEditorCommandHost(deps, editor)
      },
      typeof localStorage !== 'undefined' ? localStorage : undefined
    );
  }

  function paragraphHandlerFor(id: CommandId, context: EditorCommandContext): (() => void) | undefined {
    const command = paragraphRegistry.get(id);
    if (!command) return undefined;
    const availability = resolveAvailability(context, command.when);
    if (availability.hidden || !availability.available) return undefined;
    return () => { void command.run(context); };
  }

  function openParagraphMenu(block: TextBlockRange): void {
    const editor = view.current;
    const context = buildParagraphContext(block);
    if (!editor || !context) return;
    // 先选中整段：菜单打开期间选区稳定，菜单动作以快照为准
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, block.from, block.to)));
    const items = buildGranularityMenu(
      createGranularityRegistry(
        createParagraphGranularityCommands({
          polish: paragraphHandlerFor('ai.polish', context),
          expand: paragraphHandlerFor('ai.expand', context),
          rewrite: paragraphHandlerFor('ai.rewrite', context),
          addTodo: paragraphHandlerFor('todo.add', context)
        })
      ),
      'paragraph'
    ).map((item) => ({
      id: item.id,
      label: item.label,
      cost: item.cost,
      disabled: item.disabled,
      run: item.run
    }));
    let coords = { left: paragraphHandle?.left ?? 8, top: paragraphHandle?.top ?? 8 };
    try {
      const at = editor.coordsAtPos(block.from);
      coords = { left: at.left, top: at.bottom + 4 };
    } catch {
      // jsdom / 布局异常时保持把手位置，不阻塞菜单
    }
    setParagraphMenu({
      left: Math.max(8, Math.min(coords.left, window.innerWidth - 160)),
      top: Math.max(8, Math.min(coords.top, window.innerHeight - 132)),
      items
    });
  }

  function handleParagraphMouseMove(event: ReactMouseEvent<HTMLDivElement>): void {
    if (!paragraphHandleEnabledRef.current || !menuDeps.current || menuDeps.current.readonly || paragraphMenu) {
      return;
    }
    // 指针落在把手/菜单自身时不重算，避免刚移到把手就因坐标脱离正文而消失
    const target = event.target;
    if (target instanceof Element && target.closest('.paragraph-handle, .paragraph-handle-menu')) return;
    const editor = view.current;
    if (!editor) return;
    const pos = editor.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!pos) {
      setParagraphHandle(null);
      return;
    }
    const block = textBlockAt(editor.state.doc, pos.pos);
    if (!block) {
      setParagraphHandle(null);
      return;
    }
    let top = 0;
    try { top = editor.coordsAtPos(block.from).top; } catch { top = 0; }
    const rect = editor.dom.getBoundingClientRect();
    const left = Math.max(4, rect.left - 30);
    setParagraphHandle((current) =>
      current
      && current.block.index === block.index
      && current.block.from === block.from
      && Math.abs(current.top - top) < 0.5
      && Math.abs(current.left - left) < 0.5
        ? current
        : { left, top, block }
    );
  }

  function handleParagraphClick(event: ReactMouseEvent<HTMLButtonElement>): void {
    event.preventDefault();
    event.stopPropagation();
    const editor = view.current;
    if (!editor || !paragraphHandle) return;
    const block = textBlockAt(editor.state.doc, paragraphHandle.block.from) ?? paragraphHandle.block;
    openParagraphMenu(block);
  }

  function handleParagraphDragStart(event: ReactDragEvent<HTMLButtonElement>): void {
    if (!paragraphHandle) return;
    paragraphDragRef.current = paragraphHandle.block;
    event.dataTransfer.setData('application/x-storyforge-paragraph', String(paragraphHandle.block.index));
    event.dataTransfer.effectAllowed = 'move';
  }

  function handleParagraphDrop(event: ReactDragEvent<HTMLDivElement>): void {
    const source = paragraphDragRef.current;
    paragraphDragRef.current = null;
    if (!source) return;
    event.preventDefault();
    const editor = view.current;
    if (!editor) return;
    const pos = editor.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!pos) return;
    const target = textBlockAt(editor.state.doc, pos.pos);
    if (!target || target.index === source.index) return;
    const dom = editor.nodeDOM(topLevelBlockStart(editor.state.doc, target.index));
    const rect = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null;
    const after = rect ? event.clientY > rect.top + rect.height / 2 : false;
    const tr = editor.state.tr;
    if (moveTopLevelBlock(tr, source.index, target.index, after)) {
      editor.dispatch(tr);
      editor.focus();
    }
    setParagraphHandle(null);
  }

  // 菜单点外关闭；滚动时把手与菜单一起收起，避免固定定位残留
  useEffect(() => {
    if (!paragraphMenu) return;
    const onDown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.paragraph-handle-menu, .paragraph-handle')) return;
      setParagraphMenu(null);
    };
    window.document.addEventListener('mousedown', onDown, true);
    return () => window.document.removeEventListener('mousedown', onDown, true);
  }, [paragraphMenu]);

  useEffect(() => {
    if (!paragraphHandle && !paragraphMenu) return;
    const hide = (): void => {
      setParagraphHandle(null);
      setParagraphMenu(null);
    };
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [paragraphHandle, paragraphMenu]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const next = parseDocument(initialDocument);
    // 仅 pid 变化不重置 EditorState，避免丢光标；正文变化仍正常同步
    if (canonicalizeContent(editor.state.doc.toJSON()) === canonicalizeContent(next.toJSON())) return;
    editor.updateState(EditorState.create({ doc: next, plugins: editor.state.plugins }));
  }, [initialDocument]);

  return (
    <div
      className="role-mark-editor"
      data-diag-bar={selectionBar ? 'on' : 'off'}
      data-diag-bar-info={selectionBarInfo ? 'set' : 'null'}
      data-diag-menu={menu ? 'on' : 'off'}
      data-diag-view-ready={viewReady ? 'on' : 'off'}
      onMouseMove={paragraphHandleEnabled ? handleParagraphMouseMove : undefined}
      onMouseLeave={() => { if (!paragraphMenu) setParagraphHandle(null); }}
      onDragOver={(event) => { if (paragraphDragRef.current) event.preventDefault(); }}
      onDrop={handleParagraphDrop}
    >
      {notices.length > 0 ? (
        <div role="status" className="role-mark-notice" aria-label="归档角色提示">
          {notices.map((notice) => (
            <p key={notice.key} className="role-mark-notice-item">
              <span>{notice.label}</span>
              <button
                type="button"
                aria-label={`关闭提示：${notice.label}`}
                onClick={() => setDismissedNotices((dismissed) => [...dismissed, notice.key])}
              >
                关闭
              </button>
            </p>
          ))}
        </div>
      ) : null}
      {/* contenteditable 的通用容器必须带 textbox 角色，aria-label 才合法 */}
      <div ref={host} role="textbox" aria-multiline="true" aria-label="富文本正文" />
      {/* W22 段落把手：点击开段落命令组；拖动调整顶层块顺序（开关关闭时不渲染） */}
      {paragraphHandleEnabled && paragraphHandle ? (
        <button
          type="button"
          className="paragraph-handle"
          style={{ left: paragraphHandle.left, top: paragraphHandle.top }}
          aria-label="段落操作，可拖动调整顺序"
          title="拖动调整段落顺序；点击打开段落操作"
          draggable
          onClick={handleParagraphClick}
          onDragStart={handleParagraphDragStart}
          onDragEnd={() => { paragraphDragRef.current = null; }}
        >
          <svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
            <g fill="currentColor">
              <circle cx="3" cy="3" r="1.2" /><circle cx="7" cy="3" r="1.2" />
              <circle cx="3" cy="8" r="1.2" /><circle cx="7" cy="8" r="1.2" />
              <circle cx="3" cy="13" r="1.2" /><circle cx="7" cy="13" r="1.2" />
            </g>
          </svg>
        </button>
      ) : null}
      {paragraphMenu ? (
        <ParagraphHandleMenu
          items={paragraphMenu.items}
          left={paragraphMenu.left}
          top={paragraphMenu.top}
          onClose={() => setParagraphMenu(null)}
        />
      ) : null}
      {/* T31 撤销条：3s 内可还原写类动作（§3.13 + D26 + TC-ED-MENU-10） */}
      <UndoBar view={viewReady} />
      {/* T08/T09/T10 菜单宿主：插件上报请求 → 命令注册表 → Portal（§三决策 1） */}
      {menu ? (
        <EditorContextMenuHost
          view={viewReady}
          request={menuRequest}
          deps={menu}
          onClose={() => setMenuRequest(null)}
        />
      ) : null}
      {/* T27 划词浮条：默认关；「更多」复用同一菜单宿主 */}
      {menu && selectionBar && viewReady && selectionBarInfo ? (
        <SelectionBar
          view={viewReady}
          menu={menu}
          coords={selectionBarInfo.coords}
          onDismiss={() => setSelectionBarInfo(null)}
          onMore={contextMenuEnabled ? openMenuAtSelection : undefined}
        />
      ) : null}
    </div>
  );
});

