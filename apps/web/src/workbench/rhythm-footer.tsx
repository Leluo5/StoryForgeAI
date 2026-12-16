import { useEffect, useState } from 'react';
import { computeRhythm, formatFocusDuration, formatTargetProgress } from './writing-rhythm';

// W19 T07 · 底栏写作节奏（工作台强化设计 §六）
// 只展示本地统计，不进右栏、不采集正文；关闭开关时不渲染本组件。
// 专注时长按组件挂载起点每 30 秒自刷新，避免整页定时重渲染。
interface Props {
  baselineWords: number;
  currentWords: number;
  focusStartedAt: number;
  pendingRevisions: number;
  wordTarget: number;
}

export function RhythmFooter({ baselineWords, currentWords, focusStartedAt, pendingRevisions, wordTarget }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const rhythm = computeRhythm({
    baselineWords,
    currentWords,
    focusMs: Math.max(0, now - focusStartedAt),
    pendingRevisions,
    wordTarget
  });
  return <footer className="workbench-footer" aria-label="写作节奏">
    <span>本次 {rhythm.sessionWords} 字</span>
    <span>专注 {formatFocusDuration(rhythm.focusMs)}</span>
    <span>修订密度 {rhythm.revisionDensity}/千字</span>
    <span>目标 {formatTargetProgress(rhythm)}</span>
  </footer>;
}
