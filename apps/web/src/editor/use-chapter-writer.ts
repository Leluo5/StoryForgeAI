import {
  versionConflictDetailsSchema,
  type Chapter,
  type ProseMirrorNode,
  type SaveChangeRequest,
  type SaveChangeResponse,
  type VersionConflictDetails
} from '@storyforge/contracts';
import { canonicalizeContent, createEmptyDocument } from '@storyforge/editor-schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import { WalStore } from '../persistence/wal';
import { WriteLease } from '../persistence/write-lease';
import { saveChange as defaultSave } from '../works/writing-client';

export type SaveStatus = 'local_saving' | 'local_saved' | 'syncing' | 'synced' | 'offline_pending' | 'conflict' | 'save_failed' | 'recovering' | 'read_only';
export interface WriterLease {
  start(onLost: () => void): Promise<boolean>;
  takeover(onLost: () => void): Promise<boolean>;
  stop(): Promise<void>;
  canWrite(): boolean;
  /** 回到前台时核对租约是否仍有效；不支持校验的实现可省略 */
  verify?(): Promise<boolean>;
}
export interface WriterConflict {
  baseDocument: ProseMirrorNode;
  baseVersion: number;
  localDocument: ProseMirrorNode;
  serverDocument: ProseMirrorNode;
  serverVersion: number;
  serverContentHash: string;
  requestId: string;
}
interface Options {
  workId: string;
  chapterId: string;
  clientId: string;
  store?: WalStore;
  lease?: WriterLease;
  loadChapter(): Promise<Chapter>;
  saveChange?: (workId: string, chapterId: string, input: SaveChangeRequest) => Promise<SaveChangeResponse>;
}

/**
 * flush 的最终信号：多页签要求「切页签前先 flush 完成、再释放租约」。
 * confirmed  —— 本轮把 pending 全部 acknowledge 到服务端，且结束时已无剩余 pending；
 * failed     —— 本轮以错误结束（409 / <500 / 网络错误），超时，或结束时仍有 pending 残留；
 * superseded —— 写入资格已丢失（ready 为 false 或 canWrite 为 false），本次 flush 已被后来者取代；
 *              此时即使 pending 已被 ack 也不能由本页面宣称落盘，落盘责任移交给接管方。
 * 租约释放由调用方在拿到 confirmed 之后自行执行，控制器不自动释放。
 */
export interface FlushResult {
  status: 'confirmed' | 'failed' | 'superseded';
  /**
   * 本轮最后一条已确认变更的 WAL sequence。
   * 取 0 表示「本轮没有任何确认」：sequence 由 WAL 计数器递增，最小实际值为 1，故 0 是与任何真实
   * sequence 都不冲突的边界值；调用方可用 `lastConfirmedSeq === 0` 判断「什么都没落盘」。
   */
  lastConfirmedSeq: number;
  /** failed 与超时时携带底层错误；confirmed 与 superseded 时缺省 */
  error?: Error | undefined;
}
interface FlushOptions {
  /** 等待服务端确认的时长上限；到点即按 failed 返回，但底层 flush 继续跑完，不丢 pending */
  timeoutMs?: number;
}
interface FlushObservation {
  outcome: 'success' | 'failed';
  lastConfirmedSeq: number;
  error?: Error | undefined;
}

