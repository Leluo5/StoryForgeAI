import { documentToMarkdown, parseDocument } from '@storyforge/editor-schema';

// W22 章节导出（M3c-14 粒度扩展补齐）：
// 章节右键「导出章节 Markdown」——复用既有 GET /works/:workId/chapters/:chapterId 读取正文，
// 前端用 editor-schema 序列化为 Markdown，不新增服务端导出端点、不臆造下载链路。
// 输出带章标题（# 标题），与 Markdown 导入「无 ## 时每个 # 为一章」的口径一致，可往返。

const MAX_TITLE_CHARS = 120;
const ILLEGAL_FILE_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

/** 章节标题 + 正文文档 → 可下载的 Markdown 文本（标题作为一级标题） */
export function chapterToMarkdown(chapter: { title: string; document: unknown }): string {
  const title = chapter.title.trim();
  const body = documentToMarkdown(chapter.document).trim();
  if (!title) return body;
  return body ? `# ${title}\n\n${body}` : `# ${title}`;
}

/** 章节标题 + 正文文档 → 纯文本（段落间空行，保留换行语义） */
export function chapterToPlainText(chapter: { document: unknown }): string {
  const doc = parseDocument(chapter.document);
  return doc.textBetween(0, doc.content.size, '\n\n', '\n').trim();
}

/** 文件名：去掉路径/系统非法字符，空标题回落到 chapter.md */
export function chapterMarkdownFileName(title: string, fallback = 'chapter'): string {
  const safe = title.replace(ILLEGAL_FILE_CHARS, '_').trim().slice(0, MAX_TITLE_CHARS);
  return `${safe || fallback}.md`;
}

/** 导出文件名：作品名_章节名.ext（6e 预览导出共用） */
export function chapterExportFileName(workTitle: string, chapterTitle: string, extension: 'md' | 'txt'): string {
  const work = workTitle.replace(ILLEGAL_FILE_CHARS, '_').trim().slice(0, MAX_TITLE_CHARS);
  const chapter = chapterTitle.replace(ILLEGAL_FILE_CHARS, '_').trim().slice(0, MAX_TITLE_CHARS);
  const base = [work, chapter].filter(Boolean).join('_') || 'chapter';
  return `${base}.${extension}`;
}

/** 以浏览器下载方式保存文本（测试可注入 document/URL 以避开 jsdom 下载限制） */
export function downloadTextFile(
  filename: string,
  text: string,
  options: {
    document?: Document | undefined;
    url?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'> | undefined;
    /** MIME；6e 纯文本导出传 text/plain */
    mime?: string | undefined;
  } = {}
): void {
  const doc = options.document ?? (typeof document === 'undefined' ? undefined : document);
  const url = options.url ?? (typeof URL === 'undefined' ? undefined : URL);
  if (!doc || !url || typeof url.createObjectURL !== 'function') return;
  const blob = new Blob([text], { type: options.mime ?? 'text/markdown;charset=utf-8' });
  const objectUrl = url.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  url.revokeObjectURL(objectUrl);
}
