import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  ReaderChapterSummary,
  ReaderFeedbackLink,
  ReaderFeedbackSummary
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { ReaderFeedbackPanel } from './reader-feedback-panel';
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
const chapterC = '44444444-4444-4444-8444-444444444444';
const entryA = '55555555-5555-4555-8555-555555555555';
const entryB = '66666666-6666-4666-8666-666666666666';
const now = '2026-12-02T08:00:00.000Z';

const chapters = [
  { id: chapterA, title: '第一章 风起', volumeTitle: '第一卷' },
  { id: chapterB, title: '第二章 回收', volumeTitle: '第一卷' },
  { id: chapterC, title: '第三章 断点', volumeTitle: '第一卷' }
];

const rows: ReaderChapterSummary[] = [
  {
    chapter_id: chapterA,
    title: '第一章 风起',
    volume_title: '第一卷',
    order: 0,
    drop_rate: 25,
    retention: null,
    abandon_rate: null,
    sentiment: null,
    feedback_count: 1,
    entry_ids: [entryA]
  },
  {
    chapter_id: chapterB,
    title: '第二章 回收',
    volume_title: '第一卷',
    order: 1,
    drop_rate: null,
    retention: null,
    abandon_rate: null,
    sentiment: -40,
    feedback_count: 2,
    entry_ids: [entryA, entryB]
  },
  {
    chapter_id: chapterC,
    title: '第三章 断点',
    volume_title: '第一卷',
    order: 2,
    drop_rate: null,
    retention: null,
    abandon_rate: null,
    sentiment: null,
    feedback_count: 0,
    entry_ids: []
  }
];

const summaryData: ReaderFeedbackSummary = {
  chapters: rows,
  insights: {
    top_drop_chapter: { chapter_id: chapterA, value: 25 },
    negative_runs: [{ start_chapter_id: chapterA, end_chapter_id: chapterC, length: 3 }],
    missing_chapters: [chapterC]
  }
};

