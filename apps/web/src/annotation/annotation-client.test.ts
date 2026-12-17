import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnotationRef, ChapterAnnotationsResponse } from '@storyforge/contracts';
import {
  createKnowledgeCitation,
  detachKnowledgeCitation,
  fetchChapterAnnotations,
  rebindKnowledgeCitation
} from './annotation-client';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const paragraphPid = '33333333-3333-4333-8333-333333333333';
const entryId = '44444444-4444-4444-8444-444444444444';
const citationId = '55555555-5555-4555-8555-555555555555';
const now = '2026-12-17T10:00:00Z';

function annotation(): AnnotationRef {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    kind: 'comment',
    chapter_id: chapterId,
    anchor: { type: 'paragraph', pid: paragraphPid, excerpt: '林远推门而入' },
    source: {
      type: 'comment_thread',
      id: '77777777-7777-4777-8777-777777777777',
      label: '评论',
      status: 'open',
      jump: { surface: 'comment', id: '77777777-7777-4777-8777-777777777777' }
    },
    state: 'active',
    stale: false,
    priority: 'P0',
    form: 'inline',
    updated_at: now
  };
}

function citation() {
  return {
    id: citationId,
    work_id: workId,
    entry_id: entryId,
    entry_title: '林远人物设定',
    entry_type: 'setting',
    chapter_id: chapterId,
    paragraph_pid: paragraphPid,
    range_start: null,
    range_end: null,
    excerpt: '林远推门而入',
    citation_type: 'reference',
    status: 'active',
    created_at: now,
    updated_at: now
  };
}

interface Captured {
  url: string;
  method: string;
  body?: unknown;
}

const calls: Captured[] = [];

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({ data, request_id: 'req-1' }), {
      status,
      headers: { 'Content-Type': 'application/json' }
    })
  );
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = String(input);
  calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
  if (init.method === 'DELETE') return respond({ citation: { ...citation(), status: 'detached' } });
  if (url.includes('/knowledge-citations/')) {
    return respond({ citation: { ...citation(), paragraph_pid: entryId }, created: false });
  }
  if (url.includes('/annotations')) {
    const response: ChapterAnnotationsResponse = {
      chapter_id: chapterId,
      chapter_version: 3,
      partial: false,
      truncated: false,
      annotations: [annotation()]
    };
    return respond(response);
  }
  if (url.includes('/knowledge-citations')) return respond({ citation: citation(), created: true }, 201);
  return respond({});
});

describe('annotationClient', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });

  it('reads chapter annotations and passes kinds/state filters as comma lists', async () => {
    const result = await fetchChapterAnnotations(workId, chapterId, {
      kinds: ['comment', 'knowledge_citation'],
      state: ['active', 'invalid'],
      includeResolved: false
    });
    expect(result.annotations).toHaveLength(1);
    expect(result.chapter_version).toBe(3);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=comment%2Cknowledge_citation&state=active%2Cinvalid&includeResolved=false`,
      method: 'GET'
    });
  });

  it('omits the query string when no filter is given', async () => {
    await fetchChapterAnnotations(workId, chapterId);
    expect(calls[0]?.url).toBe(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`);
  });

  it('creates a citation with POST and a parsed body', async () => {
    const result = await createKnowledgeCitation(workId, chapterId, {
      entry_id: entryId,
      paragraph_pid: paragraphPid,
      excerpt: '林远推门而入'
    });
    expect(result.created).toBe(true);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`,
      method: 'POST',
      body: { entry_id: entryId, paragraph_pid: paragraphPid, excerpt: '林远推门而入', citation_type: 'reference' }
    });
  });

  it('detaches a citation with DELETE', async () => {
    const result = await detachKnowledgeCitation(workId, citationId);
    expect(result.citation.status).toBe('detached');
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/knowledge-citations/${citationId}`,
      method: 'DELETE'
    });
  });

  it('rebinds a citation to a paragraph with POST', async () => {
    await rebindKnowledgeCitation(workId, citationId, {
      paragraph_pid: paragraphPid,
      range_start: 0,
      range_end: 4,
      excerpt: '林远'
    });
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/knowledge-citations/${citationId}/rebind`,
      method: 'POST',
      body: { paragraph_pid: paragraphPid, range_start: 0, range_end: 4, excerpt: '林远' }
    });
  });
});
