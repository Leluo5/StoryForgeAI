import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStats } from './use-session-stats';

afterEach(() => {
  vi.useRealTimers();
});

describe('useSessionStats (W3 6b)', () => {
  it('accumulates positive deltas across chapters and preserves them when a chapter is reopened', () => {
    const { result } = renderHook(() => useSessionStats(true));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 0, chars: 100, reset: true }));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 10, chars: 110 }));
    expect(result.current.stats.netChars).toBe(10);

    act(() => result.current.report({ chapterId: 'c2', chapterNet: 0, chars: 50, reset: true }));
    act(() => result.current.report({ chapterId: 'c2', chapterNet: 5, chars: 55 }));
    expect(result.current.stats.netChars).toBe(15);
    expect(result.current.stats.chaptersOpened).toBe(2);

    // 切回 c1：重新挂载后用原累计 10 作为基线，再新增 3
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 0, chars: 55, reset: true }));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 3, chars: 58 }));
    expect(result.current.stats.netChars).toBe(18);
    expect(result.current.stats.currentChapterChars).toBe(58);
  });

  it('never reduces the session net when the author deletes text', () => {
    const { result } = renderHook(() => useSessionStats(true));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 0, chars: 100, reset: true }));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 12, chars: 112 }));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 4, chars: 104 }));
    expect(result.current.stats.netChars).toBe(12);
  });

  it('counts effective minutes only while visible and recently typing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
    const { result } = renderHook(() => useSessionStats(true));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 0, chars: 100, reset: true }));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 1, chars: 101 }));
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current.stats.effectiveMinutes).toBe(1);

    // 空闲超过 5 分钟后不再累计
    act(() => { vi.advanceTimersByTime(6 * 60_000); });
    const before = result.current.stats.effectiveMinutes;
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current.stats.effectiveMinutes).toBe(before);
  });

  it('stays inert when disabled', () => {
    const { result } = renderHook(() => useSessionStats(false));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 10, chars: 10, reset: true }));
    expect(result.current.stats.netChars).toBe(0);
  });

  it('resets on demand (leaving the work)', () => {
    const { result } = renderHook(() => useSessionStats(true));
    act(() => result.current.report({ chapterId: 'c1', chapterNet: 10, chars: 110, reset: true }));
    act(() => result.current.reset());
    expect(result.current.stats).toMatchObject({ netChars: 0, effectiveMinutes: 0, chaptersOpened: 0, currentChapterChars: 0 });
  });
});
