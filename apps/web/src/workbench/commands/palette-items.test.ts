import { describe, expect, it, vi } from 'vitest';
import {
  PALETTE_CHAPTER_LIMIT,
  PALETTE_CHAPTER_RECENT,
  PALETTE_PER_GROUP,
  PALETTE_RECENT_LIMIT_SHOWN,
  PALETTE_SUGGESTED_LIMIT,
  PALETTE_TOTAL_LIMIT,
  RECENT_LIMIT,
  RECENT_STORAGE_KEY,
  buildAppPaletteItems,
  buildChapterPaletteItems,
  clearRecentUsage,
  composePaletteItems,
  readRecentUsage,
  recordRecentUsage,
  scoreItem,
  selectPaletteItems,
  type PaletteCommand,
  type PaletteStorage,
  type RecentEntry,
} from './palette-items';
import { appCommands, type AppCommandUi } from './app-commands';

// 真源：M3c-12 02-技术方案 §四；T02 验收（打分、上限、最近使用、空查询）。

const NOW = 1_700_000_000_000;

function makeStorage(initial: Record<string, string> = {}): PaletteStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => { data[key] = value; },
  };
}

function item(overrides: Partial<PaletteCommand> & Pick<PaletteCommand, 'itemId' | 'label'>): PaletteCommand {
  return {
    commandId: 'app.settings.open',
    group: 'settings',
    keywords: [],
    availability: { available: true },
    run: () => true,
    ...overrides,
  };
}

describe('归一化与打分（M3c-12 T02）', () => {
  it('NFKC 归一化并小写去空白', () => {
    expect(selectPaletteItems([item({ itemId: 'a', label: '打开设置' })], { query: '  设置  ' }).total).toBe(1);
    expect(selectPaletteItems([item({ itemId: 'a', label: 'ＡＩ 创作' })], { query: 'ai' }).total).toBe(1);
  });

  it('完全 / 前缀 / 词首 / 包含 分档', () => {
    const exact = item({ itemId: 'x', label: '打开设置' });
    expect(scoreItem(exact, '打开设置', [], NOW)).toBe(105);
    expect(scoreItem(item({ itemId: 'y', label: '打开设置面板' }), '打开', [], NOW)).toBe(85);
    expect(scoreItem(item({ itemId: 'z', label: '主题：切换深色' }), '切换', [], NOW)).toBe(65);
    expect(scoreItem(item({ itemId: 'w', label: '明暗主题切换' }), '主题', [], NOW)).toBe(45);
  });

  it('关键字 30 / 分组 20 / 不命中 0', () => {
    expect(scoreItem(item({ itemId: 'k', label: '某某', keywords: ['快捷键'] }), '快捷键', [], NOW)).toBe(35);
    expect(scoreItem(item({ itemId: 'g', label: '某某' }), '设置', [], NOW)).toBe(25);
    expect(scoreItem(item({ itemId: 'n', label: '某某', keywords: ['无关'] }), '章节', [], NOW)).toBe(0);
  });

  it('近 30 天使用 +10，禁用 −5', () => {
    const target = item({ itemId: 'r', label: '打开设置' });
    const recent: RecentEntry[] = [{ itemId: 'r', usedAt: NOW - 1000 }];
    expect(scoreItem(target, '打开设置', recent, NOW)).toBe(115);
    const stale: RecentEntry[] = [{ itemId: 'r', usedAt: NOW - 31 * 24 * 60 * 60 * 1000 }];
    expect(scoreItem(target, '打开设置', stale, NOW)).toBe(105);
    const disabled = item({ itemId: 'd', label: '打开设置', availability: { available: false, reason: '未就绪' } });
    expect(scoreItem(disabled, '打开设置', [], NOW)).toBe(95);
  });
});

