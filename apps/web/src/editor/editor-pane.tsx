import { createPortal } from 'react-dom';
import type { Comment, AnnotationRef, ProseMirrorNode } from '@storyforge/contracts';
import {
  canonicalizeContent,
  documentToMarkdown,
  markdownToDocument,
  parseDocument,
  replaceDocumentOperations
} from '@storyforge/editor-schema';
import { Button } from '@storyforge/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useSelectionTask, type StartSelectionTaskInput } from './ai/use-selection-task';
import { buildCommandContext } from './commands/context';
import { createEditCommands } from './commands/edit';
import { createCommandRegistry } from './commands/registry';
import { syncEditorBridge, type EditorBridgeRef } from './command-bridge';
import type { AiSelectionTaskInput, CommandId } from './types';
import {
  createEditorCommandHost,
  DEFAULT_CAPABILITIES,
  type EditorMenuHostDeps
} from './context-menu/context-menu-host';
import { useEditorModeSlot } from './editor-mode-slot';
import { MarkdownEditor } from './markdown-editor';
import { ProseMirrorEditor, type AiPreviewView, type ProseMirrorEditorHandle } from './prosemirror-editor';
import type { ChapterRoleMarkNotice, RoleMark } from './role-marks';
import type { DecorationTier } from './decorations/tier';
import { getLinkageBus } from './linkage/linkage-bus';
import type { SelectionContext } from './linkage/types';
import { EditorStatusBar, type EditorSessionStats } from './status-bar/editor-status-bar';
import { PlotChapterHooks } from '../plot/plot-chapter-hooks';
import { PlotChapterFacts } from '../plot/plot-chapter-facts';
import { PlotChapterFeedback } from '../plot/plot-chapter-feedback';
import { useShortcuts } from './shortcuts/use-shortcuts';
import { createShortcutPersistence } from './shortcuts/persistence';
import { ShortcutsSettingsModal } from './shortcuts/shortcuts-settings';
import { useCharacterCount } from './status-bar/use-character-count';
import { DraftOriginBadge } from './draft-origin-badge';
import { paragraphPidAt } from './draft-origin';
import { readFeatureFlag } from './feature-flags';
import { EditorToolbar, type ToolbarAction } from './toolbar/editor-toolbar';
import { useToolbarCollapse } from './toolbar/use-toolbar-collapse';
import { FindBar, replaceDisabledReason, type FindBarSnapshot } from './find/find-bar';
import { showToast } from './lib/toast';
import { describeEntryLaunchFailure, launchAgentTaskEntry } from '../agent-task/agent-task-entry-adapter';
import { PasteSanitizeDialog } from './paste/paste-sanitize-dialog';
import type { PastePayload } from './paste/paste-sanitize';
import { useCharacterDirectory } from '../character/use-character-directory';
import { buildCharacterTermIndex } from '../character/character-name-index';
import { CharacterHoverCard } from '../character/character-hover-card';
import type { CharacterHoverHit } from '../character/character-hover';
import './toolbar/editor-toolbar.css';
import './status-bar/editor-status-bar.css';

// W1·5b：本次会话内按章记住查找词（切页签/切换章节后切回可恢复，§5.6）
const findMemory = new Map<string, { query: string; replacement: string }>();

/** 仅供测试复位会话级查找记忆 */
export function resetFindMemoryForTest(): void {
  findMemory.clear();
}

