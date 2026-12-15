import type { ChapterSummary, TreeResponse, Volume } from '@storyforge/contracts';

// M5 T02：千级章节导航窗口化。
// 设计：把「卷 → 章」两层树扁平化为可见行数组，只渲染可视窗口 ± overscan；
// 行高固定，滚动容器沿用 .workbench-left，不引入虚拟列表依赖。
// 关闭 workbench.chapterVirtualization 时组件回退为全量渲染（数据结构不变）。

export const CHAPTER_TREE_ROW_HEIGHT = 32;
export const CHAPTER_TREE_OVERSCAN = 10;
/** jsdom / 未测量到容器高度时的兜底视口（可覆盖约 20 行） */
export const CHAPTER_TREE_FALLBACK_VIEWPORT = 640;

export interface ChapterTreeRow {
  kind: 'volume' | 'chapter';
  key: string;
  level: 1 | 2;
  volume: Volume;
  /** 卷在排序后数组中的下标（右键菜单禁用首/末卷上下移用） */
  volumeIndex: number;
  chapter?: ChapterSummary;
  chapterIndex: number;
  chapterCount: number;
  volumeWords: number;
}

export interface ChapterTreeWindow {
  start: number;
  end: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
}

/** 扁平化可见行：卷行始终可见，章节行仅在卷展开时出现；卷/章均按 position 升序 */
export function buildChapterTreeRows(tree: TreeResponse, expanded: ReadonlySet<string>): ChapterTreeRow[] {
  const volumes = [...tree.volumes].sort((a, b) => a.position - b.position);
  const byVolume = new Map<string, ChapterSummary[]>();
  for (const chapter of tree.chapters) {
    const list = byVolume.get(chapter.volume_id) ?? [];
    list.push(chapter);
    byVolume.set(chapter.volume_id, list);
  }
  for (const list of byVolume.values()) list.sort((a, b) => a.position - b.position);

  const rows: ChapterTreeRow[] = [];
  volumes.forEach((volume, volumeIndex) => {
    const chapters = byVolume.get(volume.id) ?? [];
    const volumeWords = chapters.reduce((sum, chapter) => sum + (chapter.word_count ?? 0), 0);
    rows.push({
      kind: 'volume',
      key: `v:${volume.id}`,
      level: 1,
      volume,
      volumeIndex,
      chapterIndex: -1,
      chapterCount: chapters.length,
      volumeWords
    });
    if (!expanded.has(volume.id)) return;
    chapters.forEach((chapter, chapterIndex) => {
      rows.push({
        kind: 'chapter',
        key: `c:${chapter.id}`,
        level: 2,
        volume,
        volumeIndex,
        chapter,
        chapterIndex,
        chapterCount: chapters.length,
        volumeWords
      });
    });
  });
  return rows;
}

/** 计算窗口切片：滚动偏移以「树列表顶部」为原点（相对滚动容器内容坐标） */
export function chapterTreeWindow(
  rowCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number = CHAPTER_TREE_ROW_HEIGHT,
  overscan: number = CHAPTER_TREE_OVERSCAN
): ChapterTreeWindow {
  if (rowCount <= 0) return { start: 0, end: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0 };
  const viewportRows = Math.ceil(Math.max(1, viewportHeight) / rowHeight);
  const firstVisible = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const start = Math.max(0, Math.min(rowCount, firstVisible - overscan));
  const end = Math.max(start, Math.min(rowCount, firstVisible + viewportRows + overscan));
  return {
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: (rowCount - end) * rowHeight,
    totalHeight: rowCount * rowHeight
  };
}

/** 窗口化开关：默认开；localStorage 写入 off 可回退旧渲染（排障用） */
export const CHAPTER_TREE_VIRTUALIZATION_KEY = 'storyforge.chapter-tree.virtualization';

export function readChapterTreeVirtualization(): boolean {
  try {
    return window.localStorage.getItem(CHAPTER_TREE_VIRTUALIZATION_KEY) !== 'off';
  } catch {
    return true;
  }
}
