import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plotFactsClient } from './plot-facts-client';

const workId = '11111111-1111-4111-8111-111111111111';
const factId = '33333333-3333-4333-8333-333333333333';
const chapterId = '22222222-2222-4222-8222-222222222222';
const eventId = '44444444-4444-4444-8444-444444444444';
const characterId = '55555555-5555-4555-8555-555555555555';
const now = new Date().toISOString();

interface Captured { url: string; method: string; body?: unknown }

const calls: Captured[] = [];

const fact = {
  id: factId,
  title: '林远的父亲是反派',
  summary: '',
  planned_reveal_chapter_id: chapterId,
  status: 'active',
  created_at: now,
  updated_at: now
};

const event = {
  id: eventId,
  fact_id: factId,
  chapter_id: chapterId,
  character_id: null,
  event_type: 'reader_learn',
  note: '',
  created_at: now
};

const matrix = {
  fact_id: factId,
  chapter_id: chapterId,
  reader_knows: true,
  characters: [{ character_id: characterId, name: '林远', state: 'unaware' }]
};

const overview = {
  fact_id: factId,
  reader_learn_chapter_id: chapterId,
  known_character_ids: [characterId],
  issue_codes: ['F-01']
};

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify({ data, request_id: 'req-1' }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  }));
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = String(input);
  calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
  if (url.includes('/overview')) return respond({ overview: [overview] });
  if (url.includes('/checkup')) return respond({ issues: [], summary: { total: 0, errors: 0, warnings: 0, infos: 0 } });
  if (url.includes('/matrix')) return respond({ matrix: [matrix] });
  if (url.includes('/events?')) return respond({ events: [event] });
  if (url.includes('/events')) {
    if (init.method === 'POST') return respond({ event }, 201);
    if (init.method === 'DELETE') return respond({ deleted: true });
    return respond({ events: [event] });
  }
  if (init.method === 'POST') return respond({ fact }, 201);
  if (init.method === 'PATCH') return respond({ fact: { ...fact, status: 'archived' } });
  if (init.method === 'DELETE') return respond({ archived: true });
  return respond({ facts: [fact] });
});

describe('plotFactsClient', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });

  it('lists facts and appends status / q filters', async () => {
    const result = await plotFactsClient.listFacts(workId, { status: 'archived', q: '身世' });
    expect(result.facts).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toContain(`/api/v1/works/${workId}/plot-facts?`);
    expect(call.url).toContain('status=archived');
    expect(call.url).toContain('q=%E8%BA%AB%E4%B8%96');
  });

  it('creates and patches facts with validated bodies', async () => {
    await plotFactsClient.createFact(workId, { title: '身世', planned_reveal_chapter_id: chapterId });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({ title: '身世', planned_reveal_chapter_id: chapterId });

    await plotFactsClient.patchFact(workId, factId, { status: 'archived' });
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.body).toEqual({ status: 'archived' });
  });

  it('fetches chapter events through the static /events path', async () => {
    const result = await plotFactsClient.listChapterEvents(workId, chapterId);
    expect(result.events).toHaveLength(1);
    expect(calls[0]!.url).toBe(`/api/v1/works/${workId}/plot-facts/events?chapter_id=${chapterId}`);
  });

  it('appends events and omits character for reader_learn', async () => {
    await plotFactsClient.addEvent(workId, factId, { chapter_id: chapterId, event_type: 'reader_learn' });
    expect(calls[0]!.url).toBe(`/api/v1/works/${workId}/plot-facts/${factId}/events`);
    expect(calls[0]!.body).toEqual({ chapter_id: chapterId, event_type: 'reader_learn' });

    await plotFactsClient.addEvent(workId, factId, {
      chapter_id: chapterId,
      event_type: 'character_learn',
      character_id: characterId
    });
    expect(calls[1]!.body).toEqual({
      chapter_id: chapterId,
      event_type: 'character_learn',
      character_id: characterId
    });
  });

  it('parses matrix, overview and checkup payloads', async () => {
    const matrixResult = await plotFactsClient.getMatrix(workId, chapterId);
    expect(matrixResult.matrix[0]!.characters[0]!.state).toBe('unaware');
    expect(calls[0]!.url).toBe(`/api/v1/works/${workId}/plot-facts/matrix?chapter_id=${chapterId}`);

    const overviewResult = await plotFactsClient.overview(workId);
    expect(overviewResult.overview[0]!.issue_codes).toEqual(['F-01']);

    const checkup = await plotFactsClient.checkup(workId, factId);
    expect(checkup.summary.total).toBe(0);
    expect(calls[2]!.url).toBe(`/api/v1/works/${workId}/plot-facts/checkup?fact_id=${factId}`);
  });

  it('archives facts and deletes events with DELETE', async () => {
    await plotFactsClient.archiveFact(workId, factId);
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.url).toBe(`/api/v1/works/${workId}/plot-facts/${factId}`);

    const removed = await plotFactsClient.removeEvent(workId, factId, eventId);
    expect(removed.deleted).toBe(true);
    expect(calls[1]!.url).toBe(`/api/v1/works/${workId}/plot-facts/${factId}/events/${eventId}`);
  });
});
