import type { CommandAvailability, CommandId, CommandParams } from '../../editor/types';
import { visibleAppCommands, type AppCommand, type AppCommandContext, type AppCommandGroup, type AppCommandId } from './app-commands';

// ───────────────────────────── 命令面板条目合成与搜索（M3c-12 T02） ─────────────────────────────
// 真源：docs/04-功能交付档案/M3c-12-命令面板/02-技术方案.md §三 §四。
// 职责：把应用命令 / 编辑器命令 / 章节动态项合成为统一列表项，并提供归一化、打分、分组与上限。
// 纯函数 + 常量，不依赖 React；最近使用只落 localStorage（只存 id 与时间，不上传查询文本）。

/** 面板分组（合成后的展示分组；组顺序即渲染顺序） */
export type PaletteGroupId = 'recent' | AppCommandGroup | 'editor' | 'suggested';

/** 分组渲染顺序：最近使用 → 导航 → 面板 → 设置 → 编辑器 → 章节 → 建议 */
export const PALETTE_GROUP_ORDER: readonly PaletteGroupId[] = [
  'recent', 'navigation', 'panel', 'settings', 'editor', 'chapter', 'suggested',
];

/** 分组标签 */
export const PALETTE_GROUP_LABELS: Record<PaletteGroupId, string> = {
  recent: '最近使用',
  navigation: '导航',
  panel: '面板',
  settings: '设置',
  editor: '编辑器命令',
  chapter: '章节',
  suggested: '建议',
};

/** 统一列表项（列表唯一键 = itemId） */
export interface PaletteCommand {
  /** 唯一键：静态命令为命令 id，章节动态项为 `chapter:<id>` */
  itemId: string;
  /** 命令 id（执行与埋点用；动态项统一为 `app.chapter.open`） */
  commandId: CommandId | AppCommandId;
  label: string;
  group: PaletteGroupId;
  keywords: readonly string[];
  shortcut?: string;
  availability: CommandAvailability;
  /** 参数子项：实际执行的父命令与参数（T03 参数一层） */
  parentId?: CommandId;
  param?: CommandParams;
  /** 章节动态项携带的章节 id（T04；执行前校验） */
  chapterId?: string;
  /** 执行：返回 true 表示已消费 */
  run: () => boolean | Promise<boolean>;
}

/** 分组渲染模型 */
export interface PaletteGroupModel {
  id: PaletteGroupId;
  label: string;
  items: readonly PaletteCommand[];
}

export interface PaletteQueryResult {
  groups: PaletteGroupModel[];
  /** 命中并展示的条目数 */
  total: number;
  /** 是否因上限截断（提示「继续输入以缩小范围」） */
  truncated: boolean;
}

/** 每组上限 */
export const PALETTE_PER_GROUP = 8;
/** 总计上限 */
export const PALETTE_TOTAL_LIMIT = 50;
/** 空查询：最近使用展示条数 */
export const PALETTE_RECENT_LIMIT_SHOWN = 5;
/** 空查询：建议条数 */
export const PALETTE_SUGGESTED_LIMIT = 6;
/** 章节动态项上限 */
export const PALETTE_CHAPTER_LIMIT = 8;
/** 空查询：章节项只取最近 3 章 */
export const PALETTE_CHAPTER_RECENT = 3;
/** 最近使用存储键（只存 id 与时间） */
export const RECENT_STORAGE_KEY = 'editor.palette.recent';
/** 最近使用最多保留条数 */
export const RECENT_LIMIT = 8;
/** 「近期」加权窗口：30 天 */
export const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface RecentEntry {
  itemId: string;
  usedAt: number;
}

/** 最近使用存储适配（缺省 localStorage；测试可注入） */
export interface PaletteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): PaletteStorage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage;
}

/** 读取最近使用：非法 JSON / 字段缺失一律降级为空数组（存储只作增强） */
export function readRecentUsage(storage: PaletteStorage | undefined = defaultStorage()): RecentEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: RecentEntry[] = [];
    for (const value of parsed) {
      if (typeof value !== 'object' || value === null) continue;
      const record = value as Record<string, unknown>;
      if (typeof record.itemId !== 'string' || typeof record.usedAt !== 'number') continue;
      entries.push({ itemId: record.itemId, usedAt: record.usedAt });
    }
    return entries.slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

