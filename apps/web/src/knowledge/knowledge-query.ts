// ============================================================================
// 知识库检索语法（D-2=B：前端解析，不新增契约字段）
// 依据：docs/03-规划与路线/知识库与智能推荐-规格闭环规划方案.md §4.2 T1.1
//
// 语法：`tag:标签名` / `type:类型` 前缀，多个前缀可组合，剩余文本作为关键词；
//       值可用引号包裹以容纳空格（如 `tag:"科幻 设定"`）。
// 解析失败（标签名不存在、类型不在 11 类内、前缀值为空）时整串回落为 `keyword`，
//       不报错、不静默丢弃用户原文。
// 标签名 → id 复用既有 `GET /knowledge/tags/search`，命中结果按「库 + 作品 + 标签名」缓存。
//
// 本文件只做解析与解析结果缓存，不依赖 React，也不触碰列表/翻页逻辑。
// ============================================================================

import {
  KNOWLEDGE_ENTRY_TYPES,
  KNOWLEDGE_TYPE_LABELS,
  type KnowledgeEntryType,
  type KnowledgeScope,
  type KnowledgeTagSearchResponse,
  type TagDomainScope
} from '@storyforge/contracts';

// ───────────────────────────── 语法解析（纯函数） ─────────────────────────────

export interface ParsedKnowledgeQuery {
  /** 是否识别出合法前缀；false 时 keyword 为原文整串 */
  parsed: boolean;
  /** 有效关键词（识别前缀后为剩余文本） */
  keyword: string;
  types: KnowledgeEntryType[];
  tagNames: string[];
}

/** 类型值 → 枚举：英文枚举值不区分大小写，同时接受中文标签（如「角色档案」） */
const TYPE_BY_LABEL = new Map<string, KnowledgeEntryType>(
  (Object.entries(KNOWLEDGE_TYPE_LABELS) as Array<[KnowledgeEntryType, string]>).map(([type, label]) => [label, type])
);

function resolveEntryType(value: string): KnowledgeEntryType | undefined {
  const lower = value.toLowerCase();
  const byId = KNOWLEDGE_ENTRY_TYPES.find((type) => type === lower);
  if (byId !== undefined) return byId;
  return TYPE_BY_LABEL.get(value);
}

/** 去掉值外层成对引号；引号不成对时原样返回（后续按解析失败回落） */
function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed.charAt(0);
    if ((first === '"' || first === "'") && trimmed.charAt(trimmed.length - 1) === first) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

interface TokenizeResult {
  tokens: string[];
  /** 引号是否闭合；未闭合视为非法输入 */
  balanced: boolean;
}

