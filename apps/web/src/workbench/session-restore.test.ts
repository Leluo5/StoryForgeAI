import { describe, expect, it } from 'vitest';
import {
  SESSION_MAX_BYTES,
  SESSION_MAX_WORKS,
  WORKBENCH_SESSION_KEY,
  byteLength,
  clearSession,
  readSession,
  readSessions,
  shouldOfferRestore,
  writeSession,
  type WorkbenchSession
} from './session-restore';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    dump: () => map
  };
}

function session(workId: string, savedAt: string, extra: Partial<WorkbenchSession> = {}): WorkbenchSession {
  return {
    workId,
    chapterId: 'chapter-1',
    leftWidth: 264,
    rightWidth: 280,
    leftCollapsed: false,
    rightCollapsed: false,
    leftTab: 'chapters',
    rightPanel: 'chapter',
    scrollTop: 120,
    cursor: { anchor: 3, head: 3 },
    savedAt,
    ...extra
  };
}

describe('workbench session restore (W19 T06)', () => {
  it('keeps at most three works ordered by savedAt', () => {
    const storage = memoryStorage();
    for (const [index, workId] of ['w1', 'w2', 'w3', 'w4'].entries()) {
      writeSession(session(workId, `2026-12-1${index}T00:00:00.000Z`), storage);
    }
    const sessions = readSessions(storage);
    expect(Object.keys(sessions).sort()).toEqual(['w2', 'w3', 'w4']);
    expect(SESSION_MAX_WORKS).toBe(3);
  });

  it('isolates sessions per work and ignores corrupted payloads', () => {
    const storage = memoryStorage({ [WORKBENCH_SESSION_KEY]: '{bad' });
    expect(readSessions(storage)).toEqual({});
    writeSession(session('w1', '2026-12-17T01:00:00.000Z'), storage);
    writeSession(session('w2', '2026-12-17T02:00:00.000Z'), storage);
    expect(readSession('w1', storage)?.workId).toBe('w1');
    expect(readSession('w2', storage)?.scrollTop).toBe(120);
    clearSession('w1', storage);
    expect(readSession('w1', storage)).toBeUndefined();
  });

  it('drops the oldest work when the payload exceeds 64KB', () => {
    const storage = memoryStorage();
    const big = 'x'.repeat(40 * 1024);
    writeSession(session('w1', '2026-12-17T01:00:00.000Z', { rightPanel: big }), storage);
    writeSession(session('w2', '2026-12-17T02:00:00.000Z', { rightPanel: big }), storage);
    writeSession(session('w3', '2026-12-17T03:00:00.000Z', { rightPanel: big }), storage);
    const sessions = readSessions(storage);
    expect(Object.keys(sessions)).toEqual(['w3']);
    expect(byteLength(sessions)).toBeLessThanOrEqual(SESSION_MAX_BYTES);
  });

  it('offers restore only when the saved chapter still exists', () => {
    expect(shouldOfferRestore(session('w1', '2026-12-17T01:00:00.000Z'), ['chapter-1'])).toBe(true);
    expect(shouldOfferRestore(session('w1', '2026-12-17T01:00:00.000Z'), ['chapter-2'])).toBe(false);
    expect(shouldOfferRestore(undefined, ['chapter-1'])).toBe(false);
  });
});
