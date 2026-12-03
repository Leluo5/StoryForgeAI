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
import { RoleDecorationSource, marksSignature, type ChapterRoleMarkNotice, type RoleMark } from './role-marks';
import type { Comment } from '@storyforge/contracts';
import { COMMENT_ANCHOR_DATA_ATTR, CommentDecorationSource } from './decorations/comment-anchors';
import './decorations/comment-anchors.css';
import { buildPidHighlight } from './lib/pid-highlight';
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

/** 编辑器句柄（T09）：暴露 EditorView 给命令层做锚点采集 / 坐标定位 / 选区恢复 */
export interface ProseMirrorEditorHandle {
  /** 当前 EditorView（挂载后可用；卸载后为 undefined） */
  getView(): EditorView | undefined;
  /** 聚焦并恢复到指定位置（§3.4 归还规则） */
  focusAt(pos: number): void;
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
  // 角色标记 / AI 预览 / 段落高亮共用同一 decorations 入口；均不触发 transaction
  const combinedDecorations = useMemo(
    () => (state: EditorState) => {
      const role = decorationSource.current?.decorations(state) ?? DecorationSet.empty;
      const preview = previewSource.current?.decorations(state) ?? DecorationSet.empty;
      const comments = commentSource.current?.decorations(state) ?? DecorationSet.empty;
      const highlight = buildPidHighlight(state.doc, highlightPidRef.current);
      // DecorationSet.add(doc, decorations[])：把预览、评论锚点与高亮装饰并入角色标记集合
      let merged = preview === DecorationSet.empty ? role : role.add(state.doc, preview.find());
      if (comments !== DecorationSet.empty) merged = merged.add(state.doc, comments.find());
      if (highlight !== DecorationSet.empty) merged = merged.add(state.doc, highlight.find());
      return merged;
    },
    []
  );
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
      createTypewriterPlugin({ getEnabled: () => typewriterEnabled.current, scrollerSelector: '.workbench-center' })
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

  // 锚点定位高亮变化：只刷新装饰，不修改文档
  useEffect(() => {
    view.current?.setProps({ decorations: combinedDecorations });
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

