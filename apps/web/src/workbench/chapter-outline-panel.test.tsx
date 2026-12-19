import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { parseDocument } from '@storyforge/editor-schema';
import { ChapterOutlinePanel } from './chapter-outline-panel';
import {
  publishChapterEditor,
  registerChapterEditorActions,
  resetChapterEditorForTest
} from './chapter-editor-bridge';

const WORK_ID = 'work-1';
const CHAPTER_ID = 'chapter-1';

function publishOutlineDoc(): void {
  publishChapterEditor({
    chapterId: CHAPTER_ID,
    document: parseDocument({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2, pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '雨夜' }] },
        { type: 'paragraph', attrs: { pid: '22222222-2222-4222-8222-222222222222' }, content: [{ type: 'text', text: '※' }] },
        { type: 'paragraph', attrs: { pid: '33333333-3333-4333-8333-333333333333' }, content: [{ type: 'text', text: '客栈里人声鼎沸。' }] }
      ]
    }).toJSON(),
    cursorPos: 1,
    readOnly: false
  });
}

beforeEach(() => {
  localStorage.setItem('editor.chapterOutline', 'true');
  localStorage.removeItem('editor.outline.scope');
  resetChapterEditorForTest();
  publishOutlineDoc();
});

afterEach(() => {
  localStorage.clear();
  resetChapterEditorForTest();
  vi.restoreAllMocks();
});

describe('ChapterOutlinePanel (W1 5a)', () => {
  it('defaults to the chapter outline and jumps through the editor bridge', () => {
    const jumpToBlock = vi.fn();
    const focus = vi.fn();
    registerChapterEditorActions({ jumpToBlock, jumpToParagraphOffset: vi.fn(), focus, openFind: vi.fn() });
    render(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} />);

    expect(screen.getByText('雨夜')).toBeInTheDocument();
    expect(screen.getByText('场景 1 · 客栈里人声鼎沸。')).toBeInTheDocument();
    expect(screen.getByText('共 1 个场景 · 2 项')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /场景 1/ }));
    expect(jumpToBlock).toHaveBeenCalledWith(expect.any(Number));
  });

  it('switches to the work outline on the 作品 tab and remembers the choice', () => {
    const client = {
      listEntries: vi.fn().mockResolvedValue({ items: [] }),
      fetchEntry: vi.fn()
    } as never;
    render(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} outlineClient={client} />);
    fireEvent.click(screen.getByRole('tab', { name: '作品' }));
    expect(localStorage.getItem('editor.outline.scope')).toBe('work');
  });

  it('keeps the legacy work-outline-only panel when the flag is off', () => {
    localStorage.setItem('editor.chapterOutline', 'false');
    render(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} />);
    expect(screen.queryByRole('tab', { name: '本章' })).toBeNull();
  });

  it('shows the empty-state rules when the chapter has no headings or separators', () => {
    publishChapterEditor({
      chapterId: CHAPTER_ID,
      document: parseDocument({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '只有正文' }] }]
      }).toJSON(),
      cursorPos: 1,
      readOnly: false
    });
    render(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} />);
    expect(screen.getByText('未识别到标题或场景分隔符')).toBeInTheDocument();
  });

  it('switches to chapter mode when the external nonce changes', () => {
    localStorage.setItem('editor.outline.scope', 'work');
    const { rerender } = render(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} chapterNonce={0} />);
    expect(screen.getByRole('tab', { name: '作品' })).toHaveAttribute('aria-selected', 'true');
    rerender(<ChapterOutlinePanel workId={WORK_ID} chapterId={CHAPTER_ID} chapterNonce={1} />);
    expect(screen.getByRole('tab', { name: '本章' })).toHaveAttribute('aria-selected', 'true');
  });
});
