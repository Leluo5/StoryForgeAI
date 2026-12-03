import type { Candidate, ProseMirrorNode } from '@storyforge/contracts';
import { canonicalizeContent, parseDocument } from '@storyforge/editor-schema';
import { baseKeymap } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { EditorState, Selection, type Plugin } from 'prosemirror-state';
import { DecorationSet, EditorView } from 'prosemirror-view';
import { PreviewDecorationSource, type PreviewActions } from './ai/inline-preview';
import './ai/inline-preview.css';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef, type ForwardedRef } from 'react';
import 'prosemirror-view/style/prosemirror.css';
import { EditorContextMenuHost, type EditorMenuHostDeps } from './context-menu/context-menu-host';
import { createContextMenuPlugin, type ContextMenuRequest, type ContextMenuTrigger } from './plugins/context-menu';
import { createSelectionBarPlugin, type SelectionBarInfo } from './plugins/selection-bar';
import { createTypewriterPlugin } from './plugins/typewriter';
import { SelectionBar } from './selection-bar';
import { RoleDecorationSource, marksSignature, type ChapterRoleMarkNotice, type RoleDecorationContext, type RoleMark } from './role-marks';
import type { Comment } from '@storyforge/contracts';
import { COMMENT_ANCHOR_DATA_ATTR, CommentDecorationSource, type CommentDecorationContext } from './decorations/comment-anchors';
import './decorations/comment-anchors.css';
import { buildPidHighlight } from './lib/pid-highlight';
import {
  createViewportPlugin,
  getViewport,
  resolveScroller,
  resolveViewportRange,
  viewportPluginKey
} from './decorations/viewport';
import { DECORATION_CONFIG } from './decorations/config';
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
  /** 评论锚点内联装饰（T05）：与右侧评论面板共用同一份数据源 */
  commentAnchors?: Comment[] | undefined;
  /** 点击评论锚点标记（T05）：由工作台打开评论面板 */
  onOpenComment?: ((commentId: string) => void) | undefined;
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
}

export const ProseMirrorEditor = forwardRef<ProseMirrorEditorHandle, ProseMirrorEditorProps>(
  function ProseMirrorEditor(
    { initialDocument, readOnly, onDocument, roleMarks, chapterMarks, menu, contextMenuEnabled = true, typewriter, aiPreview, selectionBar = false, highlightPid, commentAnchors, onOpenComment },
    ref: ForwardedRef<ProseMirrorEditorHandle>
  ) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  // 插件在挂载时创建一次，通过 ref 读取最新依赖（保存状态/版本号），避免重建 EditorState
  const menuDeps = useRef(menu);
  menuDeps.current = menu;
  const menuEnabled = useRef(contextMenuEnabled);
  menuEnabled.current = contextMenuEnabled;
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
  // T31：view 就绪后触发重渲染，使 UndoBar 拿到最新 EditorView（ref 变化不触发 React 重渲染）
  const [viewReady, setViewReady] = useState<EditorView | undefined>(undefined);
  const callback = useRef(onDocument);
  callback.current = onDocument;
  // 评论锚点点击（T05）：经 ref 读取最新回调，避免重建 EditorView
  const openCommentRef = useRef(onOpenComment);
  openCommentRef.current = onOpenComment;
  // T07：combinedDecorations 在组件主体稍后才定义；focusDecoration 经 ref 读取最新值。
  const decorationsRef = useRef<((state: EditorState) => DecorationSet) | undefined>(undefined);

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
  // 锚点定位高亮（T15）：经 ref 读取最新 pid，重算装饰不重建 EditorState
  const highlightPidRef = useRef(highlightPid);
  highlightPidRef.current = highlightPid;
  // T07 跳转目标：forcedRef 命中后角色归档/评论锚点即使降级也强制渲染；下一帧清除。
  const forcedRef = useRef<{ pid: string | null; commentId: string | null }>({ pid: null, commentId: null });
  const forcedFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(forcedFrame.current), []);
  // 角色标记 / AI 预览 / 段落高亮共用同一 decorations 入口；均不触发 transaction
  const combinedDecorations = useMemo(
    () => (state: EditorState) => {
      const viewport = getViewport(state);
      const forced = forcedRef.current;
      const range = viewport.full ? undefined : { from: viewport.from, to: viewport.to };
      const roleContext: RoleDecorationContext = range ? { range, forcedPid: forced.pid } : { forcedPid: forced.pid };
      const role = decorationSource.current?.decorations(state, roleContext) ?? DecorationSet.empty;
      const preview = previewSource.current?.decorations(state) ?? DecorationSet.empty;
      // 评论锚点：默认按当前视口与档位渲染；跳转目标 commentId 不受视口/档位限制。
      const commentContext: CommentDecorationContext = forced.commentId
        ? { ...(range ? { range } : {}), tier: 'L0', forcedCommentId: forced.commentId }
        : range
          ? { range }
          : {};
      const comments = commentSource.current?.decorations(state, commentContext) ?? DecorationSet.empty;
      const highlight = buildPidHighlight(state.doc, highlightPidRef.current);
      // DecorationSet.add(doc, decorations[])：把预览、评论锚点与高亮装饰并入角色标记集合
      let merged = preview === DecorationSet.empty ? role : role.add(state.doc, preview.find());
      if (comments !== DecorationSet.empty) merged = merged.add(state.doc, comments.find());
      if (highlight !== DecorationSet.empty) merged = merged.add(state.doc, highlight.find());
      return merged;
    },
    []
  );
  // T07：focusDecoration 经 ref 读取最新装饰函数（useImperativeHandle 在其之前声明）。
  decorationsRef.current = combinedDecorations;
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
      plugins.push(createSelectionBarPlugin({ onSelectionChange: setSelectionBarInfo }));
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
    setViewReady(editor);
    return () => { editor.destroy(); view.current = undefined; setViewReady(undefined); };
  }, []);

  // roleMarks 变化时只刷新装饰（setProps），不触发 dispatch、不重建文档。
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
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const next = parseDocument(initialDocument);
    // 仅 pid 变化不重置 EditorState，避免丢光标；正文变化仍正常同步
    if (canonicalizeContent(editor.state.doc.toJSON()) === canonicalizeContent(next.toJSON())) return;
    editor.updateState(EditorState.create({ doc: next, plugins: editor.state.plugins }));
  }, [initialDocument]);

  return (
    <div className="role-mark-editor">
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

