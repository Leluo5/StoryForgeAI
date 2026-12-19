import { beforeEach, describe, expect, it } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import {
  findParagraphByIndex,
  formatRelativeTime,
  getLatestResumePoint,
  getResumePoint,
  locateParagraph,
  readResumePoints,
  removeResumePoint,
  resetResumeForTest,
  RESUME_MAX_CHAPTERS,
  saveResumePoint
} from './resume-position';

const WORK = 'work-resume';
const doc = parseDocument({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '雨夜' }] },
    { type: 'paragraph', attrs: { pid: '22222222-2222-4222-8222-222222222222' }, content: [{ type: 'text', text: '林墨走进客栈。' }] }
  ]
});

beforeEach(() => resetResumeForTest(WORK));

describe('resume position store (local)', () => {
  it('saves, reads and removes a chapter resume point', () => {
    saveResumePoint({
      work_id: WORK, chapter_id: 'chapter-1', pid: 'p1', offset: 3,
      paragraph_index: 0, scroll_top: 120, percent: 42, updated_at: 1000
    });
    expect(getResumePoint(WORK, 'chapter-1')).toMatchObject({ pid: 'p1', offset: 3, percent: 42 });
    expect(getLatestResumePoint(WORK)?.chapter_id).toBe('chapter-1');
    removeResumePoint(WORK, 'chapter-1');
    expect(getResumePoint(WORK, 'chapter-1')).toBeUndefined();
  });

  it('keeps only the latest 50 chapters and evicts the oldest', () => {
    for (let index = 0; index < RESUME_MAX_CHAPTERS + 3; index += 1) {
      saveResumePoint({
        work_id: WORK, chapter_id: `chapter-${index}`, pid: null, offset: 0,
        paragraph_index: 0, scroll_top: 0, percent: 0, updated_at: 1000 + index
      });
    }
    const points = readResumePoints(WORK);
    expect(points).toHaveLength(RESUME_MAX_CHAPTERS);
    expect(points[0]?.chapter_id).toBe(`chapter-${RESUME_MAX_CHAPTERS + 2}`);
    expect(points.some((point) => point.chapter_id === 'chapter-0')).toBe(false);
  });

  it('replaces the same chapter instead of duplicating it', () => {
    saveResumePoint({ work_id: WORK, chapter_id: 'c1', pid: null, offset: 0, paragraph_index: 0, scroll_top: 0, percent: 0 });
    saveResumePoint({ work_id: WORK, chapter_id: 'c1', pid: 'p1', offset: 4, paragraph_index: 0, scroll_top: 80, percent: 20 });
    expect(readResumePoints(WORK)).toHaveLength(1);
    expect(getResumePoint(WORK, 'c1')?.offset).toBe(4);
  });
});

describe('locateParagraph', () => {
  it('returns pid, paragraph-relative offset and paragraph index', () => {
    const headingEnd = 1 + '雨夜'.length;
    expect(locateParagraph(doc, headingEnd - 1)).toMatchObject({
      pid: '11111111-1111-4111-8111-111111111111',
      offset: 1,
      paragraphIndex: 0
    });
    const paragraphStart = doc.child(0).nodeSize + 1;
    expect(locateParagraph(doc, paragraphStart + 2)).toMatchObject({
      pid: '22222222-2222-4222-8222-222222222222',
      offset: 2,
      paragraphIndex: 1
    });
    expect(findParagraphByIndex(doc, 1)).toBe(paragraphStart);
  });
});

describe('formatRelativeTime', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  it('formats minutes, hours and days', () => {
    expect(formatRelativeTime(now - 20_000, now)).toBe('刚刚');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(formatRelativeTime(now - 2 * 3_600_000, now)).toBe('2 小时前');
    expect(formatRelativeTime(now - 3 * 86_400_000, now)).toBe('3 天前');
  });
});
