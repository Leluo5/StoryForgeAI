import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotFact, PlotFactEvent, PlotFactOverview } from '@storyforge/contracts';
import { PlotFactsPanel } from './plot-facts-panel';
import type { PlotFactsClient } from './plot-facts-client';

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => key === 'plot.infoGap'
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const chapterA = '22222222-2222-4222-8222-222222222222';
const chapterB = '55555555-5555-4555-8555-555555555555';
const factId = '33333333-3333-4333-8333-333333333333';
const characterId = '66666666-6666-4666-8666-666666666666';
const now = new Date().toISOString();

const chapters = [
  { id: chapterA, title: '第一章 风起', volumeTitle: '第一卷' },
  { id: chapterB, title: '第二章 回收', volumeTitle: '第一卷' }
];

function fact(overrides: Partial<PlotFact> = {}): PlotFact {
  return {
    id: factId,
    title: '林远的父亲是反派',
    summary: '读者第 2 章获知',
    planned_reveal_chapter_id: chapterB,
    status: 'active',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

const event: PlotFactEvent = {
  id: '77777777-7777-4777-8777-777777777777',
  fact_id: factId,
  chapter_id: chapterA,
  character_id: null,
  event_type: 'reader_learn',
  note: '',
  created_at: now
};

const overview: PlotFactOverview = {
  fact_id: factId,
  reader_learn_chapter_id: chapterB,
  known_character_ids: [characterId],
  issue_codes: ['F-01']
};

interface Mocks {
  client: PlotFactsClient;
  listFacts: ReturnType<typeof vi.fn>;
  archiveFact: ReturnType<typeof vi.fn>;
  removeEvent: ReturnType<typeof vi.fn>;
}

function makeMocks(facts: PlotFact[] = [fact()]): Mocks {
  const listFacts = vi.fn(async () => ({ facts }));
  const archiveFact = vi.fn(async () => ({ archived: true }));
  const removeEvent = vi.fn(async () => ({ deleted: true }));
  const client = {
    listFacts,
    overview: vi.fn(async () => ({ overview: [overview] })),
    checkup: vi.fn(async () => ({
      issues: [
        {
          code: 'F-01',
          severity: 'error' as const,
          fact_id: factId,
          chapter_id: chapterA,
          character_id: characterId,
          knowledge_state: 'unaware' as const,
          message: '林远在第 1 章使用了未知事实'
        }
      ],
      summary: { total: 1, errors: 1, warnings: 0, infos: 0 }
    })),
    listEvents: vi.fn(async () => ({ events: [event] })),
    getMatrix: vi.fn(async () => ({
      matrix: [
        {
          fact_id: factId,
          chapter_id: chapterB,
          reader_knows: true,
          characters: [{ character_id: characterId, name: '林远', state: 'unaware' as const }]
        }
      ]
    })),
    archiveFact,
    createFact: vi.fn(async () => ({ fact: fact() })),
    removeEvent,
    getFact: vi.fn(async () => ({ fact: fact() })),
    patchFact: vi.fn(async () => ({ fact: fact() })),
    listChapterEvents: vi.fn(async () => ({ events: [event] })),
    addEvent: vi.fn(async () => ({ event }))
  } as unknown as PlotFactsClient;
  return { client, listFacts, archiveFact, removeEvent };
}

function renderPanel(facts: PlotFact[] = [fact()], onOpenChapter = vi.fn()) {
  const mocks = makeMocks(facts);
  render(
    <PlotFactsPanel
      workId={workId}
      client={mocks.client}
      chapters={chapters}
      currentChapterId={chapterA}
      onOpenChapter={onOpenChapter}
    />
  );
  return { mocks, onOpenChapter };
}

describe('PlotFactsPanel', () => {
  it('renders the fact ledger with reader / character summary from overview', async () => {
    const { mocks } = renderPanel();
    const list = await screen.findByLabelText('事实列表');
    expect(within(list).getByText('林远的父亲是反派')).toBeVisible();
    expect(within(list).getByText(/读者已知/)).toBeVisible();
    expect(within(list).getByText(/知情角色 1/)).toBeVisible();
    expect(within(list).getByText(/计划「第二章 回收」/)).toBeVisible();
    expect(mocks.listFacts).toHaveBeenCalledWith(workId, undefined);
  });

  it('shows checkup summary and jumps to the flagged chapter', async () => {
    const { onOpenChapter } = renderPanel();
    await waitFor(() => expect(screen.getByText('错误 1')).toBeInTheDocument());
    expect(screen.getByText(/角色使用未知事实/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '跳章' }));
    expect(onOpenChapter).toHaveBeenCalledWith(chapterA);
  });

  it('opens the fact detail with timeline and matrix for the current chapter', async () => {
    renderPanel();
    const list = await screen.findByLabelText('事实列表');
    await userEvent.click(within(list).getByText('林远的父亲是反派'));
    const detail = await screen.findByLabelText('事实详情');
    expect(within(detail).getByLabelText('事件时间轴')).toBeVisible();
    await waitFor(() => expect(within(detail).getByLabelText('知情矩阵')).toBeVisible());
    expect(within(detail).getByText('林远')).toBeVisible();
    expect(within(detail).getByText('不知道')).toBeVisible();
  });

  it('renders the map view with planned-reveal and reader-learn markers', async () => {
    renderPanel();
    await screen.findByLabelText('事实列表');
    await userEvent.click(screen.getByRole('button', { name: '地图' }));
    const map = await screen.findByLabelText('信息差地图');
    expect(within(map).getAllByRole('columnheader').length).toBeGreaterThan(1);
    expect(within(map).getByText('第一章 风起')).toBeVisible();
    // 第 2 章既是计划揭示章、也是读者获知章：显示 ◇ 与「知」标记
    expect(within(map).getAllByText('◇').length).toBe(1);
    expect(within(map).getAllByLabelText('读者在此章获知').length).toBe(1);
  });

  it('archives the selected fact', async () => {
    const { mocks } = renderPanel();
    const list = await screen.findByLabelText('事实列表');
    await userEvent.click(within(list).getByText('林远的父亲是反派'));
    await screen.findByLabelText('事实详情');
    await userEvent.click(screen.getByRole('button', { name: '归档事实' }));
    await waitFor(() => expect(mocks.archiveFact).toHaveBeenCalledWith(workId, factId));
  });

  it('reloads the ledger when the status filter changes', async () => {
    const { mocks } = renderPanel();
    await screen.findByLabelText('事实列表');
    await userEvent.selectOptions(screen.getByLabelText('状态'), '已归档');
    await waitFor(() => expect(mocks.listFacts).toHaveBeenCalledWith(workId, { status: 'archived' }));
  });
});
