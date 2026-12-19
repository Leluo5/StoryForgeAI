import { useEffect, useState } from 'react';
import {
  getLatestResumePoint,
  formatRelativeTime,
  RESUME_EVENT,
  type ResumePoint
} from './resume-position';
import './resume-position.css';

// W3 · 6a「继续写」卡片：左栏章节页签顶部，仅在有记录时渲染。
// 展示「第 N 章 · 62% · 2 小时前」；点击回到上次段落与滚动位置。

export interface ResumeWriteCardProps {
  workId: string;
  chapters: readonly { id: string; title: string }[];
  onResume(point: ResumePoint): void;
}

export function ResumeWriteCard({ workId, chapters, onResume }: ResumeWriteCardProps) {
  const [point, setPoint] = useState<ResumePoint | undefined>(() => getLatestResumePoint(workId));

  useEffect(() => {
    setPoint(getLatestResumePoint(workId));
    const refresh = (event: Event): void => {
      const detail = (event as CustomEvent<{ workId?: string }>).detail;
      if (detail?.workId && detail.workId !== workId) return;
      setPoint(getLatestResumePoint(workId));
    };
    window.addEventListener(RESUME_EVENT, refresh);
    return () => window.removeEventListener(RESUME_EVENT, refresh);
  }, [workId]);

  if (!point) return null;
  const index = chapters.findIndex((chapter) => chapter.id === point.chapter_id);
  const chapter = index >= 0 ? chapters[index] : undefined;
  if (!chapter) return null;

  return (
    <button type="button" className="resume-write-card" onClick={() => onResume(point)}>
      <span className="resume-write-card__label">继续写</span>
      <span className="resume-write-card__title">第 {index + 1} 章 · {chapter.title}</span>
      <span className="resume-write-card__meta">{Math.round(point.percent)}% · {formatRelativeTime(point.updated_at)}</span>
    </button>
  );
}
