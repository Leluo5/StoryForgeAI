import { createPortal } from 'react-dom';
import type { ProseMirrorNode } from '@storyforge/contracts';
import {
  canonicalizeContent,
  documentToMarkdown,
  markdownToDocument,
  parseDocument,
  replaceDocumentOperations
} from '@storyforge/editor-schema';
import { Button } from '@storyforge/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildCommandContext } from './commands/context';
import { createEditCommands } from './commands/edit';
import { createCommandRegistry } from './commands/registry';
import type { CommandId } from './types';
import {
  createEditorCommandHost,
  DEFAULT_CAPABILITIES,
  type EditorMenuHostDeps
} from './context-menu/context-menu-host';
import { useEditorModeSlot } from './editor-mode-slot';
import { MarkdownEditor } from './markdown-editor';
import { ProseMirrorEditor, type ProseMirrorEditorHandle } from './prosemirror-editor';
import type { ChapterRoleMarkNotice, RoleMark } from './role-marks';
import { EditorStatusBar } from './status-bar/editor-status-bar';
import { useCharacterCount } from './status-bar/use-character-count';
import { EditorToolbar, type ToolbarAction } from './toolbar/editor-toolbar';
import { useToolbarCollapse } from './toolbar/use-toolbar-collapse';
import './toolbar/editor-toolbar.css';
import './status-bar/editor-status-bar.css';

export interface EditorPaneProps {
  initialDocument: ProseMirrorNode;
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
  /** 当前章节 id（底栏字数的会话基线按章节重置） */
  chapterId?: string | undefined;
  /** 焦点模式（工具栏默认折叠；底栏精简） */
  isFocus?: boolean | undefined;
  /** 打字机模式（当前行行位跟随） */
  typewriter?: boolean | undefined;
}

export function EditorPane({
  initialDocument, readOnly, onDocument, onMarkdownDraft, roleMarks, chapterMarks, onDismissMark,
  menu, contextMenuEnabled = true, chapterId, isFocus = false, typewriter = false
}: EditorPaneProps) {
  const modeSlot = useEditorModeSlot();
  const [document, setDocument] = useState(initialDocument);
  const [mode, setMode] = useState<'rich' | 'markdown'>('rich');
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const editorRef = useRef<ProseMirrorEditorHandle>(null);
  const toolbar = useToolbarCollapse({ isFocus });
  // 三入口共用注册表（D12）：工具栏只暴露编辑组的格式动作
  const toolbarRegistry = useMemo(() => createCommandRegistry(createEditCommands()), []);
  const docNode = useMemo(() => parseDocument(document), [document]);
  const count = useCharacterCount(docNode, chapterId ?? '');
  useEffect(() => setDocument(initialDocument), [initialDocument]);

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
  }
  function showRich() {
    if (mode === 'rich') return;
    try { commit(markdownToDocument(source)); setMode('rich'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Markdown 解析失败'); }
  }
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
  const toolbarCommands: readonly ToolbarAction[] = [
    { key: 'edit.bold', label: 'B', title: '加粗', onClick: () => runToolbarCommand('edit.bold'), disabled: toolbarDisabled },
    { key: 'edit.italic', label: 'I', title: '斜体', onClick: () => runToolbarCommand('edit.italic'), disabled: toolbarDisabled },
    { key: 'edit.clearFormat', label: '清除格式', title: '清除格式', onClick: () => runToolbarCommand('edit.clearFormat'), disabled: toolbarDisabled }
  ];

  const modeControl = <div role="group" aria-label="编辑模式" className="editor-mode-controls">
    {/* 需求3：选中/未选中视觉互换 —— 基础态统一 ghost（透明底灰字），选中态用翡翠绿 btn-mode-active 覆盖，
        所有 hover/active/选中/默认状态由 CSS 提供清晰反馈，切换流畅 */}
    <Button variant="ghost" size="sm" className={mode === 'rich' ? 'btn-mode-active' : undefined}
      aria-pressed={mode === 'rich'} onClick={showRich}>富文本</Button>
    <Button variant="ghost" size="sm" className={mode === 'markdown' ? 'btn-mode-active' : undefined}
      aria-pressed={mode === 'markdown'} onClick={showMarkdown}>Markdown</Button>
  </div>;

  return <section aria-label="正文编辑器">
    {modeSlot ? createPortal(modeControl, modeSlot) : modeControl}
    {mode === 'rich' && (
      <EditorToolbar
        collapsed={toolbar.effectiveCollapsed}
        onToggleCollapse={toolbar.toggleCollapse}
        commands={toolbarCommands}
        isFocus={isFocus}
      />
    )}
    {mode === 'rich'
      ? <ProseMirrorEditor ref={editorRef} initialDocument={document} readOnly={readOnly} roleMarks={roleMarks}
          chapterMarks={chapterMarks} onDismissMark={onDismissMark} menu={menu}
          contextMenuEnabled={contextMenuEnabled} typewriter={typewriter}
          onDocument={(operations, next) => {
          setDocument(next); onDocument(operations, next);
        }} />
      : <MarkdownEditor source={source} readOnly={readOnly} error={error} onChange={changeSource}
          roleMarks={roleMarks} chapterMarks={chapterMarks} onDismissMark={onDismissMark} />}
    {/* 底栏（T13）：本章字数 / 今日新增 / 目标进度（§3.11 + D10） */}
    <EditorStatusBar chars={count.chars} todayChars={count.todayChars} isFocus={isFocus} />
  </section>;
}