import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSelectionTask, type StartSelectionTaskInput } from './use-selection-task';
import type { SelectionEvent } from './selection-events';

// 任务规划 DoD D18：断线重放与 candidate_id 去重。
// 这里注入 subscribe 直接回调事件，避免测试依赖真实 EventSource。

const request: StartSelectionTaskInput = {
  work_id: '3f2b6d1c-8c1e-4a5b-9d2f-1a2b3c4d5e6f',
  chapter_id: '11111111-2222-3333-4444-555555555555',
  mode: 'polish',
  from: 10,
  to: 60,
  selection_text: '被选中的原文',
  base_version: 4,
  candidates: 2,
  client_request_id: '99999999-8888-7777-6666-555555555555'
};

function makeCandidate(id: string, index = 0) {
  return {
    candidate_id: id,
    index,
    kind: 'replace' as const,
    text: `改写文本 ${index}`,
    from: 10,
    to: 60,
    finish_reason: 'stop' as const
  };
}

function streamHarness() {
  const emitted: SelectionEvent[] = [];
  const stateChanges: string[] = [];
  let since: number | undefined;
  const emit = (event: SelectionEvent) => {
    emitted.push(event);
    callbacks?.onEvent(event);
  };
  let callbacks: { onEvent: (event: SelectionEvent) => void; onStateChange?: (state: string) => void } | undefined;
  return {
    emitted,
    stateChanges,
    subscribe: vi.fn().mockImplementation((_taskId: string, options: { onEvent: (event: SelectionEvent) => void; onStateChange?: (state: string) => void; since?: number }) => {
      callbacks = options;
      since = options.since;
      return {
        close: vi.fn(),
        getState: () => 'open' as const
      };
    }),
    getSince: () => since,
    emit,
    setState: (state: string) => callbacks?.onStateChange?.(state)
  };
}