/** 写入最近使用（去重置顶、最多 8 条）；返回写入后的列表（便于调用方同步 state） */
export function recordRecentUsage(
  itemId: string,
  storage: PaletteStorage | undefined = defaultStorage(),
  now: number = Date.now()
): RecentEntry[] {
  const next = [{ itemId, usedAt: now }, ...readRecentUsage(storage).filter((entry) => entry.itemId !== itemId)]
    .slice(0, RECENT_LIMIT);
  if (storage) {
    try { storage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next)); } catch { /* 存储不可用时静默 */ }
  }
  return next;
}

/** 清空最近使用（回滚/隐私清理） */
export function clearRecentUsage(storage: PaletteStorage | undefined = defaultStorage()): void {
  if (!storage) return;
  try { storage.setItem(RECENT_STORAGE_KEY, '[]'); } catch { /* 同上 */ }
}

/** 归一化：NFKC → trim → 小写（中文包含匹配，英文不区分大小写） */
export function normalizeQuery(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase();
}

const WORD_SPLIT = /[\s/·、，,。.：:（）()\-—_]+/;

/** 单字段打分：完全 100 / 前缀 80 / 词首 60 / 包含 40；不命中 0 */
function scoreText(text: string, query: string): number {
  const normalized = normalizeQuery(text);
  if (!normalized || !query) return 0;
  if (normalized === query) return 100;
  if (normalized.startsWith(query)) return 80;
  if (normalized.split(WORD_SPLIT).some((word) => word.length > 0 && word.startsWith(query))) return 60;
  if (normalized.includes(query)) return 40;
  return 0;
}

/** 条目基础分：label 优先，其次 keywords（30）、分组标签（20） */
export function baseScore(item: PaletteCommand, query: string): number {
  const labelScore = scoreText(item.label, query);
  if (labelScore > 0) return labelScore;
  if (item.keywords.some((keyword) => scoreText(keyword, query) > 0)) return 30;
  if (scoreText(PALETTE_GROUP_LABELS[item.group], query) > 0) return 20;
  return 0;
}

/** 综合打分：基础分 + 近 30 天使用 +10 + 可用 +5 / 禁用 −5（§四） */
export function scoreItem(item: PaletteCommand, query: string, recent: readonly RecentEntry[], now = Date.now()): number {
  const base = baseScore(item, query);
  if (base === 0) return 0;
  const used = recent.find((entry) => entry.itemId === item.itemId);
  const recentBonus = used && now - used.usedAt <= RECENT_WINDOW_MS ? 10 : 0;
  const availabilityBonus = item.availability.available ? 5 : -5;
  return base + recentBonus + availabilityBonus;
}

function groupRank(group: PaletteGroupId): number {
  return PALETTE_GROUP_ORDER.indexOf(group);
}

function recentRank(item: PaletteCommand, recent: readonly RecentEntry[]): number {
  const entry = recent.find((value) => value.itemId === item.itemId);
  return entry ? entry.usedAt : 0;
}

/** 按组顺序把条目分组（保持组内顺序）；order 可覆盖分组顺序 */
export function groupPaletteItems(
  items: readonly PaletteCommand[],
  order: readonly PaletteGroupId[] = PALETTE_GROUP_ORDER
): PaletteGroupModel[] {
  const buckets = new Map<PaletteGroupId, PaletteCommand[]>();
  for (const item of items) {
    const bucket = buckets.get(item.group);
    if (bucket) bucket.push(item);
    else buckets.set(item.group, [item]);
  }
  const ordered = order.filter((id) => buckets.has(id));
  // 未列入 order 的组按首次出现顺序追加（保证不丢项）
  for (const id of buckets.keys()) if (!ordered.includes(id)) ordered.push(id);
  return ordered.map((id) => ({ id, label: PALETTE_GROUP_LABELS[id], items: buckets.get(id) ?? [] }));
}

export interface SelectOptions {
  query: string;
  recent?: readonly RecentEntry[];
  now?: number;
}

/**
 * 选择要展示的条目（§四）：
 * - 空查询：最近 5 条 + 建议 6 条；
 * - 非空：打分过滤 → 同分按组序 → 最近使用 → 稳定 id → 每组 ≤8、总计 ≤50。
 */