function link(overrides: Partial<ReaderFeedbackLink> = {}): ReaderFeedbackLink {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    entry_id: entryA,
    start_chapter_id: chapterA,
    end_chapter_id: chapterB,
    truncated: false,
    signal_kind: 'drop_rate',
    metric_value: 25,
    sample_size: null,
    note: '节奏拖沓',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

const links: ReaderFeedbackLink[] = [
  link(),
  link({
    id: '88888888-8888-4888-8888-888888888888',
    entry_id: entryB,
    start_chapter_id: chapterB,
    end_chapter_id: null,
    signal_kind: 'sentiment',
    metric_value: -40,
    note: ''
  }),
  link({
    id: '99999999-9999-4999-8999-999999999999',
    start_chapter_id: chapterA,
    end_chapter_id: null,
    truncated: true,
    signal_kind: 'retention',
    metric_value: 60
  })
];

const entries = [
  { id: entryA, title: '前三章追读下滑', excerpt: '第 1 章跳出率偏高' },
  { id: entryB, title: '评论区情绪汇总', excerpt: '主角动机被质疑' }
];

const entrySource: ReaderFeedbackEntrySource = {
  list: vi.fn(async () => entries)
};

function makeClient(overrides: Partial<ReaderFeedbackClient> = {}) {
  const create = vi.fn(async () => ({ link: link({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }) }));
  const update = vi.fn(async () => ({ link: link({ truncated: false }) }));
  const remove = vi.fn(async () => ({ deleted: true }));
  const client: ReaderFeedbackClient = {
    summary: vi.fn(async () => summaryData),
    list: vi.fn(async () => ({ links })),
    create,
    update,
    remove,
    ...overrides
  };
  return { client, create, update, remove };
}

function renderPanel(client: ReaderFeedbackClient) {
  const utils = render(
    <ReaderFeedbackPanel
      workId={workId}
      client={client}
      entrySource={entrySource}
      chapters={chapters}
      currentChapterId={chapterB}
    />
  );
  return utils;
}

describe('ReaderFeedbackPanel', () => {
  it('渲染洞察卡片与按章汇总', async () => {
    flags.on = true;
    const { client } = makeClient();
    renderPanel(client);

    const insights = await screen.findByLabelText('反馈洞察');
    expect(within(insights).getByText('第一章 风起 · 25%')).toBeVisible();
    expect(within(insights).getByText('第一章 风起 → 第三章 断点（3 章）')).toBeVisible();
    expect(within(insights).getByText('1 章：第三章 断点')).toBeVisible();

    const table = screen.getByLabelText('按章反馈汇总');
    const row = within(table).getByRole('button', { name: '第一章 风起' }).closest('tr')!;
    expect(within(row).getByText('25%')).toBeVisible();
    expect(within(row).getByText('1')).toBeVisible();
    const second = within(table).getByRole('button', { name: '第二章 回收' }).closest('tr')!;
    expect(within(second).getByText('-40')).toBeVisible();
    expect(second.className).toContain('is-negative');
  });

  it('点章节展开关联反馈并删除', async () => {
    flags.on = true;
    const { client, remove } = makeClient();
    renderPanel(client);
    await screen.findByLabelText('按章反馈汇总');

    await userEvent.click(screen.getByRole('button', { name: '第一章 风起' }));
    const detail = await screen.findByLabelText('章节反馈详情');
    expect(within(detail).getByText('前三章追读下滑')).toBeVisible();
    expect(within(detail).getByText('节奏拖沓')).toBeVisible();

    await userEvent.click(within(detail).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(workId, links[0]!.id));
  });

  it('关联反馈：选择条目、区间与数值后提交', async () => {
    flags.on = true;
    const { client, create } = makeClient();
    renderPanel(client);
    await screen.findByLabelText('按章反馈汇总');

    await userEvent.click(screen.getByRole('button', { name: '关联反馈' }));
    await userEvent.selectOptions(screen.getByLabelText('反馈条目'), entryA);
    await userEvent.selectOptions(screen.getByLabelText('关联起始章'), chapterA);
    await userEvent.selectOptions(screen.getByLabelText('关联结束章'), chapterB);
    await userEvent.type(screen.getByLabelText('数值'), '12.5');
    await userEvent.click(screen.getByRole('button', { name: '保存关联' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(workId, {
        entry_id: entryA,
        start_chapter_id: chapterA,
        end_chapter_id: chapterB,
        signal_kind: 'drop_rate',
        metric_value: 12.5
      })
    );
  });

  it('纯备注信号隐藏数值输入且提交不带 metric_value', async () => {
    flags.on = true;
    const { client, create } = makeClient();
    renderPanel(client);
    await screen.findByLabelText('按章反馈汇总');

    await userEvent.click(screen.getByRole('button', { name: '关联反馈' }));
    await userEvent.selectOptions(screen.getByLabelText('信号类型'), 'note');
    expect(screen.queryByLabelText('数值')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('反馈条目'), entryB);
    await userEvent.selectOptions(screen.getByLabelText('关联起始章'), chapterB);
    await userEvent.click(screen.getByRole('button', { name: '保存关联' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(workId, {
        entry_id: entryB,
        start_chapter_id: chapterB,
        signal_kind: 'note'
      })
    );
  });

  it('重复区间 409 显示业务错误文案', async () => {
    flags.on = true;
    const create = vi.fn(async () => {
      throw new ApiError(409, 'CONFLICT', 'duplicate', { code: 'READER_FEEDBACK_LINK_DUPLICATE' }, 'r1');
    });
    const { client } = makeClient({ create });
    renderPanel(client);
    await screen.findByLabelText('按章反馈汇总');

    await userEvent.click(screen.getByRole('button', { name: '关联反馈' }));
    await userEvent.selectOptions(screen.getByLabelText('反馈条目'), entryA);
    await userEvent.selectOptions(screen.getByLabelText('关联起始章'), chapterA);
    await userEvent.type(screen.getByLabelText('数值'), '10');
    await userEvent.click(screen.getByRole('button', { name: '保存关联' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('同一区间与信号已存在关联');
  });

  it('失效区间可重新选择结束章恢复', async () => {
    flags.on = true;
    const { client, update } = makeClient();
    renderPanel(client);
    const section = await screen.findByLabelText('失效反馈区间');
    await userEvent.selectOptions(
      within(section).getByLabelText(`重新选择结束章 ${links[2]!.id}`),
      chapterB
    );
    await userEvent.click(within(section).getByRole('button', { name: '重新确认' }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(workId, links[2]!.id, {
        end_chapter_id: chapterB,
        truncated: false
      })
    );
  });

  it('开关关闭时不渲染', () => {
    flags.on = false;
    const { client } = makeClient();
    const { container } = renderPanel(client);
    expect(container).toBeEmptyDOMElement();
    flags.on = true;
  });
});