describe('useSelectionTask', () => {
  it('starts a task, streams candidates and exposes them in order', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });

    expect(result.current.phase).toBe('loading');
    expect(result.current.taskId).toBe('task-1');
    expect(result.current.baseVersion).toBe(4);

    await act(async () => {
      harness.emit({ seq: 1, type: 'running', payload: { stage: 'context' } });
      harness.emit({ seq: 2, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 3, type: 'candidate', payload: { candidate: makeCandidate('c-2', 1) } });
      harness.emit({ seq: 4, type: 'succeeded', payload: { candidates_count: 2, latency_ms: 1200 } });
    });

    expect(result.current.phase).toBe('loaded');
    expect(result.current.candidates.map((item) => item.candidate_id)).toEqual(['c-1', 'c-2']);
    expect(result.current.finished).toBe(true);
  });

  it('deduplicates candidates when the stream replays them', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });

    const frame: SelectionEvent = { seq: 2, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } };
    // 断线重连后服务端会重放同一 candidate 帧（after_seq 重放）
    await act(async () => {
      harness.emit(frame);
      harness.emit(frame);
      harness.emit({ seq: 3, type: 'candidate', payload: { candidate: makeCandidate('c-2', 1) } });
      harness.emit({ seq: 4, type: 'succeeded', payload: { candidates_count: 2, latency_ms: 900 } });
    });

    expect(result.current.candidates).toHaveLength(2);
    expect(result.current.candidates[0]?.candidate_id).toBe('c-1');
  });

  it('resumes the stream with an after_seq cursor', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });

    act(() => result.current.resume(2));
    expect(harness.getSince()).toBe(2);
  });

  it('reports failed events with code and message only', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({ createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }), subscribe: harness.subscribe })
    );
    await act(async () => {
      await result.current.start(request);
    });

    await act(async () => {
      harness.emit({ seq: 2, type: 'failed', payload: { code: 'rate_limited', message: '请求过于频繁', retryable: true } });
    });

    expect(result.current.phase).toBe('failed');
    expect(result.current.error).toMatchObject({ code: 'rate_limited', message: '请求过于频繁', retryable: true });
    expect(result.current.error).not.toHaveProperty('details');
  });

  it('marks an empty result as the empty phase', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({ createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }), subscribe: harness.subscribe })
    );
    await act(async () => {
      await result.current.start(request);
    });

    await act(async () => {
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 0, latency_ms: 300 } });
    });

    expect(result.current.phase).toBe('empty');
  });

  it('falls back to the HTTP snapshot when a finished task has no streamed candidates', async () => {
    const harness = streamHarness();
    const getTask = vi
      .fn()
      .mockResolvedValue({
        task_id: 'task-1',
        status: 'succeeded',
        chapter_id: request.chapter_id,
        base_version: 4,
        result_revision_set_id: null,
        candidates: [makeCandidate('c-1', 0)]
      });
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        getTask,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });

    await act(async () => {
      harness.emit({ seq: 1, type: 'snapshot', payload: { status: 'succeeded', event_seq: 1 } });
    });

    expect(getTask).toHaveBeenCalledWith('task-1');
    expect(result.current.candidates.map((item) => item.candidate_id)).toEqual(['c-1']);
  });

  it('advances base_version from the accept response, not from events', async () => {
    const harness = streamHarness();
    const acceptCandidate = vi.fn().mockResolvedValue({ revision_set_id: 'rs-1', chapter_version: 5 });
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        acceptCandidate,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });
    await act(async () => {
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    let accepted: { revisionSetId: string; chapterVersion: number } | null = null;
    await act(async () => {
      accepted = await result.current.accept('c-1', 'key-1');
    });

    expect(acceptCandidate).toHaveBeenCalledWith('task-1', 'c-1', 4, 'key-1');
    expect(accepted).toEqual({ revisionSetId: 'rs-1', chapterVersion: 5 });
    expect(result.current.baseVersion).toBe(5);
  });

  it('rejects without touching the document version', async () => {
    const harness = streamHarness();
    const rejectCandidate = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        rejectCandidate,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });
    await act(async () => {
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    await act(async () => {
      await expect(result.current.reject('c-1')).resolves.toBe(true);
    });

    expect(rejectCandidate).toHaveBeenCalledWith('task-1', 'c-1');
    expect(result.current.baseVersion).toBe(4);
  });

  it('maps a failed request into the failed phase', async () => {
    const harness = streamHarness();
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockRejectedValue(new Error('Request failed (409)')),
        subscribe: harness.subscribe
      })
    );

    await act(async () => {
      await expect(result.current.start(request)).resolves.toBeNull();
    });

    expect(result.current.phase).toBe('failed');
    expect(result.current.error?.code).toBe('request_failed');
    expect(harness.subscribe).not.toHaveBeenCalled();
  });

  it('blocks accepting while the task is still running (T26 gate)', async () => {
    const harness = streamHarness();
    const acceptCandidate = vi.fn().mockResolvedValue({ revision_set_id: 'rs-1', chapter_version: 5 });
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        acceptCandidate,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
    });

    let outcome: Awaited<ReturnType<typeof result.current.actions.accept>> | undefined;
    await act(async () => {
      outcome = await result.current.actions.accept('c-1');
    });

    expect(outcome).toMatchObject({ ok: false, code: 'task_running', retryable: true });
    expect(acceptCandidate).not.toHaveBeenCalled();
  });

  it('blocks accepting a readonly chapter before any request (T26 gate)', async () => {
    const harness = streamHarness();
    const acceptCandidate = vi.fn().mockResolvedValue({ revision_set_id: 'rs-1', chapter_version: 5 });
    const { result } = renderHook(() =>
      useSelectionTask(
        {
          createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
          acceptCandidate,
          subscribe: harness.subscribe
        },
        { readonly: true }
      )
    );
    await act(async () => {
      await result.current.start(request);
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    await act(async () => {
      await result.current.actions.accept('c-1');
    });

    expect(acceptCandidate).not.toHaveBeenCalled();
    expect(result.current.baseVersion).toBe(4);
  });

  it('rejects accepting when the document version moved on (409, T26 gate)', async () => {
    const harness = streamHarness();
    const acceptCandidate = vi.fn().mockResolvedValue({ revision_set_id: 'rs-1', chapter_version: 5 });
    const { result } = renderHook(() =>
      useSelectionTask(
        {
          createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
          acceptCandidate,
          subscribe: harness.subscribe
        },
        { documentVersion: 6 }
      )
    );
    await act(async () => {
      await result.current.start(request);
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    let outcome: Awaited<ReturnType<typeof result.current.actions.accept>> | undefined;
    await act(async () => {
      outcome = await result.current.actions.accept('c-1');
    });

    expect(outcome).toMatchObject({ ok: false, code: 'version_conflict', retryable: true });
    expect(acceptCandidate).not.toHaveBeenCalled();
  });

  it('accepts through the action bar once every gate passes', async () => {
    const harness = streamHarness();
    const acceptCandidate = vi.fn().mockResolvedValue({ revision_set_id: 'rs-1', chapter_version: 5 });
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        acceptCandidate,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    let outcome: Awaited<ReturnType<typeof result.current.actions.accept>> | undefined;
    await act(async () => {
      outcome = await result.current.actions.accept('c-1');
    });

    expect(outcome).toEqual({ ok: true, revisionSetId: 'rs-1', chapterVersion: 5 });
    expect(acceptCandidate).toHaveBeenCalledWith('task-1', 'c-1', 4, undefined);
    expect(result.current.baseVersion).toBe(5);
  });

  it('再生成换新 client_request_id，避免被服务端幂等去重（T26）', async () => {
    const harness = streamHarness();
    const createTask = vi.fn().mockResolvedValue({ task_id: 'task-1' });
    const { result } = renderHook(() =>
      useSelectionTask({ createTask, subscribe: harness.subscribe })
    );
    await act(async () => {
      await result.current.start(request);
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    let outcome: Awaited<ReturnType<typeof result.current.actions.regenerate>> | undefined;
    await act(async () => {
      outcome = await result.current.actions.regenerate();
    });

    expect(outcome).toMatchObject({ ok: true });
    expect(createTask).toHaveBeenCalledTimes(2);
    const first = createTask.mock.calls[0]?.[0]?.client_request_id;
    const second = createTask.mock.calls[1]?.[0]?.client_request_id;
    expect(second).not.toBe(first);
  });

  it('exposes a rejected candidate without touching the version', async () => {
    const harness = streamHarness();
    const rejectCandidate = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useSelectionTask({
        createTask: vi.fn().mockResolvedValue({ task_id: 'task-1' }),
        rejectCandidate,
        subscribe: harness.subscribe
      })
    );
    await act(async () => {
      await result.current.start(request);
      harness.emit({ seq: 1, type: 'candidate', payload: { candidate: makeCandidate('c-1', 0) } });
      harness.emit({ seq: 2, type: 'succeeded', payload: { candidates_count: 1, latency_ms: 400 } });
    });

    let outcome: Awaited<ReturnType<typeof result.current.actions.reject>> | undefined;
    await act(async () => {
      outcome = await result.current.actions.reject('c-1');
    });

    expect(outcome).toEqual({ ok: true });
    expect(rejectCandidate).toHaveBeenCalledWith('task-1', 'c-1');
    expect(result.current.baseVersion).toBe(4);
  });
});