export interface EditorPaneProps {  initialDocument: ProseMirrorNode;
  readOnly: boolean;
  onDocument(operations: Array<Record<string, unknown>>, document: ProseMirrorNode): void;
  onMarkdownDraft(source: string): Promise<void>;
  roleMarks?: RoleMark[] | undefined;
  chapterMarks?: ChapterRoleMarkNotice[] | undefined;
  onDismissMark?: ((mark: RoleMark) => void) | undefined;
  /** 右键菜单依赖（D12 三入口之一；缺省不启用菜单） */
  menu?: EditorMenuHostDeps | undefined;
  /** editor.contextMenu 开关（关时回退系统菜单） */
  contextMenuEnabled?: boolean | undefined;
  /** 联动开关（editor.linkage，M-Ed-4 T04）：关时不装联动插件，行为与当前一致（D12） */
  linkageEnabled?: boolean | undefined;
  /** 装饰层开关（editor.perfDecorations，M-Ed-3/4 D12）：关时不渲染任何正文装饰 */
  perfDecorationsEnabled?: boolean | undefined;
  /** 当前章节 id（底栏字数的会话基线按章节重置；同时注入联动上下文） */
  chapterId?: string | undefined;
  /** 焦点模式（工具栏默认折叠；底栏精简） */
  isFocus?: boolean | undefined;
  /** 打字机模式（当前行行位跟随） */
  typewriter?: boolean | undefined;
  /** 接受 AI 候选后刷新权威正文 */
  onAiAccepted?: ((chapterVersion: number) => Promise<void> | void) | undefined;
  /** 当前权威文档版本（T26 版本冲突门禁；与任务 base_version 不一致即拒绝接受） */
  documentVersion?: number | undefined;
  /** 是否存在未落盘修改（T26：先同步再接受，避免覆盖本地写入） */
  hasPendingWrites?: boolean | undefined;
  /** 划词浮条（T27，editor.selectionBar；默认关） */
  selectionBar?: boolean | undefined;
  /** 正文锚点定位高亮（T15）：从关联段落跳回正文时高亮该段 */
  highlightPid?: string | undefined;
  /** 评论锚点内联装饰（T05）：与右侧评论面板共用同一份数据源 */
  commentAnchors?: Comment[] | undefined;
  /** 点击评论锚点标记（T05）：由工作台打开评论面板 */
  onOpenComment?: ((commentId: string) => void) | undefined;
  /** M-Ed-6：正文批注与知识引用开关（editor.annotationLayer）；关闭时不渲染边注点 */
  annotationLayerEnabled?: boolean | undefined;
  /** M-Ed-6：本章批注聚合（与统一批注面板共用一份数据源） */
  annotations?: readonly AnnotationRef[] | undefined;
  /** M-Ed-6：点击段落边注点 → 打开统一批注面板 */
  onOpenAnnotation?: ((pid: string) => void) | undefined;
  /**
   * 编辑器句柄外抛（M-Ed-5 T03）：多页签切换前从 getView() 读取 selection / scrollTop，
   * 切回时据此恢复；不传时行为与当前完全一致。
   */
  editorHandleRef?: MutableRefObject<ProseMirrorEditorHandle | null> | undefined;
  /** 本章钩子回收章节候选（M3c-6 T03 §6.2）：同作品章节 {id,title}，来自 tree.chapters */
  hookChapterOptions?: ReadonlyArray<{ id: string; title: string }> | undefined;
  /**
   * 命令面板桥接（M3c-12 T03）：富文本且 view 就绪时注册，Markdown / 未挂载时置空，
   * 面板据此整组隐藏编辑器命令；不传时行为与改造前一致。
   */
  commandBridgeRef?: EditorBridgeRef | undefined;
  /** W22 段落把手（editor.selectionGranularity）：关闭时不渲染把手，行为与改造前一致 */
  paragraphHandleEnabled?: boolean | undefined;
  /** W1 5a：打开本章大纲（工具栏入口） */
  onOpenChapterOutline?: (() => void) | undefined;
  /** W1 5c：外部请求打开查找替换并预填（统一为规范名） */
  findRequest?: { query: string; replacement: string; expand: boolean; nonce: number } | null | undefined;
  /** W3 6b：会话统计（跨章节，由工作台维护） */
  sessionStats?: EditorSessionStats | undefined;
  /** W3 6b：上报本章净增与当前字数 */
  onSessionCount?: ((input: { chapterId: string; chapterNet: number; chars: number; reset?: boolean }) => void) | undefined;
  /** W3 6d：阅读模式（只读、隐藏工具栏/状态栏/装饰，Esc 由工作台退出） */
  readingMode?: boolean | undefined;
  /** W3 6c：点击悬停卡「打开档案」 */
  onOpenCharacter?: ((characterId: string) => void) | undefined;
  /** W4 6g：全书替换入口（仅开关开启时显示） */
  onOpenWorkReplace?: (() => void) | undefined;
}

