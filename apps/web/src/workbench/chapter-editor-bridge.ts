import type { ProseMirrorNode } from '@storyforge/contracts';

// ───────────────────────────── 章内编辑器桥（W1 5a / W1 5c / W3 6a） ─────────────────────────────
// 左栏大纲、一致性面板等外层组件需要读取「当前活动章」的正文与光标位置，
// 但正文状态在 WorkbenchChapterView 内层（useChapterWriter）。这里用模块级订阅式桥接，
// 与 linkage-bus / generation-selection-store 同风格：只传快照与动作，不复制正文数据源。

export interface ChapterEditorSnapshot {
  chapterId: string;
  document: ProseMirrorNode;
  /** 光标起点（文档位置），用于当前大纲项高亮 */
  cursorPos: number;
  readOnly: boolean;
}

export interface ChapterEditorActions {
  /** 跳转到段落位置：滚动到中部并把光标落到块首（不产生 doc 变更） */
  jumpToBlock(pos: number): void;
  /** 跳转到「段落 pid + 段内偏移」并选中命中词（5c 精确跳转；不改正文） */
  jumpToParagraphOffset(pid: string | null, offset: number, length: number): void;
  /** 聚焦正文（Esc 归还焦点） */
  focus(): void;
  /** 打开本章查找条（5c「统一为规范名」预填） */
  openFind(query: string, replacement: string): void;
}

let snapshot: ChapterEditorSnapshot | null = null;
let actions: ChapterEditorActions | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeChapterEditor(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getChapterEditorSnapshot(): ChapterEditorSnapshot | null {
  return snapshot;
}

export function publishChapterEditor(next: ChapterEditorSnapshot): void {
  if (
    snapshot
    && snapshot.chapterId === next.chapterId
    && snapshot.document === next.document
    && snapshot.cursorPos === next.cursorPos
    && snapshot.readOnly === next.readOnly
  ) return;
  snapshot = next;
  emit();
}

export function clearChapterEditor(chapterId: string): void {
  if (!snapshot || snapshot.chapterId !== chapterId) return;
  snapshot = null;
  emit();
}

export function registerChapterEditorActions(next: ChapterEditorActions): void {
  actions = next;
}

export function clearChapterEditorActions(): void {
  actions = null;
}

export function getChapterEditorActions(): ChapterEditorActions | null {
  return actions;
}

/** 仅供测试复位模块级单例 */
export function resetChapterEditorForTest(): void {
  snapshot = null;
  actions = null;
  listeners.clear();
}
