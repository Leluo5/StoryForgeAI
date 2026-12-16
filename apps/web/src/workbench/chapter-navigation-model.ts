import type {
  ChapterNavigationItem,
  ChapterStage,
  TreeResponse
} from '@storyforge/contracts';

// ============================================================================
// W21 章节导航前端模型（纯函数）
// 依据：docs/01-产品与设计/章节导航强化设计.md §二 §四 §六
//   - 每行最多 2 个徽标，其余进溢出菜单；优先级：修订 > 待办/评论 > 字数 > 阶段。
//   - 标题过滤在已加载树上本地完成；Ctrl+G 支持序号或标题。
//   - 最近访问 5 条仅存本机（localStorage），可清空。
// ============================================================================

export type ChapterBadgeKey = 'revisions' | 'todos' | 'comments' | 'words';

export interface ChapterBadge {
  key: ChapterBadgeKey;
  label: string;
  title: string;
}

export const CHAPTER_STAGE_LABELS: Record<ChapterStage, string> = {
  draft: '草稿',
  revising: '修订中',
  pending_publish: '待发布',
  published: '已发布'
};

export function stageLabel(stage: ChapterStage): string {
  return CHAPTER_STAGE_LABELS[stage];
}

/** 全部状态徽标（按优先级排序）；阶段单独用圆点展示，不占徽标名额 */
export function chapterBadges(item: ChapterNavigationItem | undefined): ChapterBadge[] {
  if (!item) return [];
  const badges: ChapterBadge[] = [];
  if (item.pending.revisions > 0) {
    badges.push({
      key: 'revisions',
      label: `修订 ${item.pending.revisions}`,
      title: `未处理修订 ${item.pending.revisions} 条`
    });
  }
  if (item.pending.todos > 0) {
    badges.push({
      key: 'todos',
      label: `待办 ${item.pending.todos}`,
      title: `未完成待办 ${item.pending.todos} 条`
    });
  }
  if (item.pending.comments > 0) {
    badges.push({
      key: 'comments',
      label: `评论 ${item.pending.comments}`,
      title: `未解决评论 ${item.pending.comments} 条`
    });
  }
  if (item.word_target > 0) {
    const percent = Math.min(999, Math.round((item.word_count / item.word_target) * 100));
    badges.push({
      key: 'words',
      label: `${percent}%`,
      title: `字数 ${item.word_count} / 目标 ${item.word_target}`
    });
  }
  return badges;
}

/** 每行最多 2 个徽标 + 溢出计数 */
export function splitBadges(badges: ChapterBadge[]): { visible: ChapterBadge[]; overflow: ChapterBadge[] } {
  return { visible: badges.slice(0, 2), overflow: badges.slice(2) };
}

/** 本地标题过滤；有关键词时隐藏无命中章节的卷 */
export function filterTreeByTitle(tree: TreeResponse, keyword: string): TreeResponse {
  const query = keyword.trim().toLocaleLowerCase();
  if (!query) return tree;
  const chapters = tree.chapters.filter((chapter) =>
    chapter.title.toLocaleLowerCase().includes(query)
  );
  const volumeIds = new Set(chapters.map((chapter) => chapter.volume_id));
  return {
    work: tree.work,
    chapters,
    volumes: tree.volumes.filter((volume) => volumeIds.has(volume.id))
  };
}

/** Ctrl+G：纯数字按全作品章节顺序跳转；否则按标题精确 → 包含匹配 */
export function findJumpTarget(tree: TreeResponse, input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const volumes = new Map(tree.volumes.map((volume) => [volume.id, volume.position]));
  const ordered = tree.chapters.slice().sort((left, right) =>
    (volumes.get(left.volume_id) ?? 0) - (volumes.get(right.volume_id) ?? 0)
    || left.position - right.position
  );
  if (/^\d+$/.test(value)) {
    const index = Number(value) - 1;
    return ordered[index]?.id ?? null;
  }
  const lower = value.toLocaleLowerCase();
  return ordered.find((chapter) => chapter.title.toLocaleLowerCase() === lower)?.id
    ?? ordered.find((chapter) => chapter.title.toLocaleLowerCase().includes(lower))?.id
    ?? null;
}

// ── 最近访问（本机 5 条） ──────────────────────────────────────────────────

export const RECENT_CHAPTERS_KEY = 'chapterNav.recent';
export const RECENT_CHAPTERS_LIMIT = 5;

export function readRecentChapters(storage: Pick<Storage, 'getItem'> | undefined = globalStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_CHAPTERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, RECENT_CHAPTERS_LIMIT);
  } catch {
    return [];
  }
}

export function pushRecentChapter(
  chapterId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalStorage()
): string[] {
  if (!storage) return [];
  const next = [chapterId, ...readRecentChapters(storage).filter((id) => id !== chapterId)]
    .slice(0, RECENT_CHAPTERS_LIMIT);
  try {
    storage.setItem(RECENT_CHAPTERS_KEY, JSON.stringify(next));
  } catch {
    /* 本机存储不可用时静默 */
  }
  return next;
}

export function clearRecentChapters(
  storage: Pick<Storage, 'removeItem'> | undefined = globalStorage()
): void {
  try {
    storage?.removeItem(RECENT_CHAPTERS_KEY);
  } catch {
    /* 本机存储不可用时静默 */
  }
}

function globalStorage(): Storage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage;
}
