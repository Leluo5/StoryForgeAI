import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  ReaderChapterSummary,
  ReaderFeedbackLink,
  ReaderFeedbackSummary
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { PlotChapterFeedback } from './plot-chapter-feedback';
import type { ReaderFeedbackClient, ReaderFeedbackEntrySource } from './reader-feedback-client';

const flags = vi.hoisted(() => ({ on: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'reader.feedback' ? flags.on : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const chapterA = '22222222-2222-4222-8222-222222222222';
const chapterB = '33333333-3333-4333-8333-333333333333';
const entryId = '44444444-4444-4444-8444-444444444444';
const now = '2026-12-02T08:00:00.000Z';

const row: ReaderChapterSummary = {
  chapter_id: chapterA,
  title: '第一章 风起',
  volume_title: '第一卷',
  order: 0,
  drop_rate: 12,
  retention: 80,
  abandon_rate: null,
  sentiment: -20,
  feedback_count: 1,
  entry_ids: [entryId]
};

const summary: ReaderFeedbackSummary = {
  chapters: [row],
  insights: { top_drop_chapter: { chapter_id: chapterA, value: 12 }, negative_runs: [], missing_chapters: [] }
};

const link: ReaderFeedbackLink = {
  id: '55555555-5555-4555-8555-555555555555',
  entry_id: entryId,
  start_chapter_id: chapterA,
  end_chapter_id: null,
  truncated: false,
  signal_kind: 'drop_rate',
  metric_value: 12,
  sample_size: null,
  note: '开篇信息量偏大',
  created_at: now,
  updated_at: now
};

const entrySource: ReaderFeedbackEntrySource = {
  list: vi.fn(async () => [{ id: entryId, title: '开篇追读下滑', excerpt: '' }])
};

function makeClient(overrides: Partial<ReaderFeedbackClient> = {}) {
  const create = vi.fn(async () => ({ link }));
  const client: ReaderFeedbackClient = {
    summary: vi.fn(async () => summary),
    list: vi.fn(async () => ({ links: [link] })),
    create,
    update: vi.fn(async () => ({ link })),
    remove: vi.fn(async () => ({ deleted: true })),
    ...overrides
  };
  return { client, create };
}

function renderChapter(client: ReaderFeedbackClient) {
  return render(
    <PlotChapterFeedback
      workId={workId}
      chapterId={chapterA}
      client={client}
      entrySource={entrySource}
      chapterTitle="第一章 风起"
    />
  );
}

describe('PlotChapterFeedback', () => {
  it('开关关闭时不渲染', () => {
    flags.on = false;
    const { client } = makeClient();
    const { container } = renderChapter(client);
    expect(container).toBeEmptyDOMElement();
    flags.on = true;
  });

  it('默认收起，展开后显示本章指标与关联条目', async () => {
    flags.on = true;
    const { client } = makeClient();
    renderChapter(client);

    expect(screen.queryByLabelText('本章反馈指标')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /本章反馈/ }));

    const metrics = await screen.findByLabelText('本章反馈指标');
    expect(within(metrics).getByText('12%')).toBeVisible();
    expect(within(metrics).getByText('80%')).toBeVisible();
    expect(within(metrics).getByText('-20')).toBeVisible();
    const list = screen.getByLabelText('本章关联反馈');
    expect(within(list).getByText('开篇追读下滑')).toBeVisible();
    expect(within(list).getByText('开篇信息量偏大')).toBeVisible();
  });

  it('快速新增单章反馈', async () => {
    flags.on = true;
    const { client, create } = makeClient();
    renderChapter(client);
    await userEvent.click(screen.getByRole('button', { name: /本章反馈/ }));

    await userEvent.selectOptions(await screen.findByLabelText('本章反馈条目'), entryId);
    await userEvent.selectOptions(screen.getByLabelText('本章反馈信号'), 'sentiment');
    await userEvent.type(screen.getByLabelText('本章反馈数值'), '-30');
    await userEvent.click(screen.getByRole('button', { name: '记录反馈' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(workId, {
        entry_id: entryId,
        start_chapter_id: chapterA,
        signal_kind: 'sentiment',
        metric_value: -30
      })
    );
  });

  it('后端开关关闭时静默隐藏', async () => {
    flags.on = true;
    const client = makeClient({
      summary: vi.fn(async () => {
        throw new ApiError(404, 'NOT_FOUND', 'disabled', { code: 'PLOT_READER_FEEDBACK_DISABLED' }, 'r1');
      })
    }).client;
    const { container } = renderChapter(client);
    await userEvent.click(screen.getByRole('button', { name: /本章反馈/ }));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
