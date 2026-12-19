import { useCallback, useEffect, useRef, useState } from 'react';

// ───────────────────────────── W3 · 6b 会话统计 ─────────────────────────────
// 真源：产品方案 §7.2。
// - 净增字：只累计正向增量，删除不降低；跨章节累计，离开作品清零。
// - 有效写作时长：页面可见且 5 分钟内有输入才计入；空闲超过 5 分钟暂停，切回续计。
// - 切换章节不清零；不做排行榜/社交/跨作品对比。

export const SESSION_ACTIVE_WINDOW_MS = 5 * 60_000;
export const SESSION_TICK_MS = 30_000;

export interface SessionStats {
  /** 本次开始时间（毫秒时间戳） */
  startedAt: number;
  /** 本次净增字（跨章节） */
  netChars: number;
  /** 有效写作分钟数 */
  effectiveMinutes: number;
  /** 本次打开过的章节数 */
  chaptersOpened: number;
  /** 当前章字数 */
  currentChapterChars: number;
}

interface ChapterAccum {
  /** 已结算的历史净增（重开章节时保留） */
  base: number;
  /** 本次挂载内的峰值 */
  peak: number;
}

export interface SessionCountReport {
  chapterId: string;
  /** 本章本次挂载的净增（useCharacterCount 的 todayChars） */
  chapterNet: number;
  chars: number;
  /** EditorPane 挂载时发一次，表示该章重新开始累计 */
  reset?: boolean;
}

export interface SessionStatsApi {
  stats: SessionStats;
  report(report: SessionCountReport): void;
  reset(): void;
}

function computeMinutes(activeMs: number): number {
  return Math.floor(activeMs / 60_000);
}

export function useSessionStats(enabled: boolean): SessionStatsApi {
  const [netChars, setNetChars] = useState(0);
  const [effectiveMinutes, setEffectiveMinutes] = useState(0);
  const [chaptersOpened, setChaptersOpened] = useState(0);
  const [currentChapterChars, setCurrentChapterChars] = useState(0);
  const startedAtRef = useRef(Date.now());
  const activeMsRef = useRef(0);
  const lastInputAtRef = useRef<number | null>(null);
  const lastTickRef = useRef(Date.now());
  const accumRef = useRef(new Map<string, ChapterAccum>());
  const chaptersRef = useRef(new Set<string>());
  const lastCharsRef = useRef(0);

  const recompute = useCallback((): void => {
    let total = 0;
    for (const accum of accumRef.current.values()) total += accum.base + accum.peak;
    setNetChars(Math.max(0, total));
  }, []);

  const report = useCallback((input: SessionCountReport): void => {
    if (!enabled) return;
    chaptersRef.current.add(input.chapterId);
    setChaptersOpened(chaptersRef.current.size);
    const accum = accumRef.current.get(input.chapterId) ?? { base: 0, peak: 0 };
    if (input.reset) {
      accum.base += accum.peak;
      accum.peak = 0;
    }
    accum.peak = Math.max(accum.peak, Math.max(0, input.chapterNet));
    accumRef.current.set(input.chapterId, accum);
    if (input.chars !== lastCharsRef.current) lastInputAtRef.current = Date.now();
    lastCharsRef.current = input.chars;
    setCurrentChapterChars(input.chars);
    recompute();
  }, [enabled, recompute]);

  const reset = useCallback((): void => {
    startedAtRef.current = Date.now();
    activeMsRef.current = 0;
    lastInputAtRef.current = null;
    lastTickRef.current = Date.now();
    accumRef.current.clear();
    chaptersRef.current.clear();
    lastCharsRef.current = 0;
    setNetChars(0);
    setEffectiveMinutes(0);
    setChaptersOpened(0);
    setCurrentChapterChars(0);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = now - lastTickRef.current;
      lastTickRef.current = now;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const lastInput = lastInputAtRef.current;
      if (lastInput !== null && now - lastInput <= SESSION_ACTIVE_WINDOW_MS) {
        activeMsRef.current += elapsed;
        setEffectiveMinutes(computeMinutes(activeMsRef.current));
      }
    }, SESSION_TICK_MS);
    return () => clearInterval(timer);
  }, [enabled]);

  // 页面从隐藏切回时重置计时起点，避免把后台时间计入
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const onVisibility = (): void => { lastTickRef.current = Date.now(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [enabled]);

  return {
    stats: {
      startedAt: startedAtRef.current,
      netChars,
      effectiveMinutes,
      chaptersOpened,
      currentChapterChars
    },
    report,
    reset
  };
}
