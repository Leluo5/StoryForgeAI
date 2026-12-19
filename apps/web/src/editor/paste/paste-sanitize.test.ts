import { describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument } from '@storyforge/editor-schema';
import {
  insertSanitizedPaste,
  isRichHtml,
  sanitizePasteHtmlString,
  setSessionPasteMode,
  getSessionPasteMode,
  resetPasteSessionForTest
} from './paste-sanitize';

const RICH = `
<div style="font-family: 宋体; color: #ff0000; background: #ffff00">
  <h2 class="MsoHeading">旧信</h2>
  <p style="font-size: 32px">他<strong>抬头</strong>，看见<a href="https://example.com/a">灯</a>。</p>
  <table><tr><td>表格里的字</td></tr></table>
  <img src="https://tracker.example.com/x.png" />
  <script>alert(1)</script>
  <ul><li>第一项</li></ul>
</div>`;

describe('sanitizePasteHtmlString', () => {
  it('keeps basic structure and strips color/font/table/image/script', () => {
    const html = sanitizePasteHtmlString(RICH, 'basic');
    expect(html).toContain('<h2>');
    expect(html).toContain('<strong>');
    expect(html).toContain('<ul>');
    expect(html).toContain('表格里的字');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('font-family');
    expect(html).not.toContain('color:');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)');
    // basic 不保留链接，但保留链接文字
    expect(html).not.toContain('<a ');
    expect(html).toContain('灯');
  });

  it('keeps http links and drops javascript links in full mode', () => {
    const html = sanitizePasteHtmlString(
      '<p><a href="https://example.com">安全</a><a href="javascript:alert(1)">危险</a></p>',
      'full'
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('危险');
  });

  it('text mode removes all formatting and keeps line text as paragraphs', () => {
    const html = sanitizePasteHtmlString('<p>第一段<strong>加粗</strong></p><p>第二段</p>', 'text');
    expect(html).toBe('<p>第一段加粗</p><p>第二段</p>');
  });
});

describe('isRichHtml', () => {
  it('treats structural HTML as rich and inline-only HTML as not rich', () => {
    expect(isRichHtml('<p>一段</p>')).toBe(true);
    expect(isRichHtml('<table><tr><td>x</td></tr></table>')).toBe(true);
    expect(isRichHtml('<strong>加粗</strong>')).toBe(false);
    expect(isRichHtml('纯文本')).toBe(false);
  });
});

describe('insertSanitizedPaste', () => {
  it('inserts sanitized blocks in one editor transaction', () => {
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({ doc: parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '开头' }] }] }) })
    });
    const ok = insertSanitizedPaste(view, {
      html: '<h2>标题</h2><p><strong>加粗</strong>正文</p>',
      text: '标题加粗正文'
    }, 'basic');
    expect(ok).toBe(true);
    expect(view.state.doc.textContent).toContain('标题');
    expect(view.state.doc.textContent).toContain('加粗');
    expect(view.state.doc.firstChild?.type.name).toBe('heading');
    view.dom.remove();
    view.destroy();
  });
});

describe('session paste mode', () => {
  it('is only stored in memory and can be reset for tests', () => {
    resetPasteSessionForTest();
    expect(getSessionPasteMode()).toBeNull();
    setSessionPasteMode('text');
    expect(getSessionPasteMode()).toBe('text');
    resetPasteSessionForTest();
    expect(getSessionPasteMode()).toBeNull();
  });
});
