import type { Node as ProseMirrorNode, Schema } from 'prosemirror-model';
import { DOMParser as PMDOMParser, Fragment, Slice } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';

// ───────────────────────────── W1 · E1 粘贴净化 ─────────────────────────────
// 真源：产品方案 §3.7 / §6。
// 口径：
//   - 首次粘贴富文本弹出「仅文本 / 保留基本格式 / 保留更多结构」，只在本次会话记忆；
//   - 默认不保留颜色、字体、字号、背景、表格、外链图片；
//   - 粘贴结果是一次可撤销的编辑器事务，不写额外存储。

export type PasteSanitizeMode = 'text' | 'basic' | 'full';

/** 本次浏览器会话的粘贴选择（不落服务端、不写 localStorage） */
let sessionMode: PasteSanitizeMode | null = null;

export function getSessionPasteMode(): PasteSanitizeMode | null {
  return sessionMode;
}

export function setSessionPasteMode(mode: PasteSanitizeMode | null): void {
  sessionMode = mode;
}

export function resetPasteSessionForTest(): void {
  sessionMode = null;
}

export interface PastePayload {
  html: string;
  text: string;
}

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'HR', 'BR', 'SECTION', 'ARTICLE'
]);
const BASIC_TAGS = new Set([
  'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE', 'CODE', 'PRE', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR'
]);
const FULL_EXTRA_TAGS = new Set(['A', 'SPAN']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'MATH']);

/** 富文本判定：带结构标签的 HTML 才需要询问；纯文本或单行内联格式直接按基本格式处理 */
export function isRichHtml(html: string): boolean {
  if (!html) return false;
  const structural = /<(p|div|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|blockquote|pre|section|article|figure|img|iframe|style|script)\b/i;
  return structural.test(html);
}

function sanitizeAttributes(element: Element, mode: PasteSanitizeMode): void {
  const tag = element.tagName;
  for (const attribute of [...element.attributes]) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value;
    if (name.startsWith('on')) {
      element.removeAttribute(attribute.name);
      continue;
    }
    if (name === 'href' && tag === 'A' && mode === 'full') {
      if (!/^https?:\/\//i.test(value.trim())) element.removeAttribute(attribute.name);
      else {
        element.setAttribute('href', value.trim());
        element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noopener noreferrer');
      }
      continue;
    }
    element.removeAttribute(attribute.name);
  }
}

function cleanNode(node: Node, mode: PasteSanitizeMode): void {
  if (node.nodeType === Node.TEXT_NODE) return;
  if (node.nodeType !== Node.ELEMENT_NODE) {
    node.parentNode?.removeChild(node);
    return;
  }
  const element = node as Element;
  const tag = element.tagName;
  if (DROP_TAGS.has(tag)) {
    element.remove();
    return;
  }
  // 图片一律移除（外链图片不保留，§3.7）
  if (tag === 'IMG' || tag === 'PICTURE' || tag === 'VIDEO' || tag === 'AUDIO') {
    element.remove();
    return;
  }
  if (tag === 'TABLE' || tag === 'THEAD' || tag === 'TBODY' || tag === 'TR') {
    // 表格不保留；先递归清洗单元格，再把容器解包
    for (const child of [...element.childNodes]) cleanNode(child, mode);
    element.replaceWith(...[...element.childNodes]);
    return;
  }
  if (tag === 'TD' || tag === 'TH') {
    // 单元格文本回收为普通段落
    for (const child of [...element.childNodes]) cleanNode(child, mode);
    const wrapper = element.ownerDocument.createElement('p');
    while (element.firstChild) wrapper.appendChild(element.firstChild);
    element.replaceWith(wrapper);
    return;
  }

  for (const child of [...element.childNodes]) cleanNode(child, mode);
  sanitizeAttributes(element, mode);

  const allowed = BASIC_TAGS.has(tag) || (mode === 'full' && FULL_EXTRA_TAGS.has(tag));
  if (!allowed) {
    const hasBlockChild = [...element.children].some((child) => BLOCK_TAGS.has(child.tagName));
    if (BLOCK_TAGS.has(tag) && !hasBlockChild) {
      const paragraph = element.ownerDocument.createElement('p');
      while (element.firstChild) paragraph.appendChild(element.firstChild);
      element.replaceWith(paragraph);
    } else {
      element.replaceWith(...[...element.childNodes]);
    }
  }
}

function textWithBreaks(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const element = node as Element;
  if (element.tagName === 'BR') return '\n';
  let output = '';
  for (const child of [...element.childNodes]) output += textWithBreaks(child);
  return BLOCK_TAGS.has(element.tagName) ? `${output}\n` : output;
}

/** 把剪贴板 HTML 净化为可粘贴的 DOM；text 模式返回纯文本段落 */
export function sanitizePasteHtml(html: string, mode: PasteSanitizeMode): DocumentFragment {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(html, 'text/html');
  const container = parsed.body;
  if (mode === 'text') {
    const fragment = parsed.createDocumentFragment();
    const text = textWithBreaks(container).replace(/\n{2,}/g, '\n');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const paragraph = parsed.createElement('p');
      paragraph.textContent = line;
      fragment.appendChild(paragraph);
    }
    return fragment;
  }
  for (const child of [...container.childNodes]) cleanNode(child, mode);
  const fragment = parsed.createDocumentFragment();
  while (container.firstChild) fragment.appendChild(container.firstChild);

  // 去掉空段落，避免粘贴后正文出现大片空行
  for (const child of [...fragment.childNodes]) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const element = child as Element;
      if (element.tagName === 'P' && (element.textContent ?? '').trim() === '' && !element.querySelector('br')) {
        element.remove();
      }
    }
  }
  return fragment;
}

export function sanitizePasteHtmlString(html: string, mode: PasteSanitizeMode): string {
  const fragment = sanitizePasteHtml(html, mode);
  const holder = document.createElement('div');
  holder.appendChild(fragment);
  return holder.innerHTML;
}

/** 解析净化后的 DOM 为 ProseMirror Slice */
export function pasteSliceFromHtml(schema: Schema, html: string, mode: PasteSanitizeMode): Slice {
  const fragment = sanitizePasteHtml(html, mode);
  const holder = document.createElement('div');
  holder.appendChild(fragment);
  const parsed = PMDOMParser.fromSchema(schema).parse(holder);
  return new Slice(parsed.content, 0, 0);
}

/** 把净化后的内容插入编辑器（一次事务，可一次撤销） */
export function insertSanitizedPaste(
  view: EditorView,
  payload: PastePayload,
  mode: PasteSanitizeMode
): boolean {
  if (!payload.html.trim()) return false;
  const tr = view.state.tr;
  if (mode === 'text') {
    const plain = (payload.text || payload.html.replace(/<[^>]+>/g, '')).replace(/\r\n?/g, '\n');
    // 纯文本按段落插入，避免在 text node 里塞入换行
    const nodes = plain.split('\n').map((line) => view.state.schema.nodes.paragraph?.create(null, line ? view.state.schema.text(line) : undefined)).filter((node): node is ProseMirrorNode => Boolean(node));
    if (nodes.length === 0) return false;
    tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0));
  } else {
    tr.replaceSelection(pasteSliceFromHtml(view.state.schema, payload.html, mode));
  }
  if (!tr.docChanged) return false;
  tr.scrollIntoView();
  view.dispatch(tr);
  return true;
}
