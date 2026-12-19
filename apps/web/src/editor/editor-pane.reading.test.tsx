import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import { EditorPane } from './editor-pane';

const document = parseDocument({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: '阅读模式正文' }] }]
}).toJSON();

describe('EditorPane · W3 6d 阅读模式', () => {
  it('hides toolbar/status bar and renders a read-only editor body', () => {
    const { container } = render(
      <EditorPane
        chapterId="chapter-1"
        initialDocument={document}
        readOnly={false}
        readingMode
        onDocument={vi.fn()}
        onMarkdownDraft={vi.fn()}
      />
    );
    expect(container.querySelector('.editor-pane.is-reading')).not.toBeNull();
    expect(container.querySelector('.editor-toolbar')).toBeNull();
    expect(container.querySelector('.editor-status-bar')).toBeNull();
    expect(container.querySelector('.ProseMirror')).not.toBeNull();
    expect(container.querySelector('.ProseMirror')?.getAttribute('contenteditable')).toBe('false');
  });

  it('keeps the editing toolbar and status bar outside reading mode', () => {
    const { container } = render(
      <EditorPane chapterId="chapter-1" initialDocument={document} readOnly={false} onDocument={vi.fn()} onMarkdownDraft={vi.fn()} />
    );
    expect(container.querySelector('.editor-pane.is-reading')).toBeNull();
    expect(container.querySelector('.editor-toolbar')).not.toBeNull();
    expect(container.querySelector('.editor-status-bar')).not.toBeNull();
  });
});
