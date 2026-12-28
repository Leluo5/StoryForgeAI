import { useEffect, useRef } from 'react';
import type { AgentTaskCandidateMode, AgentTaskChannel } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  appendAgentTaskMessage,
  confirmAgentTaskCandidate,
  createAgentTaskSession,
  generateAgentTaskCandidate,
  getAgentTaskSession,
  subscribeAgentTaskEvents,
  switchAgentTaskChannel,
  updateAgentTaskContext,
  type AgentTaskEventStream
} from './agent-task-client';
import {
  closeAgentTaskWindow,
  minimizeAgentTaskWindow,
  restoreAgentTaskWindow,
  updateAgentTaskWindow,
  useAgentTaskWindows,
  type AgentTaskWindowState
} from './agent-task-window-store';
import { AgentTaskWindow } from './agent-task-window';

function describeError(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message;
  if (cause instanceof Error) return cause.message;
  return '操作失败，请稍后重试';
}

/**
 * Agent 任务浮窗宿主（P3-2）：挂在登录态壳层，全局只挂一次。
 * 管理多窗口、最小化 / 关闭 / 恢复，并把窗口交互接到会话客户端；
 * 关闭窗口不取消服务端轮次，重新从任务记录打开可恢复会话（P3-5）。
 */
export function AgentTaskWindowHost() {
  const windows = useAgentTaskWindows();
  const streamsRef = useRef<Map<string, AgentTaskEventStream>>(new Map());

  // 窗口关闭后释放对应 SSE 订阅
  useEffect(() => {
    const liveIds = new Set(windows.map((item) => item.id));
    for (const [windowId, stream] of streamsRef.current) {
      if (!liveIds.has(windowId)) {
        stream.close();
        streamsRef.current.delete(windowId);
      }
    }
  }, [windows]);
  useEffect(
    () => () => {
      for (const stream of streamsRef.current.values()) stream.close();
      streamsRef.current.clear();
    },
    []
  );
  // P3-5：从任务记录恢复的窗口已有 sessionId，同样接上事件流（不重新创建会话）
  useEffect(() => {
    for (const task of windows) {
      if (task.sessionId && !streamsRef.current.has(task.id)) {
        ensureStream(task.id, task.sessionId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windows]);

  async function refresh(windowId: string, sessionId: string): Promise<void> {
    try {
      const detail = await getAgentTaskSession(sessionId);
      updateAgentTaskWindow(windowId, (current) => ({
        ...current,
        sessionId: detail.session.id,
        agentId: detail.session.agent_id,
        agentLocked: detail.session.agent_locked_at !== null,
        channel: detail.session.channel,
        channelSource: detail.session.channel_source,
        context: detail.session.context,
        contextDraft: JSON.stringify(detail.session.context, null, 2),
        messages: detail.messages,
        candidates: detail.candidates,
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(windowId, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  function ensureStream(windowId: string, sessionId: string): void {
    if (streamsRef.current.has(windowId)) return;
    // 事件 payload 形状由 P1 决定：这里收到任何事件都重新拉取权威会话快照，避免前端重复解析
    const stream = subscribeAgentTaskEvents(sessionId, {
      onEvent: () => {
        void refresh(windowId, sessionId);
      }
    });
    streamsRef.current.set(windowId, stream);
  }

  async function send(task: AgentTaskWindowState): Promise<void> {
    const content = task.draftMessage.trim();
    if (!content || task.busy) return;
    updateAgentTaskWindow(task.id, (current) => ({ ...current, busy: true, error: '' }));
    if (!task.sessionId) {
      try {
        const created = await createAgentTaskSession({
          scope: task.scope,
          entry: task.entry,
          work_id: task.workId,
          chapter_id: task.chapterId,
          agent_id: task.agentId,
          context: task.context,
          channel: task.channel,
          message: content
        });
        updateAgentTaskWindow(task.id, (current) => ({
          ...current,
          sessionId: created.session.id,
          agentLocked: created.session.agent_locked_at !== null,
          channel: created.session.channel,
          channelSource: created.session.channel_source,
          messages: created.messages,
          draftMessage: '',
          busy: false,
          error: ''
        }));
        ensureStream(task.id, created.session.id);
      } catch (cause) {
        updateAgentTaskWindow(task.id, (current) => ({
          ...current,
          busy: false,
          error: describeError(cause)
        }));
      }
      return;
    }
    try {
      const appended = await appendAgentTaskMessage(task.sessionId, { content });
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        messages: [...current.messages, ...appended.messages],
        draftMessage: '',
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  async function changeChannel(task: AgentTaskWindowState, channel: AgentTaskChannel): Promise<void> {
    if (channel === task.channel || task.busy) return;
    const source = channel === 'platform' ? 'manual_platform' : 'manual_model';
    if (!task.sessionId) {
      // 首次发送前只改本地草稿，发送时随创建会话一起提交
      updateAgentTaskWindow(task.id, (current) => ({ ...current, channel, channelSource: source }));
      return;
    }
    updateAgentTaskWindow(task.id, (current) => ({ ...current, busy: true, error: '' }));
    try {
      const result = await switchAgentTaskChannel(task.sessionId, { channel });
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        channel: result.session.channel,
        channelSource: result.session.channel_source,
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  function changeAgent(task: AgentTaskWindowState, agentId: string): void {
    if (task.agentLocked) return;
    const agent = task.availableAgents.find((item) => item.id === agentId);
    updateAgentTaskWindow(task.id, (current) => ({
      ...current,
      agentId,
      agentName: agent?.name ?? current.agentName
    }));
  }

  function toggleContextEdit(task: AgentTaskWindowState): void {
    updateAgentTaskWindow(task.id, (current) => ({
      ...current,
      contextEditing: !current.contextEditing,
      contextDraft: JSON.stringify(current.context, null, 2)
    }));
  }

  function changeContextDraft(task: AgentTaskWindowState, value: string): void {
    updateAgentTaskWindow(task.id, (current) => ({ ...current, contextDraft: value }));
  }

  async function saveContext(task: AgentTaskWindowState): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(task.contextDraft.trim() || '{}') as unknown;
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('上下文必须是 JSON 对象');
      }
      parsed = value as Record<string, unknown>;
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        error: `上下文保存失败：${cause instanceof Error ? cause.message : '格式不正确'}`
      }));
      return;
    }
    if (!task.sessionId) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        context: parsed,
        contextDraft: JSON.stringify(parsed, null, 2),
        contextEditing: false,
        error: ''
      }));
      return;
    }
    updateAgentTaskWindow(task.id, (current) => ({ ...current, busy: true, error: '' }));
    try {
      const result = await updateAgentTaskContext(task.sessionId, { context: parsed });
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        context: result.session.context,
        contextDraft: JSON.stringify(result.session.context, null, 2),
        contextEditing: false,
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  async function generateCandidate(
    task: AgentTaskWindowState,
    messageId: string,
    mode: AgentTaskCandidateMode
  ): Promise<void> {
    if (!task.sessionId || task.busy) return;
    updateAgentTaskWindow(task.id, (current) => ({ ...current, busy: true, error: '' }));
    try {
      const result = await generateAgentTaskCandidate(task.sessionId, { message_id: messageId, mode });
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        candidates: [
          result.candidate,
          ...current.candidates.filter((item) => item.id !== result.candidate.id)
        ],
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  async function confirmCandidate(task: AgentTaskWindowState, candidateId: string): Promise<void> {
    if (!task.sessionId || task.busy) return;
    updateAgentTaskWindow(task.id, (current) => ({ ...current, busy: true, error: '' }));
    try {
      const result = await confirmAgentTaskCandidate(task.sessionId, candidateId);
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        candidates: current.candidates.map((item) =>
          item.id === result.candidate.id ? result.candidate : item
        ),
        busy: false,
        error: ''
      }));
    } catch (cause) {
      updateAgentTaskWindow(task.id, (current) => ({
        ...current,
        busy: false,
        error: describeError(cause)
      }));
    }
  }

  function close(windowId: string): void {
    const stream = streamsRef.current.get(windowId);
    if (stream) {
      stream.close();
      streamsRef.current.delete(windowId);
    }
    closeAgentTaskWindow(windowId);
  }

  if (windows.length === 0) return null;
  const active = windows.filter((item) => !item.minimized);
  const minimized = windows.filter((item) => item.minimized);

  return (
    <div className="agent-task-window-host">
      {active.map((task) => (
        <AgentTaskWindow
          key={task.id}
          window={task}
          onMinimize={() => minimizeAgentTaskWindow(task.id)}
          onClose={() => close(task.id)}
          onDraftChange={(value) =>
            updateAgentTaskWindow(task.id, (current) => ({ ...current, draftMessage: value }))
          }
          onAgentChange={(agentId) => changeAgent(task, agentId)}
          onChannelChange={(channel) => {
            void changeChannel(task, channel);
          }}
          onToggleContextEdit={() => toggleContextEdit(task)}
          onContextDraftChange={(value) => changeContextDraft(task, value)}
          onSaveContext={() => {
            void saveContext(task);
          }}
          onSend={() => {
            void send(task);
          }}
          onGenerateCandidate={(messageId, mode) => {
            void generateCandidate(task, messageId, mode);
          }}
          onConfirmCandidate={(candidateId) => {
            void confirmCandidate(task, candidateId);
          }}
        />
      ))}
      {minimized.length > 0 && (
        <div className="agent-task-window-dock">
          {minimized.map((task) => (
            <button
              key={task.id}
              type="button"
              className="agent-task-window-chip"
              aria-label={`恢复 ${task.title}`}
              onClick={() => restoreAgentTaskWindow(task.id)}
            >
              {task.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