export function useChapterWriter(options: Options) {
  const { workId, chapterId, clientId } = options;
  const store = useRef(options.store ?? new WalStore());
  const lease = useRef<WriterLease>(options.lease ?? new WriteLease(chapterId, clientId));
  const save = useRef(options.saveChange ?? defaultSave);
  // W28 T06：自动保存延迟由设置面板控制（writing.autosave_delay_ms），缺省 300ms
  const autosaveDelayMs = useFeatureSettingNumber('writing.autosave_delay_ms', 300);
  const [chapter, setChapter] = useState<Chapter>();
  const [document, setDocument] = useState<ProseMirrorNode>(createEmptyDocument());
  const [status, setStatus] = useState<SaveStatus>('recovering');
  const [conflict, setConflict] = useState<WriterConflict>();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const flushing = useRef<Promise<void> | undefined>(undefined);
  // flush() 的 catch 是静默的（保持既有状态机行为），这里只记一份观测结果供 flushAndWait 使用
  const observation = useRef<FlushObservation>({ outcome: 'success', lastConfirmedSeq: 0 });
  const outcome = useRef<Promise<FlushObservation>>(Promise.resolve({ outcome: 'success', lastConfirmedSeq: 0 }));
  const autoSave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ready = useRef(false);
  // StrictMode 会先执行一次挂载清理再重新挂载，用代际号防止旧清理释放新租约
  const generation = useRef(0);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 异步 flush 可能在组件卸载（含测试环境销毁）后才结算：只拦 React 状态写入，
  // WAL acknowledge 与租约判定照旧执行，避免「卸载后 setState」抛出未捕获拒绝
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // 单飞刷新：同一时刻只允许一个同步循环，避免重复 acknowledge 与重复请求
  const flush = useCallback((): Promise<void> => {
    if (flushing.current) return flushing.current;
    observation.current = { outcome: 'success', lastConfirmedSeq: 0 };
    const operation = (async () => {
      if (!ready.current || !lease.current.canWrite()) {
        if (ready.current && alive.current) setStatus('read_only');
        // 没有资格写入时不算成功落盘，让 flushAndWait 能判定 superseded
        observation.current = { outcome: 'failed', lastConfirmedSeq: 0 };
        return;
      }
      let acknowledged = false;
      try {
        for (;;) {
          const pending = await store.current.nextPending(workId, chapterId);
          if (!pending) break;
          if (!lease.current.canWrite()) {
            if (alive.current) setStatus('read_only');
            observation.current = { outcome: 'failed', lastConfirmedSeq: observation.current.lastConfirmedSeq };
            return;
          }
          if (alive.current) setStatus('syncing');
          const response = await save.current(workId, chapterId, {
            change_id: pending.change_id,
            client_id: pending.client_id,
            sequence: pending.sequence,
            base_version: pending.base_version,
            operations: pending.operations
          });
          // 只有服务端确认后才推进本地快照，禁止提前假装保存成功
          await store.current.acknowledge(pending.change_id, response.server_version, response.content_hash);
          observation.current.lastConfirmedSeq = pending.sequence;
          if (alive.current) {
            setChapter((current) => current ? { ...current, version: response.server_version, content_hash: response.content_hash } : current);
          }
          acknowledged = true;
        }
        if (acknowledged && alive.current) setStatus('synced');
      } catch (error) {
        observation.current = {
          outcome: 'failed',
          lastConfirmedSeq: observation.current.lastConfirmedSeq,
          error: error instanceof Error ? error : new Error('save failed')
        };
        if (error instanceof ApiError && error.status === 409) {
          const details = versionConflictDetailsSchema.parse(error.details) as VersionConflictDetails;
          const recovered = await store.current.recover(workId, chapterId);
          if (alive.current) {
            setConflict({
              baseDocument: recovered.baseDocument,
              baseVersion: recovered.baseVersion,
              localDocument: recovered.document,
              serverDocument: details.server_document,
              serverVersion: details.server_version,
              serverContentHash: details.server_content_hash,
              requestId: error.requestId
            });
            setStatus('conflict');
          }
        } else if (error instanceof ApiError && error.status < 500) {
          if (alive.current) setStatus('save_failed');
        } else if (alive.current) {
          setStatus('offline_pending');
        }
      }
    })();
    flushing.current = operation;
    // 观测结果必须在本轮 operation 结算的那一刻快照，否则紧随其后的新一轮 flush 会把 ref 重置成空结果
    const settled = operation.then(() => ({ ...observation.current }));
    outcome.current = settled;
    void settled.finally(() => { if (flushing.current === operation) flushing.current = undefined; });
    return operation;
  }, [chapterId, workId]);

  // 与 flush() 共用同一单飞循环，但等到服务端确认（或失败）后才返回，供「切页签前先落盘」使用
  const flushAndWait = useCallback(async (options: FlushOptions = {}): Promise<FlushResult> => {
    const operation = flush();
    // 立刻取走本轮的结算句柄：等待期间新启动的 flush 会改写 outcome.current，晚取会读到别人的结果
    const pending = outcome.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (options.timeoutMs !== undefined) {
        // 超时只影响本次「等待」，不取消底层 flush，pending 与 WAL 原样保留以便重试
        const raced = await Promise.race([
          operation,
          new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), options.timeoutMs); })
        ]);
        if (raced === undefined) {
          // 此刻服务端仍未确认，只能同步读已确认到哪一条，绝不能再等 pending 结算
          return {
            status: 'failed',
            lastConfirmedSeq: observation.current.lastConfirmedSeq,
            error: new Error('flush timed out')
          };
        }
      } else {
        await operation;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
    const observed = await pending;
    if (!ready.current || !lease.current.canWrite()) {
      // 写入资格已不在手上：后续由接管方负责落盘，这里不能宣称成功
      return { status: 'superseded', lastConfirmedSeq: observed.lastConfirmedSeq };
    }
    const remaining = await store.current.nextPending(workId, chapterId);
    if (observed.outcome === 'failed' || remaining) {
      // 失败或仍有残留（含等待期间新追加的）都算 failed：pending 未被确认就不能当作已落盘
      return { status: 'failed', lastConfirmedSeq: observed.lastConfirmedSeq, error: observed.error };
    }
    return { status: 'confirmed', lastConfirmedSeq: observed.lastConfirmedSeq };
  }, [flush, workId, chapterId]);

  useEffect(() => {
    const run = generation.current + 1;
    generation.current = run;
    // 重新挂载时取消上一次清理排队中的租约释放，避免删掉本次刚申请的租约
    if (stopTimer.current) { clearTimeout(stopTimer.current); stopTimer.current = undefined; }
    let active = true;
    ready.current = false;
    setStatus('recovering');
    async function initialize() {
      try {
        const server = await options.loadChapter();
        await store.current.initialize(workId, chapterId, server.document, server.version, server.content_hash);
        if (!active) return;
        setChapter(server);
        const acquired = await lease.current.start(() => { ready.current = false; setStatus('read_only'); });
        if (!active) {
          if (acquired && generation.current === run) await lease.current.stop();
          return;
        }
        const recovered = await store.current.recover(workId, chapterId);
        if (!active) return;
        setDocument(recovered.document); ready.current = acquired;
        // 本地基准与服务端版本不一致时不做自动 flush，交给人工三方合并
        if (recovered.baseVersion !== server.version) {
          setConflict({
            baseDocument: recovered.baseDocument,
            baseVersion: recovered.baseVersion,
            localDocument: recovered.document,
            serverDocument: server.document,
            serverVersion: server.version,
            serverContentHash: server.content_hash,
            requestId: 'initialization-version-mismatch'
          });
          setStatus('conflict');
          return;
        }
        setStatus(acquired ? (recovered.pending.length ? 'local_saved' : 'synced') : 'read_only');
        if (acquired && recovered.pending.length) await flush();
      } catch { if (active) setStatus('save_failed'); }
    }
    void initialize();
    const hidden = () => { if (window.document.visibilityState === 'hidden') void flush(); };
    // 从后台回到前台时立即核对租约，已被其他标签接管时拒绝继续写入
    const verifyLease = async () => {
      if (!ready.current) return;
      const verify = lease.current.verify;
      if (!verify) return;
      if (!await verify.call(lease.current)) { ready.current = false; setStatus('read_only'); }
    };
    const visible = () => { if (window.document.visibilityState === 'visible') void verifyLease(); };
    const focusVerify = () => void verifyLease();
    window.document.addEventListener('visibilitychange', hidden);
    window.document.addEventListener('visibilitychange', visible);
    // 部分环境只触发窗口焦点事件而不触发 visibilitychange，同样需要核对租约
    window.addEventListener('focus', focusVerify);
    return () => {
      // 卸载时先把未确认日志刷到服务端，再释放租约
      const finalFlush = ready.current && lease.current.canWrite() ? flush() : Promise.resolve();
      active = false;
      ready.current = false;
      if (autoSave.current) clearTimeout(autoSave.current);
      window.document.removeEventListener('visibilitychange', hidden);
      window.document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', focusVerify);
      // 延迟到宏任务释放：同一次任务内的重新挂载会取消它，真实卸载则先 flush 再 stop
      stopTimer.current = setTimeout(() => {
        stopTimer.current = undefined;
        void finalFlush.finally(() => {
          if (generation.current === run) void lease.current.stop();
        });
      }, 0);
    };
  }, [chapterId, flush, workId]);

  function append(operations: Array<Record<string, unknown>>, nextDocument: ProseMirrorNode): Promise<void> {
    const task = queue.current.then(async () => {
      if (!ready.current || !lease.current.canWrite()) { setStatus('read_only'); return; }
      setStatus('local_saving');
      try {
        await store.current.append({ workId, chapterId, clientId, operations });
        const recovered = await store.current.recover(workId, chapterId);
        if (canonicalizeContent(recovered.document) !== canonicalizeContent(nextDocument)) throw new Error('Recovered document differs from editor');
        setDocument(recovered.document); setStatus('local_saved');
        // 停止输入后按设置的延迟触发云端同步（默认 300ms）
        if (autoSave.current) clearTimeout(autoSave.current);
        autoSave.current = setTimeout(() => void flush(), autosaveDelayMs);
      } catch { setStatus('save_failed'); }
    });
    queue.current = task.catch(() => undefined);
    return task;
  }

  async function resolveConflict(selectedDocument: ProseMirrorNode): Promise<void> {
    if (!conflict) return;
    // 失去租约后不允许把冲突选择写回 WAL，否则会覆盖其他标签的编辑
    if (!ready.current || !lease.current.canWrite()) {
      ready.current = false;
      setStatus('read_only');
      throw new Error('写入租约已失效，不能解决冲突；可先从服务端恢复，再显式接管写入');
    }
    const entry = await store.current.resolveConflict({
      workId, chapterId, clientId,
      baseDocument: conflict.baseDocument, baseVersion: conflict.baseVersion,
      localDocument: conflict.localDocument, serverDocument: conflict.serverDocument,
      serverVersion: conflict.serverVersion, serverContentHash: conflict.serverContentHash,
      selectedDocument
    });
    const recovered = await store.current.recover(workId, chapterId);
    setDocument(recovered.document); setConflict(undefined);
    setChapter((current) => current ? {
      ...current, document: conflict.serverDocument, version: conflict.serverVersion, content_hash: conflict.serverContentHash
    } : current);
    setStatus(entry ? 'local_saved' : 'synced');
    if (entry) await flush();
  }

  async function takeover(): Promise<void> {
    setStatus('recovering');
    try {
      const acquired = await lease.current.takeover(() => { ready.current = false; setStatus('read_only'); });
      ready.current = acquired;
      if (!acquired) { setStatus('read_only'); return; }
      const recovered = await store.current.recover(workId, chapterId);
      setDocument(recovered.document);
      setStatus(recovered.pending.length ? 'local_saved' : 'synced');
      if (recovered.pending.length) await flush();
    } catch {
      ready.current = false;
      setStatus('read_only');
    }
  }

  async function restoreFromServer(): Promise<void> {
    const server: Chapter = conflict ? {
      ...(chapter ?? await options.loadChapter()),
      document: conflict.serverDocument,
      version: conflict.serverVersion,
      content_hash: conflict.serverContentHash
    } : await options.loadChapter();
    await store.current.initialize(workId, chapterId, server.document, server.version, server.content_hash);
    await store.current.restoreFromServer(workId, chapterId, server.document, server.version, server.content_hash);
    const recovered = await store.current.recover(workId, chapterId);
    ready.current = lease.current.canWrite();
    setDocument(recovered.document); setConflict(undefined); setChapter(server);
    setStatus(ready.current ? 'synced' : 'read_only');
  }

  return {
    chapter, document, status, conflict,
    readOnly: status === 'recovering' || status === 'read_only',
    append, flush, flushAndWait, takeover, resolveConflict, restoreFromServer,
    saveMarkdownDraft: (source: string) => store.current.saveMarkdown(chapterId, source),
    exportRecovery: () => store.current.exportChapter(workId, chapterId)
  };
}
