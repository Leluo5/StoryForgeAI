import { useCallback, useEffect, useState } from 'react';
import type { AiTask, AgentTaskEntry, AgentTaskScope, AgentTaskSession } from '@storyforge/contracts';
import { listAiTasks } from '../ai/ai-client';
import { aiToolLabel } from '../ai/ai-tool-labels';
import { listAgents } from '../agent/agent-client';
import { getAgentTaskSession, listAgentTaskSessions } from './agent-task-client';
import { AGENT_TASK_CHANNEL_LABELS, AGENT_TASK_ENTRY_LABELS, AGENT_TASK_SCOPE_LABELS } from './agent-task-labels';
import { openAgentTaskWindow } from './agent-task-window-store';

const ALL_SCOPES: AgentTaskScope[] = [
  'chapter',
  'editor',
  'plot',
  'character',
  'role_profile',
  'workflow_run',
  'character_map',
  'knowledge_job'
];
const ALL_ENTRIES: AgentTaskEntry[] = ['editor', 'workbench', 'plot', 'character', 'knowledge'];

const SESSION_STATUS_LABELS: Record<AgentTaskSession['status'], string> = {
  running: '进行中',
  idle: '已完成',
  failed: '失败',
  cancelled: '已取消'
};

export interface AgentTaskRecordsProps {
  /** 固定作品（原入口所属作品）；为空时不按作品过滤 */
  workId?: string | null;
  /** 固定入口；传入时筛选该入口，缺省可选全部入口 */
  entry?: AgentTaskEntry;
  /** 固定 scope；传入时筛选该范围，缺省可选全部范围 */
  scope?: AgentTaskScope;
  /** 章节 ID：仅用于读取旧 AI 任务记录（只读） */
  chapterId?: string | null;
  /** 是否展示旧 AI 任务记录（只读）；开关开启态替代旧面板时保留旧记录可读 */
  showLegacyRecords?: boolean;
}

/**
 * 原入口任务记录（P3-5）：
 * - 列出当前作者的 Agent 任务会话，支持按作品 / scope / entry 筛选；
 * - 点击「恢复会话」加载会话详情并打开浮窗，恢复原 Agent、通道、消息与候选，不重新发起首轮；
 * - 旧 AI 任务记录只读展示，便于灰度开启后仍可查阅历史（不删除、不迁移）。
 */
