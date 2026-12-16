import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotFact, PlotFactEvent } from '@storyforge/contracts';
import { PlotChapterFacts, type FactCharacterSource } from './plot-chapter-facts';
import type { PlotFactsClient } from './plot-facts-client';

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => key === 'plot.infoGap'
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const factId = '33333333-3333-4333-8333-333333333333';
const characterId = '66666666-6666-4666-8666-666666666666';
const now = new Date().toISOString();

const fact: PlotFact = {
  id: factId,
  title: '林远的父亲是反派',
  summary: '',
  planned_reveal_chapter_id: null,
  status: 'active',
  created_at: now,
  updated_at: now
};

const event: PlotFactEvent = {
  id: '77777777-7777-4777-8777-777777777777',
  fact_id: factId,
  chapter_id: chapterId,
  character_id: characterId,
  event_type: 'character_learn',
  note: '',
  created_at: now
};

const characterSource: FactCharacterSource = {
  list: vi.fn(async () => [{ id: characterId, name: '林远' }])
};

function makeClient(events: PlotFactEvent[] = [event]) {
  const addEvent = vi.fn(async () => ({ event }));
  const removeEvent = vi.fn(async () => ({ deleted: true }));
  const client = {
    listFacts: vi.fn(async () => ({ facts: [fact] })),
    listChapterEvents: vi.fn(async () => ({ events })),
    addEvent,
    removeEvent
  } as unknown as PlotFactsClient;
  return { client, addEvent, removeEvent };
}

function renderPanel(events: PlotFactEvent[] = [event]) {
  const mocks = makeClient(events);
  render(
    <PlotChapterFacts
      workId={workId}
      chapterId={chapterId}
      client={mocks.client}
      characterSource={characterSource}
      chapterTitle="第一章 风起"
    />
  );
  return mocks;
}

describe('PlotChapterFacts', () => {
  it('stays collapsed by default and loads nothing until expanded', async () => {
    const { client } = renderPanel();
    expect(screen.getByRole('button', { name: /本章信息差/ })).toHaveAttribute('aria-expanded', 'false');
    expect(client.listChapterEvents).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /本章信息差/ }));
    await waitFor(() => expect(client.listChapterEvents).toHaveBeenCalledWith(workId, chapterId));
  });

  it('lists this chapter events with fact and character names', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: /本章信息差/ }));
    const list = await screen.findByLabelText('本章知情事件');
    expect(within(list).getByText('林远的父亲是反派')).toBeVisible();
    expect(within(list).getByText('角色获知')).toBeVisible();
    expect(within(list).getByText('林远')).toBeVisible();
  });

  it('records a reader_learn event without a character', async () => {
    const { addEvent } = renderPanel([]);
    await userEvent.click(screen.getByRole('button', { name: /本章信息差/ }));
    await screen.findByLabelText('本章信息差');
    await userEvent.selectOptions(screen.getByLabelText('事实'), factId);
    await userEvent.click(screen.getByRole('button', { name: '记录事件' }));
    await waitFor(() =>
      expect(addEvent).toHaveBeenCalledWith(workId, factId, {
        chapter_id: chapterId,
        event_type: 'reader_learn'
      })
    );
  });

  it('requires a character for character events and sends it', async () => {
    const { addEvent } = renderPanel([]);
    await userEvent.click(screen.getByRole('button', { name: /本章信息差/ }));
    await screen.findByLabelText('本章信息差');
    await userEvent.selectOptions(screen.getByLabelText('事实'), factId);
    await userEvent.selectOptions(screen.getByLabelText('事件'), 'character_use');

    await userEvent.click(screen.getByRole('button', { name: '记录事件' }));
    await waitFor(() => expect(screen.getByText('该事件必须选择角色')).toBeInTheDocument());
    expect(addEvent).not.toHaveBeenCalled();

    await userEvent.selectOptions(screen.getByLabelText('角色'), characterId);
    await userEvent.click(screen.getByRole('button', { name: '记录事件' }));
    await waitFor(() =>
      expect(addEvent).toHaveBeenCalledWith(workId, factId, {
        chapter_id: chapterId,
        event_type: 'character_use',
        character_id: characterId
      })
    );
  });

  it('deletes a chapter event', async () => {
    const { removeEvent } = renderPanel();
    await userEvent.click(screen.getByRole('button', { name: /本章信息差/ }));
    const list = await screen.findByLabelText('本章知情事件');
    await userEvent.click(within(list).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(removeEvent).toHaveBeenCalledWith(workId, factId, event.id));
  });
});
