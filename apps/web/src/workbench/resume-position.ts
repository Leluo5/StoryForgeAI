import type { Node } from 'prosemirror-model';

// ───────────────────────────── W3 · 6a 上次编辑位置 ─────────────────────────────
// 真源：产品方案 §7.1。
// 按「作品 + 章节」记录段落 pid、段内偏移、段落序号、滚动位置、进度与更新时间；
// 仅本机保存，按作品最多 50 章，超出淘汰最旧；不合并跨设备、不写服务端。

export const RESUME_STORAGE_PREFIX = 'editor.resume.';
export const RESUME_MAX_CHAPTERS = 50;
export const RESUME_SAVE_INTERVAL_MS = 5000;
export const RESUME_EVENT = 'storyforge:resume-updated';

export interface ResumePoint {
  work_id: string;
  chapter_id: string;
  pid: string | null;
  /** 段内字符偏移 */
  offset: number;
  /** 段落序号（pid 失效时的降级定位） */
  paragraph_index: number;
  scroll_top: number;
  /** 0–100，正文位置百分比 */
  percent: number;
  updated_at: number;
}

function keyOf(workId: string): string {
  return `${RESUME_STORAGE_PREFIX}${workId}`;
}

export function readResumePoints(workId: string): ResumePoint[] {
  try {
    const raw = localStorage.getItem(keyOf(workId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ResumePoint => (
      typeof item === 'object'
      && item !== null
      && typeof (item as ResumePoint).chapter_id === 'string'
      && typeof (item as ResumePoint).offset === 'number'
      && typeof (item as ResumePoint).updated_at === 'number'
    ));
  } catch {
    return [];
  }
}

function writeAll(workId: string, points: ResumePoint[]): void {
  const sorted = [...points].sort((left, right) => right.updated_at - left.updated_at).slice(0, RESUME_MAX_CHAPTERS);
  try {
    localStorage.setItem(keyOf(workId), JSON.stringify(sorted));
  } catch {
    // 存储不可用时静默：继续写是增强，不阻断编辑
  }
}

function emit(workId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RESUME_EVENT, { detail: { workId } }));
}

export function saveResumePoint(point: Omit<ResumePoint, 'updated_at'> & { updated_at?: number }): ResumePoint {
  const next: ResumePoint = { ...point, updated_at: point.updated_at ?? Date.now() };
  const points = readResumePoints(point.work_id).filter((item) => item.chapter_id !== point.chapter_id);
  points.push(next);
  writeAll(point.work_id, points);
  emit(point.work_id);
  return next;
}

export function getResumePoint(workId: string, chapterId: string): ResumePoint | undefined {
  return readResumePoints(workId).find((point) => point.chapter_id === chapterId);
}

export function getLatestResumePoint(workId: string): ResumePoint | undefined {
  return readResumePoints(workId)[0];
}

export function removeResumePoint(workId: string, chapterId: string): void {
  writeAll(workId, readResumePoints(workId).filter((point) => point.chapter_id !== chapterId));
  emit(workId);
}

export function resetResumeForTest(workId: string): void {
  try { localStorage.removeItem(keyOf(workId)); } catch { /* noop */ }
  emit(workId);
}

/** 找到光标所在文本块（段落/标题）的 pid、段内偏移与段落序号 */
export function locateParagraph(doc: Node, selectionFrom: number): {
  pid: string | null;
  offset: number;
  paragraphIndex: number;
  from: number;
} {
  const $pos = doc.resolve(Math.max(0, Math.min(selectionFrom, doc.content.size)));
  let depth = $pos.depth;
  while (depth > 0 && !$pos.node(depth).isTextblock) depth -= 1;
  if (depth <= 0) return { pid: null, offset: 0, paragraphIndex: 0, from: 0 };
  const block = $pos.node(depth);
  const blockPos = $pos.before(depth);
  const from = blockPos + 1;
  const offset = Math.max(0, Math.min(selectionFrom - from, block.content.size));
  let index = 0;
  let found = false;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.isTextblock) {
      if (pos === blockPos) { found = true; return false; }
      index += 1;
    }
    return true;
  });
  return {
    pid: typeof block.attrs.pid === 'string' ? (block.attrs.pid as string) : null,
    offset,
    paragraphIndex: index,
    from
  };
}

/** 按段落序号找内容起点；用于 pid 失效时的最近段落降级 */
export function findParagraphByIndex(doc: Node, index: number): number | undefined {
  let cursor = 0;
  let result: number | undefined;
  doc.descendants((node, pos) => {
    if (result !== undefined) return false;
    if (node.isTextblock) {
      if (cursor === index) { result = pos + 1; return false; }
      cursor += 1;
    }
    return true;
  });
  return result;
}

/** 从编辑器 DOM 向上找可滚动容器（正文滚动位置记录/恢复用） */
export function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let current: HTMLElement | null = element;
  while (current) {
    if (current.scrollHeight > current.clientHeight) return current;
    current = current.parentElement;
  }
  return element?.parentElement ?? null;
}

/** 「2 小时前」式相对时间；用于继续写卡片 */
export function formatRelativeTime(updatedAt: number, now = Date.now()): string {
  const diff = Math.max(0, now - updatedAt);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return new Date(updatedAt).toLocaleDateString('zh-CN');
}
