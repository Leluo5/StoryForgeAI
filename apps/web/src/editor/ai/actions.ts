import { ApiError } from '../../api/client';

// ───────────────────────────── 候选操作与门禁（T26） ─────────────────────────────
// 预览操作条的三个动作（接受 / 拒绝 / 再生成）在这里收口。门禁只读状态、不改状态：
//   1. 无任务 / 生成中 / 任务已失败 —— 不接受，也不换批
//   2. 只读 —— 只拦「接受」（唯一写正文的路径）；拒绝与再生成零写入，不受影响
//   3. 版本冲突 —— 文档版本与任务 base_version 不一致即 409（DoD D19）
// 正文只由后端接受事务写入（DoD D14/D22），这里只发请求、不改 doc。

// ───────────────────────────── 门禁输入 ─────────────────────────────

export interface ActionContext {
  /** 章节是否只读（权限 / 锁定） */
  readonly: boolean;
  /** 任务 ID：null 表示没有进行中的任务 */
  taskId: string | null;
  /** 任务发起时记录的 base_version */
  baseVersion: number | null;
  /** 当前文档版本（与 base_version 对齐；前进即冲突） */
  documentVersion: number | null;
  /** 任务是否已到终态（候选出齐 / 失败 / 取消） */
  finished: boolean;
  /** 任务是否处于失败或已取消 */
  failed: boolean;
}

/** 门禁输入可以是固定上下文，也可以是每次动作执行时求值的 getter（推荐后者） */
export type ActionContextProvider = ActionContext | (() => ActionContext);

export type ActionOutcome =
  | { ok: true; revisionSetId?: string; chapterVersion?: number }
  | { ok: false; code: string; message: string; retryable: boolean };

// ───────────────────────────── 纯函数门禁 ─────────────────────────────

const READONLY: ActionOutcome = { ok: false, code: 'chapter_readonly', message: '章节只读，无法接受 AI 修改', retryable: false };
const GENERATING: ActionOutcome = { ok: false, code: 'task_running', message: '仍在生成中，请等待候选完成', retryable: true };
export const NO_TASK: ActionOutcome = { ok: false, code: 'no_task', message: '当前没有进行中的 AI 任务', retryable: false };
export const CONFLICT: ActionOutcome = { ok: false, code: 'version_conflict', message: '正文已更新，本次 AI 修改已失效，请刷新后重试', retryable: true };
export const TASK_FAILED: ActionOutcome = { ok: false, code: 'task_failed', message: '任务已结束，候选不可再接受', retryable: false };

/** 前置门禁：没有任务、生成中、任务已失败时不接受也不换批 */
export function gateTask(context: ActionContext): ActionOutcome | null {
  if (!context.taskId) return NO_TASK;
  if (context.failed) return TASK_FAILED;
  if (!context.finished) return GENERATING;
  return null;
}

/** 只读门禁：只拦接受（写正文的动作） */
export function gateReadonly(context: ActionContext): ActionOutcome | null {
  return context.readonly ? READONLY : null;
}

/** 版本门禁：文档版本与任务 base_version 不一致即 409 */
export function gateConflict(context: ActionContext): ActionOutcome | null {
  const { baseVersion, documentVersion } = context;
  if (baseVersion == null || documentVersion == null) return null;
  if (documentVersion === baseVersion) return null;
  return CONFLICT;
}

/** 接受动作的完整门禁（顺序：任务 → 只读 → 版本） */
export function gateAccept(context: ActionContext): ActionOutcome | null {
  return gateTask(context) ?? gateReadonly(context) ?? gateConflict(context);
}

/** 把服务端错误映射成动作结果：409 是版本冲突（不可重试），5xx 可重试，4xx 不可重试 */
export function mapActionError(error: unknown): ActionOutcome {
  if (error instanceof ApiError && error.status === 409) {
    return { ok: false, code: error.code, message: error.message, retryable: false };
  }
  if (error instanceof ApiError) {
    return { ok: false, code: error.code, message: error.message, retryable: error.status >= 500 };
  }
  return {
    ok: false,
    code: 'request_failed',
    message: error instanceof Error ? error.message : '请求失败',
    retryable: true
  };
}

// ───────────────────────────── 动作工厂 ─────────────────────────────

/** 预览操作条的三个动作（签名与 `PreviewActions` 一致） */
export interface CandidateActions {
  accept: (candidateId: string) => Promise<ActionOutcome>;
  reject: (candidateId: string) => Promise<ActionOutcome>;
  regenerate: () => Promise<ActionOutcome>;
}

export interface AcceptResult {
  revisionSetId: string;
  chapterVersion: number;
}

export interface ActionHandlers {
  /** 物化候选并推进章节版本；返回 null 表示前置不成立（如无 base_version），抛错表示失败 */
  accept: (taskId: string, candidateId: string, idempotencyKey?: string) => Promise<AcceptResult | null>;
  reject: (taskId: string, candidateId: string) => Promise<boolean>;
  /** 换一批：用同一采集快照重新发起；返回是否成功发起 */
  regenerate: () => Promise<boolean>;
}

/**
 * 用上下文 + 任务层回调生成操作条动作。
 * 门禁不通过时动作不执行、预览保持不动，结果回传上层提示；
 * 接受成功后由上层用返回的 `chapterVersion` 推进 baseVersion。
 */
export function createCandidateActions(context: ActionContextProvider, handlers: ActionHandlers): CandidateActions {
  const snapshot = (): ActionContext => (typeof context === 'function' ? context() : context);

  return {
    accept: async (candidateId: string): Promise<ActionOutcome> => {
      const current = snapshot();
      const blocked = gateAccept(current);
      if (blocked) return blocked;
      if (!current.taskId) return NO_TASK;
      try {
        const result = await handlers.accept(current.taskId, candidateId);
        if (!result) return NO_TASK;
        return { ok: true, revisionSetId: result.revisionSetId, chapterVersion: result.chapterVersion };
      } catch (error) {
        return mapActionError(error);
      }
    },

    reject: async (candidateId: string): Promise<ActionOutcome> => {
      const current = snapshot();
      const blocked = gateTask(current);
      if (blocked) return blocked;
      if (!current.taskId) return NO_TASK;
      try {
        const ok = await handlers.reject(current.taskId, candidateId);
        return ok
          ? { ok: true }
          : { ok: false, code: 'request_failed', message: '拒绝失败，请重试', retryable: true };
      } catch (error) {
        return mapActionError(error);
      }
    },

    regenerate: async (): Promise<ActionOutcome> => {
      // 生成中不允许换批（防并发任务与候选交错）；无任务同样拦
      const current = snapshot();
      const blocked = gateTask(current);
      if (blocked) return blocked;
      try {
        const ok = await handlers.regenerate();
        return ok
          ? { ok: true }
          : { ok: false, code: 'request_failed', message: '重新生成失败，请重试', retryable: true };
      } catch (error) {
        return mapActionError(error);
      }
    }
  };
}