export function EditorPane({
  initialDocument, readOnly, onDocument, onMarkdownDraft, roleMarks, chapterMarks, onDismissMark,
  menu, contextMenuEnabled = true, linkageEnabled = false, chapterId, isFocus = false, typewriter = false, onAiAccepted,
  documentVersion, hasPendingWrites = false, selectionBar = false, highlightPid, commentAnchors, onOpenComment,
  perfDecorationsEnabled = true, editorHandleRef, hookChapterOptions, commandBridgeRef,
  annotationLayerEnabled = false, annotations, onOpenAnnotation, paragraphHandleEnabled = false,
  onOpenChapterOutline, findRequest, sessionStats, onSessionCount, readingMode = false, onOpenCharacter, onOpenWorkReplace
}: EditorPaneProps) {
  const modeSlot = useEditorModeSlot();
  const [document, setDocument] = useState(initialDocument);
  const [mode, setMode] = useState<'rich' | 'markdown'>('rich');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  // W1·5b：查找替换（默认关；关闭时不拦截 Ctrl+F，浏览器查找照常）
  const [findEnabled] = useState(() => readFeatureFlag('editor.findReplace'));
  const [chapterOutlineEnabled] = useState(() => readFeatureFlag('editor.chapterOutline'));
  const [pasteSanitizeEnabled] = useState(() => readFeatureFlag('editor.pasteSanitize'));
  const [pastePrompt, setPastePrompt] = useState<PastePayload | null>(null);
  // W3 6c：悬停角色卡（名称索引按作品缓存；开关关闭不发请求）
  const [characterHoverEnabled] = useState(() => readFeatureFlag('editor.characterHover'));
  const [workReplaceEnabled] = useState(() => readFeatureFlag('editor.workReplace'));
  const hoverCharacters = useCharacterDirectory(menu?.workId ?? '', characterHoverEnabled && Boolean(menu?.workId));
  const hoverIndex = useMemo(() => buildCharacterTermIndex(hoverCharacters), [hoverCharacters]);
  const [hoverHit, setHoverHit] = useState<(CharacterHoverHit & { rect: { left: number; top: number; bottom: number } }) | null>(null);
  const [hoverPinned, setHoverPinned] = useState(false);
  const hoverHoldRef = useRef(false);
  const hoverPinnedRef = useRef(false);
  hoverPinnedRef.current = hoverPinned;
  const [findOpen, setFindOpen] = useState(false);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const [findSnapshot, setFindSnapshot] = useState<FindBarSnapshot>({
    matches: [], activeIndex: 0, total: 0, truncated: false, error: ''
  });
  const [findDocVersion, setFindDocVersion] = useState(0);
  const findMemoryRef = useRef(chapterId ? findMemory.get(chapterId) ?? { query: '', replacement: '' } : { query: '', replacement: '' });
  const [findInit, setFindInit] = useState(() => findMemoryRef.current);
  const sectionRef = useRef<HTMLElement>(null);

  // ───────────────────────── 联动广播（T04，editor.linkage） ─────────────────────────
  // 编辑器选区变化 → 总线发布 selection:context / selection:clear（150ms 防抖在总线侧）。
  // 只广播类型不广播全文；不改变焦点（D10）。关闭开关时不发布，行为与当前一致（D12）。
  const linkageBusRef = useRef(getLinkageBus());
  const onLinkageContext = useCallback((context: SelectionContext | null): void => {
    const bus = linkageBusRef.current;
    if (context) bus.emitSelectionContext(context);
    else bus.emitSelectionClear();
  }, []);

  // T08：装饰降级档位。由 ProseMirrorEditor 的 FSM 驱动（onDecorationsTierChange），
  // 状态栏展示 + 手动控制（性能模式/恢复装饰）经 editorRef 转发回编辑器。
  const [decorationTier, setDecorationTier] = useState<DecorationTier>('L0');
  const editorRef = useRef<ProseMirrorEditorHandle>(null);
  // W25b §2.12：当前光标所在段落 pid（开关 plot.draftTrace 打开时用于显示来源小标）
  const [draftTraceEnabled] = useState(() => readFeatureFlag('plot.draftTrace'));
  const [activePid, setActivePid] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!draftTraceEnabled) return;
    const handleSelection = (): void => {
      const view = editorRef.current?.getView();
      if (!view) {
        setActivePid(undefined);
        return;
      }
      setActivePid(paragraphPidAt(view.state.doc, view.state.selection.from));
    };
    window.document.addEventListener('selectionchange', handleSelection);
    return () => window.document.removeEventListener('selectionchange', handleSelection);
  }, [draftTraceEnabled]);
  useEffect(() => {
    setActivePid(undefined);
  }, [chapterId]);
  // M-Ed-5 T03：把内部编辑器句柄同步给外层（多页签切换前读 selection/scrollTop）。
  // editorRef.current 在 ProseMirrorEditor 挂载后才被赋值，这里用 effect 在每次渲染后同步；
  // 卸载时置 null，避免外层持用已销毁的视图。
  useEffect(() => {
    if (editorHandleRef) editorHandleRef.current = editorRef.current;
    return () => { if (editorHandleRef) editorHandleRef.current = null; };
  }, [editorHandleRef]);
  // M3c-12 T03：命令面板桥接。子组件先于本组件完成挂载，effect 执行时 view 已就绪；
  // 切到 Markdown 时置空，面板随即整组隐藏编辑器命令（02-技术方案 §六.3）。
  useEffect(() => {
    if (!commandBridgeRef) return;
    syncEditorBridge(commandBridgeRef, mode, editorRef.current?.getView() ?? null, menu ?? null);
  }, [commandBridgeRef, mode, menu]);
  const toolbar = useToolbarCollapse({ isFocus });
  // W1·5b：打开查找条（Ctrl/Cmd+F / Ctrl/Cmd+H 或工具栏「查找」）
  const openFind = useCallback((expandReplace: boolean): void => {
    if (!findEnabled) return;
    if (mode !== 'rich') {
      menu?.showToast('切回富文本可使用查找替换', { durationMs: 3000 });
      return;
    }
    if (!findOpen) setFindInit(findMemoryRef.current);
    setFindReplaceOpen(expandReplace);
    setFindOpen(true);
    setFindFocusNonce((nonce) => nonce + 1);
  }, [findEnabled, mode, findOpen, menu]);

  const closeFind = useCallback((): void => {
    setFindOpen(false);
    setFindReplaceOpen(false);
    setFindSnapshot({ matches: [], activeIndex: 0, total: 0, truncated: false, error: '' });
  }, []);

  // W3·6c：悬停卡移入时保留，移出后关闭；固定后不再受鼠标位置影响。
  const handleCharacterHover = useCallback((hit: (CharacterHoverHit & { rect: { left: number; top: number; bottom: number } }) | null): void => {
    if (!hit) {
      if (hoverHoldRef.current || hoverPinnedRef.current) return;
      setHoverHit(null);
      return;
    }
    if (hoverPinnedRef.current) return;
    setHoverHit(hit);
  }, []);

  // W1·5c：外部（一致性面板「统一为规范名」）请求打开查找条并预填
  useEffect(() => {
    if (!findRequest || !findEnabled) return;
    setFindInit({ query: findRequest.query, replacement: findRequest.replacement });
    setFindReplaceOpen(findRequest.expand);
    setFindOpen(true);
    setFindFocusNonce((nonce) => nonce + 1);
  }, [findRequest?.nonce, findEnabled]);

  // W1·5b：快捷键只在编辑区内生效；关闭开关时不拦截，浏览器查找照常（§9.2）
  useEffect(() => {
    if (!findEnabled || readingMode) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'f' && key !== 'h') return;
      const target = event.target;
      if (!(target instanceof Node) || !sectionRef.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      openFind(key === 'h');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [findEnabled, openFind, readingMode]);
  // 三入口共用注册表（D12）：工具栏只暴露编辑组的格式动作
  const toolbarRegistry = useMemo(() => createCommandRegistry(createEditCommands()), []);
  const docNode = useMemo(() => parseDocument(document), [document]);
  const count = useCharacterCount(docNode, chapterId ?? '');
  // W3 6b：挂载时通知宿主「该章重新开始累计」，随后上报本章净增与当前字数。
  useEffect(() => {
    onSessionCount?.({ chapterId: chapterId ?? '', chapterNet: 0, chars: count.chars, reset: true });
    // 仅在章节/组件挂载时重置一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);
  useEffect(() => {
    onSessionCount?.({ chapterId: chapterId ?? '', chapterNet: count.todayChars, chars: count.chars });
  }, [chapterId, count.todayChars, count.chars, onSessionCount]);
  useEffect(() => {
    setDocument(initialDocument);
    // W1·5b：外部正文变化（接受 AI / 冲突恢复）后自动重查
    setFindDocVersion((version) => version + 1);
  }, [initialDocument]);

  // ───────────────────────── AI 选区任务与内联预览（T25 接线） ─────────────────────────
  // useSelectionTask 负责发起/SSE/候选；预览只走 Decoration，不改 doc（D13/D22）。
  // documentVersion 每次渲染刷新（保存推进后版本 +1），供 gateConflict 判定 409
  const aiTask = useSelectionTask({}, { readonly: readOnly, documentVersion: documentVersion ?? null });
  const [aiAnchor, setAiAnchor] = useState<{ from: number; to: number } | null>(null);

  // 命令层快照 → 契约请求；成功后记录装饰定位坐标（失败由下方 effect 统一提示并清理）
  const startAiTask = useCallback(async (input: AiSelectionTaskInput): Promise<boolean> => {
    if (!menu) return false;
    // P3-4：agent.taskWindow 开启时打开浮窗并预填选区指令/上下文，不调用旧 selection-tasks 接口
    const launch = await launchAgentTaskEntry({
      scope: 'editor',
      entry: 'editor',
      title: '选区改写 · 编辑器',
      workId: menu.workId,
      chapterId: menu.chapterId,
      context: {
        work_id: menu.workId,
        chapter_id: menu.chapterId,
        selection_text: input.selectionText,
        selection: {
          from: input.from,
          to: input.to,
          mode: input.mode,
          base_version: input.baseVersion
        },
        ...(input.tone !== undefined ? { tone: input.tone } : {}),
        ...(input.ratio !== undefined ? { ratio: input.ratio } : {}),
        ...(input.windowBefore !== undefined ? { window_before: input.windowBefore } : {}),
        ...(input.windowAfter !== undefined ? { window_after: input.windowAfter } : {})
      },
      prefillMessage: `请对当前选区执行「${input.mode}」处理：\n${input.selectionText}`
    });
    if (launch.opened) return true;
    if (launch.reason !== 'disabled') {
      const message = describeEntryLaunchFailure(launch);
      if (message) menu.showToast(message, { durationMs: 3000 });
      return false;
    }
    const request: StartSelectionTaskInput = {
      work_id: menu.workId,
      chapter_id: menu.chapterId,
      mode: input.mode,
      from: input.from,
      to: input.to,
      selection_text: input.selectionText,
      base_version: input.baseVersion,
      ...(input.windowBefore !== undefined && { window_before: input.windowBefore }),
      ...(input.windowAfter !== undefined && { window_after: input.windowAfter }),
      ...(input.tone !== undefined && { tone: input.tone }),
      ...(input.ratio !== undefined && { ratio: input.ratio }),
      candidates: input.candidates,
      client_request_id: input.clientRequestId
    };
    setAiAnchor({ from: input.from, to: input.to });
    return (await aiTask.start(request)) !== null;
  }, [menu, aiTask.start]);

  // 菜单宿主使用包装后的 startAiTask，并把生成中状态回灌给禁用矩阵（TC-ED-AI-04）
  const editorMenu = useMemo(
    () => (menu ? { ...menu, startAiTask, aiTaskRunning: aiTask.phase === 'loading' } : undefined),
    [menu, startAiTask, aiTask.phase]
  );

  const acceptAi = useCallback(async (candidateId: string) => {
    // T26：本地还有未落盘修改时先不接受（服务端接受会以权威正文为准，刷新后本地改动会丢）
    if (hasPendingWrites) {
      menu?.showToast('有未保存修改，请等待同步后再接受', { durationMs: 0 });
      return;
    }
    const outcome = await aiTask.actions.accept(candidateId);
    if (!outcome.ok) {
      menu?.showToast(outcome.message, { durationMs: 0 });
      return;
    }
    aiTask.reset();
    setAiAnchor(null);
    // 本期只提示，撤回走版本回滚（T26 决策 4）
    menu?.showToast('已接受 AI 修改，可在版本历史回滚');
    try {
      await onAiAccepted?.(outcome.chapterVersion ?? 0);
    } catch {
      menu?.showToast('正文刷新失败，请手动刷新', { durationMs: 0 });
    }
  }, [aiTask.actions, aiTask.reset, menu, onAiAccepted, hasPendingWrites]);

  const rejectAi = useCallback(async (candidateId: string) => {
    const outcome = await aiTask.actions.reject(candidateId);
    if (!outcome.ok) {
      menu?.showToast(outcome.message, { durationMs: 0 });
      return;
    }
    // 拒绝零写入：预览销毁即可（D15）
    aiTask.reset();
    setAiAnchor(null);
  }, [aiTask.actions, aiTask.reset, menu]);

  const aiPreview = useMemo<AiPreviewView | undefined>(() => {
    if (!menu || !aiAnchor) return undefined;
    const loading = aiTask.phase === 'loading';
    if (aiTask.candidates.length === 0 && !loading) return undefined;
    return {
      anchor: aiAnchor,
      candidates: aiTask.candidates,
      activeIndex: aiTask.activeIndex,
      onAccept: (candidateId) => { void acceptAi(candidateId); },
      onReject: (candidateId) => { void rejectAi(candidateId); },
      onRegenerate: () => {
        // T26：走 actions 门禁（生成中不允许换批），再生成换新幂等键
        void aiTask.actions.regenerate().then((outcome) => {
          if (!outcome.ok) menu?.showToast(outcome.message, { durationMs: 0 });
        });
      },
      onNext: () => {
        // D16：只向前推进；最后一条不再循环（操作条同时置灰）
        if (aiTask.activeIndex < aiTask.candidates.length - 1) {
          aiTask.setActiveCandidate(aiTask.activeIndex + 1);
        }
      }
    };
  }, [
    menu, aiAnchor, aiTask.phase, aiTask.candidates, aiTask.activeIndex,
    aiTask.setActiveCandidate, aiTask.actions, acceptAi, rejectAi
  ]);

  // 任务失败：提示并清理预览（不把错误留在装饰层）
  useEffect(() => {
    if (!aiAnchor || aiTask.phase !== 'failed') return;
    if (aiTask.error) menu?.showToast(aiTask.error.message, { durationMs: 0 });
    aiTask.reset();
    setAiAnchor(null);
  }, [aiAnchor, aiTask.error, aiTask.phase, aiTask.reset, menu]);

  // §3.6 Esc 链：预览打开时 Esc 优先取消预览，不得连带退出焦点模式
  const previewActive = aiPreview !== undefined;
  // W1·5b：查找条打开时 Esc 关闭（输入框内由 FindBar 自行处理；此处覆盖焦点在正文的情况）
  useEffect(() => {
    if (!findOpen || previewActive) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      if (window.document.querySelector('[role="menu"], [role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeFind();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [findOpen, previewActive, closeFind]);
  useEffect(() => {
    if (!previewActive) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // §3.6 Esc 链：菜单/浮层在上层时先交给它们，预览不抢
      // 注意：组件内的 document 是正文状态变量，这里必须取全局 window.document
      if (window.document.querySelector('[role="menu"], [role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      void aiTask.cancel();
      aiTask.reset();
      setAiAnchor(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewActive, aiTask.cancel, aiTask.reset]);

  const commit = useCallback((next: ProseMirrorNode) => {
    // Markdown 往返会重建 pid，内容比较忽略 pid，避免无文字变化也产生替换操作
    if (canonicalizeContent(next) === canonicalizeContent(document)) { setError(''); return; }
    const operations = replaceDocumentOperations(document, next);
    setDocument(next); setError(''); onDocument(operations, next);
  }, [document, onDocument]);

  useEffect(() => {
    if (mode !== 'markdown' || readOnly) return;
    const timer = setTimeout(() => {
      try { commit(markdownToDocument(source)); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Markdown 解析失败'); }
    }, 500);
    return () => clearTimeout(timer);
  }, [commit, mode, readOnly, source]);

  function showMarkdown() {
    setSource(documentToMarkdown(document)); setError(''); setMode('markdown');
    // T08：切到 Markdown 会卸载 ProseMirrorEditor（view 销毁、装饰源重置）。切回富文本时
    // 新挂载的编辑器 FSM 从 L0 起算，这里同步重置状态栏档位，避免跨模式残留旧档位。
    setDecorationTier('L0');
  }
  function showRich() {
    if (mode === 'rich') return;
    try { commit(markdownToDocument(source)); setMode('rich'); setDecorationTier('L0'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Markdown 解析失败'); }
  }

  // T08：状态栏手动控制 → 编辑器句柄（经 editorRef 转发；编辑器未挂载时为空操作）。
  const restoreDecorations = useCallback((): void => { editorRef.current?.restoreTier(); }, []);
  const togglePerformanceMode = useCallback((): void => {
    editorRef.current?.setTier(decorationTier === 'L3' ? 'L0' : 'L3');
  }, [decorationTier]);
  function changeSource(next: string) {
    setSource(next);
    void onMarkdownDraft(next).catch((cause) => setError(cause instanceof Error ? cause.message : 'Markdown 草稿保存失败'));
  }

  // 工具栏执行格式命令：以当前选区构造快照，复用右键菜单同一套命令与宿主（D12 三入口一致）
  const runToolbarCommand = useCallback((id: CommandId) => {
    const view = editorRef.current?.getView();
    if (!view || !menu) return;
    const { from, to } = view.state.selection;
    const context = buildCommandContext(
      {
        snapshot: { from, to, text: view.state.doc.textBetween(from, to, '\n', '\n'), baseVersion: menu.getBaseVersion() },
        readonly: menu.readonly,
        saveState: menu.saveState,
        aiTaskRunning: false,
        capabilities: menu.capabilities ?? DEFAULT_CAPABILITIES,
        host: createEditorCommandHost(menu, view)
      },
      typeof localStorage !== 'undefined' ? localStorage : undefined
    );
    const command = toolbarRegistry.get(id);
    if (command) void command.run(context);
  }, [menu, toolbarRegistry]);

  const toolbarDisabled = !menu || menu.readonly || menu.saveState === 'conflict' || menu.saveState === 'recovering';

  // M-Ed-4 T05：快捷键挂 window keydown，复用右键菜单同一命令注册表与上下文（D12 三入口一致）
  // M-Ed-4 T06：改键需 setter 触发重绑（useShortcuts 的 overrides 变化 → resolveKeys 立即生效 D11）
  const [shortcutOverrides, setShortcutOverrides] = useState((): Record<string, readonly string[]> =>
    typeof localStorage !== 'undefined' ? createShortcutPersistence(localStorage).load() : {}
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // M3c-12 T04：命令面板「键盘快捷键帮助」经事件打开键位弹窗（不注册全局键位、不改 M-Ed-4 键位表）
  useEffect(() => {
    const handler = (): void => setShortcutsOpen(true);
    window.addEventListener('storyforge:open-shortcuts', handler);
    return () => window.removeEventListener('storyforge:open-shortcuts', handler);
  }, []);
  const shortcutPersistence = useMemo(
    () => (typeof localStorage !== 'undefined' ? createShortcutPersistence(localStorage) : null),
    []
  );
  const handleSaveShortcut = useCallback((commandId: string, keys: readonly string[]) => {
    setShortcutOverrides((prev) => {
      const next = { ...prev, [commandId]: keys };
      shortcutPersistence?.save(commandId, keys);
      return next;
    });
  }, [shortcutPersistence]);
  const handleResetOneShortcut = useCallback((commandId: string) => {
    setShortcutOverrides((prev) => {
      const next = { ...prev };
      delete next[commandId];
      shortcutPersistence?.reset(commandId);
      return next;
    });
  }, [shortcutPersistence]);
  const handleResetAllShortcuts = useCallback(() => {
    setShortcutOverrides({});
    shortcutPersistence?.resetAll();
  }, [shortcutPersistence]);
  useShortcuts({ getView: () => editorRef.current?.getView(), deps: menu, overrides: shortcutOverrides });
  // W1·5b：替换禁用原因（只读 / 冲突 / 恢复中 / AI 预览或任务中，D6）
  const findReplaceBlocked = replaceDisabledReason({
    readOnly,
    saveState: menu?.saveState ?? 'saved',
    aiPreviewOpen: previewActive,
    aiTaskRunning: aiTask.phase === 'loading'
  });
  const toolbarCommands: readonly ToolbarAction[] = [
    { key: 'edit.bold', label: 'B', title: '加粗', onClick: () => runToolbarCommand('edit.bold'), disabled: toolbarDisabled },
    { key: 'edit.italic', label: 'I', title: '斜体', onClick: () => runToolbarCommand('edit.italic'), disabled: toolbarDisabled },
    { key: 'edit.clearFormat', label: '清除格式', title: '清除格式', onClick: () => runToolbarCommand('edit.clearFormat'), disabled: toolbarDisabled },
    ...(findEnabled
      ? [{
          key: 'find.open',
          label: '查找',
          title: '查找替换（Ctrl/Cmd+F，Ctrl/Cmd+H）',
          onClick: () => openFind(false),
          disabled: false
        } satisfies ToolbarAction]
      : []),
    ...(chapterOutlineEnabled && onOpenChapterOutline
      ? [{
          key: 'outline.chapter',
          label: '本章大纲',
          title: '打开本章大纲（Ctrl+Alt+O）',
          onClick: onOpenChapterOutline,
          disabled: false
        } satisfies ToolbarAction]
      : [])
  ];

  const modeControl = <div role="group" aria-label="编辑模式" className="editor-mode-controls">
    {/* 需求3：选中/未选中视觉互换 —— 基础态统一 ghost（透明底灰字），选中态用翡翠绿 btn-mode-active 覆盖，
        所有 hover/active/选中/默认状态由 CSS 提供清晰反馈，切换流畅 */}
    <Button variant="ghost" size="sm" className={mode === 'rich' ? 'btn-mode-active' : undefined}
      aria-pressed={mode === 'rich'} onClick={showRich}>富文本</Button>
    <Button variant="ghost" size="sm" className={mode === 'markdown' ? 'btn-mode-active' : undefined}
      aria-pressed={mode === 'markdown'} onClick={showMarkdown}>Markdown</Button>
  </div>;

  return <section ref={sectionRef} aria-label="正文编辑器" className={`editor-pane${readingMode ? ' is-reading' : ''}`}>
    {!readingMode ? (modeSlot ? createPortal(modeControl, modeSlot) : modeControl) : null}
    {/* W1·5b：查找条位于正文上方、章信息条之下，占位不覆盖正文 */}
    {!readingMode && findEnabled && mode === 'rich' && findOpen ? (
      <FindBar
        open={findOpen}
        replaceOpen={findReplaceOpen}
        view={editorRef.current?.getView()}
        docVersion={findDocVersion}
        initialQuery={findInit.query}
        initialReplacement={findInit.replacement}
        focusNonce={findFocusNonce}
        replaceDisabledReason={findReplaceBlocked}
        onClose={closeFind}
        onReplaceOpenChange={setFindReplaceOpen}
        onSnapshot={setFindSnapshot}
        onQueryChange={(query, replacement) => {
          findMemoryRef.current = { query, replacement };
          if (chapterId) findMemory.set(chapterId, { query, replacement });
        }}
        onNotify={(message) => { showToast(message, { durationMs: 3000 }); }}
        {...(workReplaceEnabled && onOpenWorkReplace ? { onOpenWorkReplace } : {})}
      />
    ) : null}
    {mode === 'rich' && !readingMode && (
      <EditorToolbar
        collapsed={toolbar.effectiveCollapsed}
        onToggleCollapse={toolbar.toggleCollapse}
        commands={toolbarCommands}
        isFocus={isFocus}
      />
    )}
    {mode === 'rich'
      ? <ProseMirrorEditor ref={editorRef} initialDocument={document} readOnly={readOnly || readingMode}
          roleMarks={readingMode ? [] : roleMarks}
          chapterMarks={readingMode ? [] : chapterMarks} onDismissMark={onDismissMark} menu={editorMenu}
          contextMenuEnabled={contextMenuEnabled && !readingMode} typewriter={readingMode ? false : typewriter} aiPreview={aiPreview}
          selectionBar={selectionBar && !readingMode}
          perfDecorationsEnabled={perfDecorationsEnabled && !readingMode}
          linkageEnabled={linkageEnabled}
          linkageChapterId={chapterId}
          onLinkageContext={onLinkageContext}
          highlightPid={readingMode ? undefined : highlightPid}
          findMatches={readingMode ? [] : findSnapshot.matches}
          findActiveIndex={findSnapshot.activeIndex}
          pasteSanitizeEnabled={pasteSanitizeEnabled}
          onPastePrompt={setPastePrompt}
          characterHoverIndex={characterHoverEnabled ? hoverIndex : undefined}
          onCharacterHover={handleCharacterHover}
          commentAnchors={readingMode ? [] : commentAnchors}
          onOpenComment={onOpenComment}
          annotationLayerEnabled={annotationLayerEnabled && !readingMode}
          annotations={readingMode ? [] : annotations}
          onOpenAnnotation={onOpenAnnotation}
          paragraphHandleEnabled={paragraphHandleEnabled && !readingMode}
          onDecorationsTierChange={setDecorationTier}
          onDocument={(operations, next) => {
          setDocument(next); setFindDocVersion((version) => version + 1); onDocument(operations, next);
        }} />
      : <MarkdownEditor source={source} readOnly={readOnly} error={error} onChange={changeSource}
          roleMarks={roleMarks} chapterMarks={chapterMarks} onDismissMark={onDismissMark} />}
    {/* M3c-6 T03：本章钩子折叠面板（§6.2）。菜单提供 workId/chapterId；开关关闭时组件返回 null。
        保存只写 chapter_hooks，绝不触发 writer/saveChange（完成标准：保存不触发章节版本）。 */}
    {!readingMode && menu ? <PlotChapterHooks workId={menu.workId} chapterId={menu.chapterId}
      chapterOptions={hookChapterOptions ?? []} onNotify={(message, kind) => menu.showToast(message, { durationMs: kind === 'error' ? 0 : 3000 })} /> : null}
    {/* M3c-6 T08：本章信息差折叠区（设计 §7.3）。默认收起；开关关闭时组件返回 null。
        只写 plot_fact_events，绝不触发 writer/saveChange（完成标准：不触发章节版本）。 */}
    {!readingMode && menu ? <PlotChapterFacts workId={menu.workId} chapterId={menu.chapterId}
      onNotify={(message, kind) => menu.showToast(message, { durationMs: kind === 'error' ? 0 : 3000 })} /> : null}
    {/* M3c-6 T23：本章反馈折叠区（设计 §7.3）。默认收起；开关关闭时组件返回 null。
        只写 reader_feedback_links，不触发章节版本，不改正文。 */}
    {!readingMode && menu ? <PlotChapterFeedback workId={menu.workId} chapterId={menu.chapterId}
      onNotify={(message, kind) => menu.showToast(message, { durationMs: kind === 'error' ? 0 : 3000 })} /> : null}
    {/* W25b §2.12：段落来源小标（开关 plot.draftTrace，只读；无记录显示未知） */}
    {!readingMode && draftTraceEnabled && menu && chapterId && activePid ? (
      <DraftOriginBadge workId={menu.workId} chapterId={chapterId} pid={activePid} />
    ) : null}
    {/* 底栏（T13）：本章字数 / 今日新增 / 目标进度（§3.11 + D10）；T08：装饰档位与手动控制 */}
    {!readingMode ? (
      <EditorStatusBar chars={count.chars} todayChars={count.todayChars} isFocus={isFocus}
        sessionStats={sessionStats}
        decorationTier={decorationTier}
        onRestoreDecorations={restoreDecorations}
        onTogglePerformanceMode={togglePerformanceMode}
        onOpenShortcuts={() => setShortcutsOpen(true)} />
    ) : null}
    {/* M-Ed-4 T06：键位设置弹窗（改键 / 恢复默认，D11 改键立即生效） */}
    <ShortcutsSettingsModal
      open={shortcutsOpen}
      onClose={() => setShortcutsOpen(false)}
      overrides={shortcutOverrides}
      onSave={handleSaveShortcut}
      onResetOne={handleResetOneShortcut}
      onResetAll={handleResetAllShortcuts}
    />
    {/* W3·6c：悬停角色卡（只读；点击打开档案） */}
    {characterHoverEnabled && hoverHit && menu ? (
      <CharacterHoverCard
        workId={menu.workId}
        character={hoverHit.character}
        rect={hoverHit.rect}
        pinned={hoverPinned}
        onPin={() => setHoverPinned((pinned) => !pinned)}
        onClose={() => { setHoverHit(null); setHoverPinned(false); }}
        onOpen={() => {
          onOpenCharacter?.(hoverHit.character.id);
          setHoverHit(null);
          setHoverPinned(false);
        }}
        onHoverEnter={() => { hoverHoldRef.current = true; }}
        onHoverLeave={() => { hoverHoldRef.current = false; }}
      />
    ) : null}
    {/* W1·E1：首次粘贴富文本的格式选择（仅本次会话记忆） */}
    {pasteSanitizeEnabled && pastePrompt ? (
      <PasteSanitizeDialog
        onCancel={() => {
          editorRef.current?.cancelPendingPaste();
          setPastePrompt(null);
        }}
        onChoose={(mode, remember) => {
          if (pastePrompt.html.length > 100_000) {
            showToast('正在粘贴大段内容…', { durationMs: 4000 });
          }
          editorRef.current?.applyPendingPaste(mode, remember);
          setPastePrompt(null);
        }}
      />
    ) : null}
  </section>;
}