/** 按空白切词，引号内的空白不切分（保留引号，交给 unquote 处理） */
function tokenize(input: string): TokenizeResult {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (const char of input) {
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (quote !== null) return { tokens: [], balanced: false };
  if (current.length > 0) tokens.push(current);
  return { tokens, balanced: true };
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** 原文整串回落：解析失败时不吞掉任何字符 */
function fallbackParsed(raw: string): ParsedKnowledgeQuery {
  return { parsed: false, keyword: raw.trim(), types: [], tagNames: [] };
}

/**
 * 解析检索框输入。
 * 识别出前缀且值合法时返回剩余文本关键词；任一前缀非法则整串回落为关键词。
 */
export function parseKnowledgeQuery(input: string): ParsedKnowledgeQuery {
  const raw = input.trim();
  if (raw.length === 0) return { parsed: false, keyword: '', types: [], tagNames: [] };

  const { tokens, balanced } = tokenize(input);
  if (!balanced) return fallbackParsed(raw);

  const types: KnowledgeEntryType[] = [];
  const tagNames: string[] = [];
  const words: string[] = [];
  let recognized = false;

  for (const token of tokens) {
    const match = /^(tag|type):(.*)$/i.exec(token);
    if (match === null) {
      words.push(token);
      continue;
    }
    const kind = (match[1] ?? '').toLowerCase();
    const value = unquote(match[2] ?? '');
    if (value.length === 0) return fallbackParsed(raw);
    if (kind === 'tag') {
      tagNames.push(value);
      recognized = true;
      continue;
    }
    const type = resolveEntryType(value);
    if (type === undefined) return fallbackParsed(raw);
    types.push(type);
    recognized = true;
  }

  if (!recognized) return fallbackParsed(raw);
  return { parsed: true, keyword: words.join(' '), types: dedupe(types), tagNames: dedupe(tagNames) };
}

// ───────────────────────────── 标签名 → id ─────────────────────────────

/** 知识库库范围（KnowledgeScope）→ 标签域范围（TagDomainScope）：全局库对应作者级标签 `author` */
export function toTagDomainScope(scope: KnowledgeScope): TagDomainScope {
  return scope === 'work' ? 'work' : 'author';
}

/** 标签检索入参（对齐 GET /knowledge/tags/search 的查询契约：scope 取标签域枚举 author / work） */
export interface KnowledgeTagSearchInput {
  q: string;
  scope: TagDomainScope;
  work_id?: string;
  page_size?: number;
}

/** 可注入的标签检索函数；默认由调用方注入 knowledgeClient.searchTags */
export type KnowledgeTagSearchFn = (query: KnowledgeTagSearchInput) => Promise<KnowledgeTagSearchResponse>;

/** 标签名 → id 解析器；解析不到返回 null（由上层整串回落关键词） */
export type KnowledgeTagLookup = (name: string) => Promise<string | null>;

/** 模块级缓存：键为「库|作品|标签名」，随会话存活，避免每次输入都重查 */
const tagIdCache = new Map<string, string>();

/** 清空标签解析缓存（切换身份/测试隔离用） */
export function clearKnowledgeTagCache(): void {
  tagIdCache.clear();
}

function cacheKey(scope: KnowledgeScope, workId: string | undefined, name: string): string {
  return `${scope}|${workId ?? ''}|${name}`;
}

export interface KnowledgeTagLookupOptions {
  scope: KnowledgeScope;
  workId?: string;
  /** 标签检索实现；缺省时解析一律失败（回落关键词），不发请求 */
  searchTags?: KnowledgeTagSearchFn;
  /** 可注入缓存（测试用），缺省用模块级缓存 */
  cache?: Map<string, string>;
}

/**
 * 构造标签名 → id 的解析器。
 * 只认精确同名（大小写不敏感）且状态为 active 的标签；其余视为「标签不存在」。
 */
export function createKnowledgeTagLookup(options: KnowledgeTagLookupOptions): KnowledgeTagLookup {
  const cache = options.cache ?? tagIdCache;
  const { scope, workId, searchTags } = options;

  return async (name: string): Promise<string | null> => {
    const key = cacheKey(scope, workId, name);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    if (searchTags === undefined) return null;

    const response = await searchTags({
      q: name,
      scope: toTagDomainScope(scope),
      ...(workId !== undefined ? { work_id: workId } : {}),
      page_size: 20
    });
    const lower = name.toLowerCase();
    const item =
      response.items.find((tag) => tag.name === name) ??
      response.items.find((tag) => tag.name.toLowerCase() === lower);
    if (item === undefined || item.status !== 'active') return null;
    cache.set(key, item.id);
    return item.id;
  };
}

// ───────────────────────────── 解析 + 标签换 id ─────────────────────────────

export interface ResolvedKnowledgeQuery {
  /** 发送给后端的有效关键词 */
  keyword: string;
  types: KnowledgeEntryType[];
  tagIds: string[];
  /** 是否识别出前缀；false 表示按原文关键词检索 */
  parsed: boolean;
}

export interface ResolveKnowledgeQueryOptions {
  lookupTag?: KnowledgeTagLookup;
}

/**
 * 解析输入并把标签名换成 id。
 * - 无前缀：keyword = 原文；
 * - 前缀合法：keyword = 剩余文本，types / tagIds 填解析结果；
 * - 任一前缀非法、标签不存在或解析请求失败：整串回落为 keyword（不报错）。
 */
export async function resolveKnowledgeQuery(
  input: string,
  options: ResolveKnowledgeQueryOptions = {}
): Promise<ResolvedKnowledgeQuery> {
  const parsed = parseKnowledgeQuery(input);
  const fallback: ResolvedKnowledgeQuery = {
    keyword: input.trim(),
    types: [],
    tagIds: [],
    parsed: false
  };
  if (!parsed.parsed) return fallback;
  if (parsed.tagNames.length === 0) {
    return { keyword: parsed.keyword, types: parsed.types, tagIds: [], parsed: true };
  }
  const lookup = options.lookupTag;
  if (lookup === undefined) return fallback;

  try {
    const tagIds: string[] = [];
    for (const name of parsed.tagNames) {
      const tagId = await lookup(name);
      if (tagId === null) return fallback;
      tagIds.push(tagId);
    }
    return { keyword: parsed.keyword, types: parsed.types, tagIds: dedupe(tagIds), parsed: true };
  } catch {
    return fallback;
  }
}
