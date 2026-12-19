import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResumeWriteCard } from './resume-write-card';
import { resetResumeForTest, saveResumePoint } from './resume-position';

const WORK = 'work-resume-card';
const chapters = [
  { id: 'c1', title: '第一章 雨夜' },
  { id: 'c2', title: '第二章 旧信' }
];

beforeEach(() => resetResumeForTest(WORK));

describe('ResumeWriteCard (W3 6a)', () => {
  it('renders the latest chapter, progress and relative time, then resumes it', async () => {
    saveResumePoint({
      work_id: WORK, chapter_id: 'c2', pid: 'p2', offset: 8,
      paragraph_index: 1, scroll_top: 200, percent: 62, updated_at: Date.now() - 2 * 3_600_000
    });
    const onResume = vi.fn();
    render(<ResumeWriteCard workId={WORK} chapters={chapters} onResume={onResume} />);
    expect(screen.getByText('继续写')).toBeInTheDocument();
    expect(screen.getByText('第 2 章 · 第二章 旧信')).toBeInTheDocument();
    expect(screen.getByText('62% · 2 小时前')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button'));
    expect(onResume).toHaveBeenCalledWith(expect.objectContaining({ chapter_id: 'c2', offset: 8 }));
  });

  it('renders nothing without a resume record', () => {
    const { container } = render(<ResumeWriteCard workId={WORK} chapters={chapters} onResume={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
