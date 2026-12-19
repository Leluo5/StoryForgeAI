import type { Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { parseDocument, replaceDocumentOperations } from '@storyforge/editor-schema';
import { collectFindMatches, type FindMatch, type FindOptions } from '../../editor/find/find-model';

// ───────────────────────────── W4 · 6g 作品级替换模型 ─────────────────────────────
// 真源：产品方案 §8.1。
// - 查找与 5b 同语义；替换文本按字面量处理（不使用正则捕获组）；
// - 预览阶段零写入；执行按章独立事务，失败不回滚已成功章；
// - 单次最多 200 章，超出要求分批。

export const WORK_REPLACE_MAX_CHAPTERS = 200;
export const WORK_REPLACE_SNIPPET_LIMIT = 3;

export interface ChapterReplacement {
  chapterId: string;
  title: string;
  version: number;
  matches: FindMatch[];
  /** 替换前正文（字面量 JSON，用于生成 operations） */
  before: unknown;
  /** 替换后正文 */
  after: unknown;
  /** operations（saveChange 用） */
  operations: Array<Record<string, unknown>>;
  snippets: ReplaceSnippet[];
}

export interface ReplaceSnippet {
  before: string;
  match: string;
  after: string;
  prefixEllipsis: boolean;
  suffixEllipsis: boolean;
}

/** 对单个章节文档执行字面量替换（一次 Transform，保留命中起点 marks） */
export function applyReplacementToDocument(
  doc: Node,
  matches: readonly FindMatch[],
  replacement: string
): Node {
  const tr = new Transform(doc);
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index];
    if (!match) continue;
    if (!replacement) {
      tr.delete(match.from, match.to);
      continue;
    }
    const marks = doc.resolve(match.from).marks();
    tr.replaceWith(match.from, match.to, doc.type.schema.text(replacement, marks));
  }
  return tr.doc;
}

function snippetOf(doc: Node, match: FindMatch): ReplaceSnippet {
  const start = Math.max(0, match.from - 8);
  const end = Math.min(doc.content.size, match.to + 8);
  return {
    before: doc.textBetween(start, match.from, ' '),
    match: match.text,
    after: doc.textBetween(match.to, end, ' '),
    prefixEllipsis: start > 0,
    suffixEllipsis: end < doc.content.size
  };
}

/**
 * 为单章构建替换结果；无命中返回 null。
 * 只读，不写正文、不调用保存接口。
 */
export function buildChapterReplacement(input: {
  chapterId: string;
  title: string;
  version: number;
  document: unknown;
  query: string;
  options: FindOptions;
  replacement: string;
}): ChapterReplacement | null {
  const doc = parseDocument(input.document);
  const result = collectFindMatches(doc, input.query, input.options);
  if (result.truncated) {
    throw new Error('本章命中超过 1000 处，请缩小关键词后再全书替换');
  }
  if (result.matches.length === 0) return null;
  const next = applyReplacementToDocument(doc, result.matches, input.replacement);
  const before = doc.toJSON();
  const after = next.toJSON();
  return {
    chapterId: input.chapterId,
    title: input.title,
    version: input.version,
    matches: result.matches,
    before,
    after,
    operations: replaceDocumentOperations(before, after),
    snippets: result.matches.slice(0, WORK_REPLACE_SNIPPET_LIMIT).map((match) => snippetOf(doc, match))
  };
}

export interface WorkReplaceSourceChapter {
  id: string;
  title: string;
  version: number;
  document: unknown;
}

export interface WorkReplacePreview {
  chapters: ChapterReplacement[];
  totalMatches: number;
  affectedChapters: number;
}

/** 汇总预览：只读扫描，不写正文 */
export function buildWorkReplacePreview(
  inputs: readonly {
    chapterId: string;
    title: string;
    version: number;
    document: unknown;
  }[],
  query: string,
  options: FindOptions,
  replacement: string
): WorkReplacePreview {
  const chapters: ChapterReplacement[] = [];
  for (const input of inputs) {
    const result = buildChapterReplacement({ ...input, query, options, replacement });
    if (result) chapters.push(result);
  }
  return {
    chapters,
    totalMatches: chapters.reduce((sum, chapter) => sum + chapter.matches.length, 0),
    affectedChapters: chapters.length
  };
}
