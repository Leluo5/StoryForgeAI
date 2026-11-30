import { ApiError } from '../../api/client';
import {
  NO_TASK,
  TASK_FAILED,
  gateAccept,
  gateConflict,
  gateReadonly,
  gateTask,
  mapActionError,
  type ActionContext,
  type ActionOutcome
} from './actions';

// T26 门禁验收：D14/D15/D19 —— 只读、生成中、版本冲突三个门禁都要拦住接受动作，
// 且拦在发请求之前（接受是唯一写正文路径，DoD D22）。

const baseContext: ActionContext = {
  readonly: false,
  taskId: 'task-1',
  baseVersion: 4,
  documentVersion: 4,
  finished: true,
  failed: false
};

function context(overrides: Partial<ActionContext>): ActionContext {
  return { ...baseContext, ...overrides };
}

describe('gateTask', () => {
  it('passes for a finished, successful task', () => {
    expect(gateTask(context({}))).toBeNull();
  });

  it('blocks when there is no task', () => {
    expect(gateTask(context({ taskId: null }))).toEqual(NO_TASK);
  });

  it('blocks while the task is still running', () => {
    expect(gateTask(context({ finished: false }))).toMatchObject({ ok: false, code: 'task_running', retryable: true });
  });

  it('blocks a failed or cancelled task', () => {
    expect(gateTask(context({ failed: true }))).toEqual(TASK_FAILED);
  });
});

describe('gateReadonly', () => {
  it('only blocks when the chapter is readonly', () => {
    expect(gateReadonly(context({}))).toBeNull();
    expect(gateReadonly(context({ readonly: true }))).toMatchObject({ ok: false, code: 'chapter_readonly', retryable: false });
  });
});

describe('gateConflict', () => {
  it('passes while the document version matches the task base version', () => {
    expect(gateConflict(context({ baseVersion: 4, documentVersion: 4 }))).toBeNull();
  });

  it('blocks when the document moved ahead or behind (409 semantics)', () => {
    expect(gateConflict(context({ baseVersion: 4, documentVersion: 5 }))).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(gateConflict(context({ baseVersion: 5, documentVersion: 4 }))).toMatchObject({ ok: false, code: 'version_conflict' });
  });

  it('does not guess when either side has no version yet', () => {
    expect(gateConflict(context({ baseVersion: null, documentVersion: 5 }))).toBeNull();
    expect(gateConflict(context({ baseVersion: 4, documentVersion: null }))).toBeNull();
  });
});

describe('gateAccept', () => {
  it('checks task, readonly and conflict in order', () => {
    expect(gateAccept(context({ finished: false, readonly: true, documentVersion: 9 }))).toMatchObject({
      code: 'task_running'
    });
    expect(gateAccept(context({ readonly: true, documentVersion: 9 }))).toMatchObject({ code: 'chapter_readonly' });
    expect(gateAccept(context({ documentVersion: 9 }))).toMatchObject({ code: 'version_conflict' });
    expect(gateAccept(context({}))).toBeNull();
  });
});

describe('mapActionError', () => {
  it('treats a 409 as a non-retryable conflict', () => {
    const outcome = mapActionError(new ApiError(409, 'chapter_version_conflict', '版本冲突', {}, 'req-1'));
    expect(outcome).toMatchObject({ ok: false, code: 'chapter_version_conflict', retryable: false });
  });

  it('marks client errors as non-retryable and server errors as retryable', () => {
    expect(retryable(mapActionError(new ApiError(400, 'invalid_request', 'bad request', {}, 'req-2')))).toBe(false);
    expect(retryable(mapActionError(new ApiError(503, 'provider_unavailable', 'busy', {}, 'req-3')))).toBe(true);
  });

  it('falls back to a generic retryable request failure', () => {
    expect(mapActionError(new Error('boom'))).toMatchObject({ ok: false, code: 'request_failed', retryable: true, message: 'boom' });
    expect(mapActionError('unknown')).toMatchObject({ ok: false, code: 'request_failed', retryable: true, message: '请求失败' });
  });
});

function retryable(outcome: ActionOutcome): boolean {
  return !outcome.ok && outcome.retryable;
}