describe('selectPaletteItems（M3c-12 T02）', () => {
  it('空查询只返回最近 5 + 建议 6', () => {
    const items = Array.from({ length: 20 }, (_, index) =>
      item({ itemId: `app.item.${index}`, label: `命令 ${index}`, group: 'navigation' }));
    const recent = Array.from({ length: 8 }, (_, index) => ({ itemId: `app.item.${index}`, usedAt: NOW - index }));
    const result = selectPaletteItems(items, { query: '', recent, now: NOW });
    expect(result.total).toBe(PALETTE_RECENT_LIMIT_SHOWN + PALETTE_SUGGESTED_LIMIT);
    expect(result.groups.map((group) => group.id)).toEqual(['recent', 'suggested']);
    expect(result.groups[0]?.items).toHaveLength(PALETTE_RECENT_LIMIT_SHOWN);
    expect(result.truncated).toBe(false);
  });

  it('空查询：章节项独立成组，不混入建议', () => {
    const items = [
      item({ itemId: 'chapter:c1', label: '跳到：第一章', group: 'chapter', chapterId: 'c1' }),
      item({ itemId: 'app.settings.open', label: '打开设置' }),
    ];
    const result = selectPaletteItems(items, { query: '', recent: [], now: NOW });
    expect(result.groups.map((group) => group.id)).toEqual(['suggested', 'chapter']);
    expect(result.groups[0]?.items.map((entry) => entry.itemId)).toEqual(['app.settings.open']);
    expect(result.total).toBe(2);
  });

  it('非空查询按分数排序，同分按组顺序', () => {
    const items = [
      item({ itemId: 'app.settings.open', label: '打开设置', group: 'settings' }),
      item({ itemId: 'app.panel.right', label: '打开设置面板', group: 'panel' }),
      item({ itemId: 'app.tab.plot', label: '打开剧情树', group: 'navigation' }),
    ];
    const result = selectPaletteItems(items, { query: '打开设置', recent: [], now: NOW });
    const flat = result.groups.flatMap((group) => group.items.map((entry) => entry.itemId));
    expect(flat[0]).toBe('app.settings.open');
    expect(flat).toContain('app.panel.right');
    expect(flat).not.toContain('app.tab.plot');
  });

  it('中文包含匹配与英文大小写不敏感', () => {
    const items = [
      item({ itemId: 'app.tab.manuscript', label: '打开写作页签', keywords: ['manuscript'] }),
      item({ itemId: 'app.focus.toggle', label: '切换焦点模式', keywords: ['focus'] }),
    ];
    expect(selectPaletteItems(items, { query: 'MANUSCRIPT' }).total).toBe(1);
    expect(selectPaletteItems(items, { query: '焦点' }).total).toBe(1);
  });

  it('每组 ≤8 且总计 ≤50，截断时给出提示标记', () => {
    const items = Array.from({ length: 80 }, (_, index) =>
      item({ itemId: `app.item.${index}`, label: `命令 ${index}`, group: 'navigation' }));
    const result = selectPaletteItems(items, { query: '命令', now: NOW });
    expect(result.groups[0]?.items.length).toBe(PALETTE_PER_GROUP);
    expect(result.total).toBe(PALETTE_PER_GROUP);
    expect(result.truncated).toBe(true);

    const spread = Array.from({ length: 120 }, (_, index) =>
      item({
        itemId: `app.item.${index}`,
        label: `命令 ${index}`,
        group: ['navigation', 'panel', 'settings', 'editor', 'chapter'][index % 5] as PaletteCommand['group'],
      }));
    const total = selectPaletteItems(spread, { query: '命令', now: NOW });
    expect(total.total).toBeLessThanOrEqual(PALETTE_TOTAL_LIMIT);
    expect(total.total).toBe(40);
  });

  it('禁用项仍可出现（带原因），同分时排序低于可用项', () => {
    const items = [
      item({ itemId: 'a', label: '打开知识库', availability: { available: false, reason: '知识库尚未就绪' } }),
      item({ itemId: 'b', label: '打开知识库' }),
    ];
    const result = selectPaletteItems(items, { query: '打开知识库', now: NOW });
    const flat = result.groups.flatMap((group) => group.items);
    expect(flat[0]?.itemId).toBe('b');
    expect(flat[1]?.availability.reason).toBe('知识库尚未就绪');
  });
});

describe('最近使用存储（M3c-12 T02）', () => {
  it('去重置顶且最多 8 条，只存 id 与时间', () => {
    const storage = makeStorage();
    for (let index = 0; index < 10; index += 1) {
      recordRecentUsage(`app.item.${index}`, storage, NOW + index);
    }
    const entries = readRecentUsage(storage);
    expect(entries).toHaveLength(RECENT_LIMIT);
    expect(entries[0]?.itemId).toBe('app.item.9');
    recordRecentUsage('app.item.5', storage, NOW + 100);
    const after = readRecentUsage(storage);
    expect(after[0]?.itemId).toBe('app.item.5');
    expect(after.filter((entry) => entry.itemId === 'app.item.5')).toHaveLength(1);
    const raw = storage.data[RECENT_STORAGE_KEY] ?? '';
    expect(raw).not.toContain('query');
    expect(Object.keys(JSON.parse(raw)[0] as object).sort()).toEqual(['itemId', 'usedAt']);
  });

  it('非法 JSON 与缺失字段降级为空', () => {
    expect(readRecentUsage(makeStorage({ [RECENT_STORAGE_KEY]: '{bad' }))).toEqual([]);
    expect(readRecentUsage(makeStorage({ [RECENT_STORAGE_KEY]: '[{"itemId":1}]' }))).toEqual([]);
    expect(readRecentUsage(undefined)).toEqual([]);
  });

  it('清空最近使用', () => {
    const storage = makeStorage();
    recordRecentUsage('app.item.1', storage, NOW);
    clearRecentUsage(storage);
    expect(readRecentUsage(storage)).toEqual([]);
  });
});

