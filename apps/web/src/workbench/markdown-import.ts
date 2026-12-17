// W19 T08 · Markdown / 大纲拖入解析（工作台强化设计 §七）
// 只做本地纯解析与预览数据：`#` 卷、`##` 章；无 `##` 时每个 `#` 视为一章；
// 无标题时整篇作为一章，标题取文件名或首行。落库由服务端单事务完成。

export interface ImportDraftChapter {
  title: string;
  markdown: string;
}

export interface ImportDraftVolume {
  title: string;
  chapters: ImportDraftChapter[];
}

export const IMPORT_DEFAULT_VOLUME = '导入章节';
const TITLE_MAX = 200;
const VOLUME_TITLE_MAX = 120;

interface Heading {
  level: number;
  title: string;
}

function parseHeading(line: string): Heading | null {
  const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1]!.length, title: match[2]!.trim() };
}

function fallbackTitleOf(source: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim().replace(/\.(md|markdown|txt)$/i, '').slice(0, VOLUME_TITLE_MAX);
  const first = source.split('\n').map((line) => line.trim()).find((line) => line.length > 0);
  return (first ? first.replace(/^#{1,6}\s+/, '') : IMPORT_DEFAULT_VOLUME).slice(0, TITLE_MAX);
}

/**
 * 解析拖入的 Markdown：
 * - 含 `##` 时按「`#` 卷 + `##` 章」分组；`#` 之前的正文归入默认卷的第一章；
 * - 只有 `#` 时，每个 `#` 是一章，整体归入同一卷；
 * - 无标题时整篇一章。
 * 空章（既无标题也无正文）被丢弃；返回空数组表示没有可导入内容。
 */
export function parseMarkdownImport(source: string, fallbackTitle?: string): ImportDraftVolume[] {
  const text = source.replace(/\r\n?/g, '\n');
  if (text.trim().length === 0) return [];
  const lines = text.split('\n');
  const defaultVolumeTitle = fallbackTitleOf(text, fallbackTitle);
  const hasLevelTwo = lines.some((line) => parseHeading(line)?.level === 2);

  if (!hasLevelTwo) {
    const hasLevelOne = lines.some((line) => parseHeading(line)?.level === 1);
    const chapters: ImportDraftChapter[] = [];
    if (!hasLevelOne) {
      return [{ title: defaultVolumeTitle, chapters: [{ title: defaultVolumeTitle, markdown: text.trim() }] }];
    }
    let current: { title: string; lines: string[] } | null = null;
    const flush = (): void => {
      if (!current) return;
      chapters.push({ title: (current.title || `第 ${chapters.length + 1} 章`).slice(0, TITLE_MAX), markdown: current.lines.join('\n').trim() });
      current = null;
    };
    for (const line of lines) {
      const heading = parseHeading(line);
      if (heading?.level === 1) {
        flush();
        current = { title: heading.title, lines: [] };
        continue;
      }
      if (current) current.lines.push(line);
    }
    flush();
    return chapters.length > 0 ? [{ title: defaultVolumeTitle, chapters }] : [];
  }

  const volumes: ImportDraftVolume[] = [];
  let currentVolume: { title: string; chapters: ImportDraftChapter[] } | null = null;
  let currentChapter: { title: string; lines: string[] } | null = null;

  const flushChapter = (): void => {
    if (!currentChapter || !currentVolume) return;
    const body = currentChapter.lines.join('\n').trim();
    if (currentChapter.title || body) {
      currentVolume.chapters.push({
        title: (currentChapter.title || `第 ${currentVolume.chapters.length + 1} 章`).slice(0, TITLE_MAX),
        markdown: body
      });
    }
    currentChapter = null;
  };
  const flushVolume = (): void => {
    flushChapter();
    if (currentVolume && currentVolume.chapters.length > 0) volumes.push(currentVolume);
    currentVolume = null;
  };

  for (const line of lines) {
    const heading = parseHeading(line);
    if (heading?.level === 1) {
      flushVolume();
      currentVolume = { title: heading.title.slice(0, VOLUME_TITLE_MAX) || defaultVolumeTitle, chapters: [] };
      continue;
    }
    if (heading?.level === 2) {
      flushChapter();
      if (!currentVolume) currentVolume = { title: defaultVolumeTitle, chapters: [] };
      currentChapter = { title: heading.title, lines: [] };
      continue;
    }
    if (currentChapter) currentChapter.lines.push(line);
  }
  flushVolume();

  if (volumes.length === 0) {
    return [{ title: defaultVolumeTitle, chapters: [{ title: defaultVolumeTitle, markdown: text.trim() }] }];
  }
  return volumes;
}

/** 预览统计：卷数 / 章数 / 总字符（正文长度，不含标题行） */
export function summarizeImport(volumes: ImportDraftVolume[]): {
  volumeCount: number;
  chapterCount: number;
  characters: number;
} {
  let chapterCount = 0;
  let characters = 0;
  for (const volume of volumes) {
    chapterCount += volume.chapters.length;
    for (const chapter of volume.chapters) characters += chapter.markdown.length;
  }
  return { volumeCount: volumes.length, chapterCount, characters };
}
