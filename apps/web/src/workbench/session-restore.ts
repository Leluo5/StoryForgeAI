// W19 T06 · 工作台会话恢复（工作台强化设计 §五）
// 真源：docs/01-产品与设计/工作台强化设计.md §5.1–§5.3。
// 只恢复「布局 + 面板宽度/开合 + 章节滚动/光标」；不保存正文、不与 M-Ed-5 的
// sessionStorage['editor.tabs'] 双写。按 workId 隔离，整体上限 64KB，最多保留 3 个作品。

export const WORKBENCH_SESSION_KEY = 'workbench.session.v1';
export const SESSION_MAX_BYTES = 64 * 1024;
export const SESSION_MAX_WORKS = 3;

export interface WorkbenchCursor {
  anchor: number;
  head: number;
}

export interface WorkbenchSession {
  workId: string;
  chapterId: string;
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftTab: 'chapters' | 'knowledge' | 'outline';
  rightPanel: string;
  scrollTop: number;
  cursor: WorkbenchCursor | null;
  savedAt: string;
}

export type SessionMap = Record<string, WorkbenchSession>;

export interface SessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storageOf(storage?: SessionStorage): SessionStorage | undefined {
  if (storage) return storage;
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function isSession(value: unknown): value is WorkbenchSession {
  if (value == null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.workId === 'string'
    && typeof record.chapterId === 'string'
    && typeof record.leftWidth === 'number'
    && typeof record.rightWidth === 'number'
    && typeof record.leftCollapsed === 'boolean'
    && typeof record.rightCollapsed === 'boolean'
    && typeof record.rightPanel === 'string'
    && typeof record.scrollTop === 'number'
    && typeof record.savedAt === 'string';
}

/** 读取全部会话；损坏或非法的条目直接丢弃，不阻塞工作台启动 */
export function readSessions(storage?: SessionStorage): SessionMap {
  const store = storageOf(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(WORKBENCH_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed == null || typeof parsed !== 'object') return {};
    const result: SessionMap = {};
    for (const [workId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isSession(value) && value.workId === workId) result[workId] = value;
    }
    return result;
  } catch {
    return {};
  }
}

/** 读取单个作品的会话；不存在或已损坏返回 undefined */
export function readSession(workId: string, storage?: SessionStorage): WorkbenchSession | undefined {
  return readSessions(storage)[workId];
}

/**
 * 写入单个作品的会话：按 savedAt 保留最近 3 个作品；
 * 超过 64KB 时继续丢弃最旧的作品，仍超限则放弃本次写入（返回 false）。
 */
export function writeSession(session: WorkbenchSession, storage?: SessionStorage): boolean {
  const store = storageOf(storage);
  if (!store) return false;
  const sessions = readSessions(store);
  sessions[session.workId] = session;
  const ordered = Object.values(sessions).sort((a, b) => b.savedAt.localeCompare(a.savedAt)).slice(0, SESSION_MAX_WORKS);
  let map: SessionMap = {};
  for (const item of ordered) map[item.workId] = item;
  while (byteLength(map) > SESSION_MAX_BYTES && Object.keys(map).length > 1) {
    const oldest = Object.values(map).sort((a, b) => a.savedAt.localeCompare(b.savedAt))[0]!;
    delete map[oldest.workId];
  }
  if (byteLength(map) > SESSION_MAX_BYTES) return false;
  store.setItem(WORKBENCH_SESSION_KEY, JSON.stringify(map));
  return true;
}

/** 主动清除某作品的会话（作者点「不恢复」或换作品） */
export function clearSession(workId: string, storage?: SessionStorage): void {
  const store = storageOf(storage);
  if (!store) return;
  const sessions = readSessions(store);
  if (!(workId in sessions)) return;
  delete sessions[workId];
  store.setItem(WORKBENCH_SESSION_KEY, JSON.stringify(sessions));
}

export function byteLength(sessions: SessionMap): number {
  return new TextEncoder().encode(JSON.stringify(sessions)).length;
}

/** 恢复动作：仅当会话章节仍存在时提示，避免给已删除章节恢复空布局 */
export function shouldOfferRestore(
  session: WorkbenchSession | undefined,
  knownChapterIds: readonly string[]
): boolean {
  if (!session) return false;
  return knownChapterIds.includes(session.chapterId);
}