export function selectPaletteItems(items: readonly PaletteCommand[], options: SelectOptions): PaletteQueryResult {
  const { query, recent = [], now = Date.now() } = options;
  const normalized = normalizeQuery(query);

  if (!normalized) {
    const recentItems: PaletteCommand[] = [];
    for (const entry of [...recent].sort((a, b) => b.usedAt - a.usedAt)) {
      const item = items.find((candidate) => candidate.itemId === entry.itemId);
      if (item && !recentItems.includes(item)) recentItems.push(item);
      if (recentItems.length >= PALETTE_RECENT_LIMIT_SHOWN) break;
    }
    const recentIds = new Set(recentItems.map((item) => item.itemId));
    const suggested = items
      .filter((item) => !recentIds.has(item.itemId) && item.group !== 'chapter')
      .sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.itemId.localeCompare(b.itemId))
      .slice(0, PALETTE_SUGGESTED_LIMIT)
      .map((item) => ({ ...item, group: 'suggested' as const }));
    // 空查询的章节项只取最近 3 章（由 buildChapterPaletteItems 在打开时已裁剪）
    const chapters = items.filter((item) => item.group === 'chapter').slice(0, PALETTE_CHAPTER_RECENT);
    const groups = groupPaletteItems(
      [...recentItems.map((item) => ({ ...item, group: 'recent' as const })), ...suggested, ...chapters],
      ['recent', 'suggested', 'chapter']
    );
    const total = recentItems.length + suggested.length + chapters.length;
    return { groups, total, truncated: false };
  }

  const scored = items
    .map((item) => ({ item, score: scoreItem(item, normalized, recent, now) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) =>
      b.score - a.score
      || groupRank(a.item.group) - groupRank(b.item.group)
      || recentRank(b.item, recent) - recentRank(a.item, recent)
      || a.item.itemId.localeCompare(b.item.itemId));

  const perGroup = new Map<PaletteGroupId, number>();
  const kept: PaletteCommand[] = [];
  for (const entry of scored) {
    if (kept.length >= PALETTE_TOTAL_LIMIT) break;
    const count = perGroup.get(entry.item.group) ?? 0;
    if (count >= PALETTE_PER_GROUP) continue;
    perGroup.set(entry.item.group, count + 1);
    kept.push(entry.item);
  }
  return {
    // 分组按「最高分条目首次出现」排序：同分已被比较器按组顺序拆开，
    // 因此视觉顺序与跨组相关性一致，组内仍保持打分顺序。
    groups: groupPaletteItems(kept, [...new Set(kept.map((item) => item.group))]),
    total: kept.length,
    truncated: kept.length < scored.length,
  };
}

/** 把静态应用命令适配成列表项（hidden 的章节占位不进入列表） */export function buildAppPaletteItems(
  context: AppCommandContext,
  commands: readonly AppCommand[] = visibleAppCommands()
): PaletteCommand[] {
  return commands.filter((command) => command.hidden !== true).map((command) => ({
    itemId: command.id,
    commandId: command.id,
    label: command.label,
    group: command.group,
    keywords: command.keywords,
    ...(command.shortcut !== undefined && { shortcut: command.shortcut }),
    availability: command.when ? command.when(context) : { available: true },
    run: () => command.run(context),
  }));
}

/**
 * 章节动态项（T04）：数据源只用已加载的 `tree.chapters`，面板打开不发网络请求。
 * - 查询非空：按标题包含匹配，最多 8 条；
 * - 查询为空：只取树顺序末尾 3 章（最近章节），不铺全量。
 * 执行前由上层再校验章节仍在已加载树中（防过期跳转）。
 */
export function buildChapterPaletteItems(
  chapters: ReadonlyArray<{ id: string; title: string }>,
  query: string,
  openChapter: (chapterId: string) => void
): PaletteCommand[] {
  const normalized = normalizeQuery(query);
  const matched = normalized
    ? chapters.filter((chapter) => normalizeQuery(chapter.title).includes(normalized))
    : chapters.slice(-PALETTE_CHAPTER_RECENT);
  return matched.slice(0, PALETTE_CHAPTER_LIMIT).map((chapter) => ({
    itemId: `chapter:${chapter.id}`,
    commandId: 'app.chapter.open',
    label: `跳到：${chapter.title}`,
    group: 'chapter',
    keywords: [chapter.title],
    availability: { available: true },
    chapterId: chapter.id,
    run: () => { openChapter(chapter.id); return true; },
  }));
}

/** 合并多来源条目并按 itemId 去重（先出现者优先：应用命令 → 编辑器 → 章节） */
export function composePaletteItems(...sources: ReadonlyArray<readonly PaletteCommand[]>): PaletteCommand[] {
  const seen = new Set<string>();
  const merged: PaletteCommand[] = [];
  for (const source of sources) {
    for (const item of source) {
      if (seen.has(item.itemId)) continue;
      seen.add(item.itemId);
      merged.push(item);
    }
  }
  return merged;
}