export function AgentTaskRecords({
  workId,
  entry: fixedEntry,
  scope: fixedScope,
  chapterId,
  showLegacyRecords = true
}: AgentTaskRecordsProps) {
  const [scope, setScope] = useState<'all' | AgentTaskScope>(fixedScope ?? 'all');
  const [entry, setEntry] = useState<'all' | AgentTaskEntry>(fixedEntry ?? 'all');
  const [sessions, setSessions] = useState<AgentTaskSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [legacyTasks, setLegacyTasks] = useState<AiTask[]>([]);
  const [legacyError, setLegacyError] = useState('');

  const loadSessions = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const result = await listAgentTaskSessions({
        ...(workId ? { work_id: workId } : {}),
        ...(scope !== 'all' ? { scope } : {}),
        ...(entry !== 'all' ? { entry } : {})
      });
      setSessions(result.sessions);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Agent 任务记录加载失败');
    } finally {
      setLoading(false);
    }
  }, [workId, scope, entry]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  // 旧 AI 任务记录只读：仅在开关开启态替代旧面板时补充展示，避免与旧面板重复
  useEffect(() => {
    if (!showLegacyRecords || !workId || !chapterId) {
      setLegacyTasks([]);
      return;
    }
    let active = true;
    listAiTasks(workId, chapterId, { page: 1, page_size: 20 })
      .then((result) => {
        if (active) {
          setLegacyTasks(result.tasks);
          setLegacyError('');
        }
      })
      .catch((cause: unknown) => {
        if (active) setLegacyError(cause instanceof Error ? cause.message : '旧 AI 任务记录加载失败');
      });
    return () => {
      active = false;
    };
  }, [showLegacyRecords, workId, chapterId]);

  async function restore(session: AgentTaskSession): Promise<void> {
    if (restoringId) return;
    setRestoringId(session.id);
    setError('');
    try {
      const detail = await getAgentTaskSession(session.id);
      let agentName = 'Agent';
      try {
        const { agents } = await listAgents();
        const found = agents.find((item) => item.id === detail.session.agent_id);
        if (found) agentName = found.name;
      } catch {
        // 名称解析失败不阻断恢复，浮窗仍以会话内 agent_id 继续
      }
      openAgentTaskWindow({
        sessionId: detail.session.id,
        scope: detail.session.scope,
        entry: detail.session.entry,
        title: `${AGENT_TASK_SCOPE_LABELS[detail.session.scope]} · ${AGENT_TASK_ENTRY_LABELS[detail.session.entry]}`,
        workId: detail.session.work_id,
        chapterId: detail.session.chapter_id,
        agentId: detail.session.agent_id,
        agentName,
        agentLocked: detail.session.agent_locked_at !== null,
        channel: detail.session.channel,
        channelSource: detail.session.channel_source,
        context: detail.session.context,
        messages: detail.messages,
        candidates: detail.candidates
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复会话失败');
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <section className="agent-task-records" aria-label="Agent 任务记录">
      <header className="agent-task-records-head">
        <h3 className="agent-task-records-title">Agent 任务记录</h3>
        <div className="agent-task-records-filters">
          {!fixedScope && (
            <label className="agent-task-records-filter">
              范围
              <select
                aria-label="按任务范围筛选"
                value={scope}
                onChange={(event) => setScope(event.target.value as 'all' | AgentTaskScope)}
              >
                <option value="all">全部范围</option>
                {ALL_SCOPES.map((item) => (
                  <option key={item} value={item}>
                    {AGENT_TASK_SCOPE_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!fixedEntry && (
            <label className="agent-task-records-filter">
              入口
              <select
                aria-label="按入口筛选"
                value={entry}
                onChange={(event) => setEntry(event.target.value as 'all' | AgentTaskEntry)}
              >
                <option value="all">全部入口</option>
                {ALL_ENTRIES.map((item) => (
                  <option key={item} value={item}>
                    {AGENT_TASK_ENTRY_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="agent-task-link-button" onClick={() => void loadSessions()}>
            刷新
          </button>
        </div>
      </header>

      {error && (
        <p className="agent-task-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p className="agent-task-hint" role="status">
          正在加载 Agent 任务记录
        </p>
      ) : sessions.length === 0 ? (
        <p className="agent-task-hint">暂无 Agent 任务记录</p>
      ) : (
        <ul className="agent-task-records-list">
          {sessions.map((session) => (
            <li key={session.id} className="agent-task-records-item">
              <div className="agent-task-records-meta">
                <span className="agent-task-records-name">
                  {AGENT_TASK_SCOPE_LABELS[session.scope]} · {AGENT_TASK_ENTRY_LABELS[session.entry]}
                </span>
                <span className="agent-task-hint">
                  {AGENT_TASK_CHANNEL_LABELS[session.channel]} · {SESSION_STATUS_LABELS[session.status]} · 第{' '}
                  {session.last_turn_no} 轮 · {new Date(session.updated_at).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                className="agent-task-secondary-button"
                disabled={restoringId !== null}
                onClick={() => void restore(session)}
              >
                {restoringId === session.id ? '恢复中…' : '恢复会话'}
              </button>
            </li>
          ))}
        </ul>
      )}

      {showLegacyRecords && workId && chapterId && (
        <div className="agent-task-records-legacy">
          <h4 className="agent-task-records-subtitle">旧 AI 任务记录（只读）</h4>
          {legacyError && (
            <p className="agent-task-error" role="alert">
              {legacyError}
            </p>
          )}
          {legacyTasks.length === 0 ? (
            <p className="agent-task-hint">暂无旧 AI 任务记录</p>
          ) : (
            <ul className="agent-task-records-list">
              {legacyTasks.map((task) => (
                <li key={task.id} className="agent-task-records-item">
                  <div className="agent-task-records-meta">
                    <span className="agent-task-records-name">{aiToolLabel(task.tool)}</span>
                    <span className="agent-task-hint">
                      {task.status} · {new Date(task.created_at).toLocaleString()}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