describe('buildChapterPaletteItems（M3c-12 T04）', () => {
  const chapters = Array.from({ length: 12 }, (_, index) => ({ id: `c${index}`, title: `第 ${index + 1} 章` }));

  it('查询非空时按标题匹配且最多 8 条', () => {
    const items = buildChapterPaletteItems(chapters, '第', vi.fn());
    expect(items).toHaveLength(PALETTE_CHAPTER_LIMIT);
    expect(items[0]?.itemId).toBe('chapter:c0');
    expect(items[0]?.commandId).toBe('app.chapter.open');
    expect(items[0]?.group).toBe('chapter');
  });

  it('查询为空时只取最近 3 章，不铺全量', () => {
    const items = buildChapterPaletteItems(chapters, '', vi.fn());
    expect(items).toHaveLength(PALETTE_CHAPTER_RECENT);
    expect(items.map((entry) => entry.chapterId)).toEqual(['c9', 'c10', 'c11']);
  });

  it('执行时把章节 id 交给跳章入口', () => {
    const open = vi.fn();
    const items = buildChapterPaletteItems(chapters, '第 2 章', open);
    expect(items).toHaveLength(1);
    items[0]?.run();
    expect(open).toHaveBeenCalledWith('c1');
  });

  it('只使用传入的已加载章节（不自行拉取/补全）', () => {
    const items = buildChapterPaletteItems([{ id: 'only', title: '唯一章节' }], '唯一', vi.fn());
    expect(items.map((entry) => entry.chapterId)).toEqual(['only']);
    expect(buildChapterPaletteItems([], '任一', vi.fn())).toEqual([]);
  });
});

describe('composePaletteItems（M3c-12 T04）', () => {
  it('按来源顺序合并并按 itemId 去重（先出现者优先）', () => {
    const app = [item({ itemId: 'app.settings.open', label: '打开设置' })];
    const editor = [
      item({ itemId: 'edit.bold', label: '加粗', group: 'editor' }),
      item({ itemId: 'app.settings.open', label: '重复项' }),
    ];
    const merged = composePaletteItems(app, editor);
    expect(merged.map((entry) => entry.itemId)).toEqual(['app.settings.open', 'edit.bold']);
    expect(merged[0]?.label).toBe('打开设置');
  });
});

describe('buildAppPaletteItems（M3c-12 T02）', () => {
  it('排除 hidden 占位命令并保留禁用原因', () => {
    const ui: AppCommandUi = {
      openTab: vi.fn(), toggleLeftPanel: vi.fn(), toggleRightPanel: vi.fn(),
      openKnowledge: vi.fn(), openSettings: vi.fn(), openShortcutsHelp: vi.fn(),
      toggleTheme: vi.fn(), toggleFocusMode: vi.fn(), openChapter: vi.fn(),
    };
    const items = buildAppPaletteItems({ ui, chapters: [], knowledgeMounted: false }, appCommands);
    expect(items.map((entry) => entry.itemId)).not.toContain('app.chapter.open');
    expect(items).toHaveLength(11);
    const knowledge = items.find((entry) => entry.itemId === 'app.knowledge.open');
    expect(knowledge?.availability).toEqual({ available: false, reason: '知识库尚未就绪' });
    expect(knowledge?.run()).toBe(false);
  });

  it('执行静态命令走注入的 ui 面', () => {
    const ui: AppCommandUi = {
      openTab: vi.fn(), toggleLeftPanel: vi.fn(), toggleRightPanel: vi.fn(),
      openKnowledge: vi.fn(), openSettings: vi.fn(), openShortcutsHelp: vi.fn(),
      toggleTheme: vi.fn(), toggleFocusMode: vi.fn(), openChapter: vi.fn(),
    };
    const items = buildAppPaletteItems({ ui, chapters: [], knowledgeMounted: true }, appCommands);
    items.find((entry) => entry.itemId === 'app.theme.toggle')?.run();
    expect(ui.toggleTheme).toHaveBeenCalledTimes(1);
  });
});

describe('命令面板性能门禁（M3c-12 T06）', () => {
  it('200 条过滤稳定在 16ms 内（取 5 次最好成绩，排除冷启动 JIT）', () => {
    const items = Array.from({ length: 200 }, (_, index) => item({
      itemId: `perf.item.${index}`,
      label: index % 2 === 0 ? `命令 ${index}` : `章节跳转 ${index}`,
      group: index % 3 === 0 ? 'navigation' : index % 3 === 1 ? 'panel' : 'settings',
      keywords: [`kw${index}`],
    }));
    const run = (): number => {
      const start = performance.now();
      selectPaletteItems(items, { query: '命令', now: NOW });
      return performance.now() - start;
    };
    run();
    const best = Math.min(...Array.from({ length: 5 }, run));
    expect(best).toBeLessThan(16);
  });
});
