import {
  AGENT_TASK_SPECIALIZED_SCOPES,
  type AgentTaskCandidateMode,
  type AgentTaskChannel
} from '@storyforge/contracts';
import {
  AGENT_TASK_CANDIDATE_KIND_LABELS,
  AGENT_TASK_CANDIDATE_MODE_LABELS,
  AGENT_TASK_CANDIDATE_STATUS_LABELS,
  AGENT_TASK_CHANNEL_LABELS,
  AGENT_TASK_CHANNEL_SOURCE_LABELS,
  AGENT_TASK_ENTRY_LABELS,
  AGENT_TASK_MESSAGE_STATUS_LABELS,
  AGENT_TASK_SCOPE_LABELS
} from './agent-task-labels';
import type { AgentTaskWindowState } from './agent-task-window-store';
import './agent-task-window.css';

export interface AgentTaskWindowProps {
  window: AgentTaskWindowState;
  onMinimize: () => void;
  onClose: () => void;
  onDraftChange: (value: string) => void;
  onAgentChange: (agentId: string) => void;
  onChannelChange: (channel: AgentTaskChannel) => void;
  onToggleContextEdit: () => void;
  onContextDraftChange: (value: string) => void;
  onSaveContext: () => void;
  onSend: () => void;
  onGenerateCandidate: (messageId: string, mode: AgentTaskCandidateMode) => void;
  onConfirmCandidate: (candidateId: string) => void;
}

const PENDING_STATUSES: readonly string[] = ['queued', 'running', 'streaming'];

/**
 * Agent 任务浮窗内容区（P3-3）：非模态悬浮窗口。
 * 展示上下文摘要与编辑、消息与流式状态、Agent 选择（首次发送后锁定）、通道切换（下一轮生效）、
 * 回退提示与两类候选操作；状态与数据由宿主通过 props 注入，不直接发请求。
 */
export function AgentTaskWindow({ window: task, ...handlers }: AgentTaskWindowProps) {
  const titleId = `${task.id}-title`;
  const isModelChannel = task.channel === 'model';
  const isSpecialized = (AGENT_TASK_SPECIALIZED_SCOPES as readonly string[]).includes(task.scope);
  const canSubmit = !task.busy && task.draftMessage.trim().length > 0;

  return (
    <section className="agent-task-window" role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <header className="agent-task-window-header">
        <div className="agent-task-window-heading">
          <h2 id={titleId} className="agent-task-window-title">
            {task.title}
          </h2>
          <p className="agent-task-window-meta">
            {AGENT_TASK_SCOPE_LABELS[task.scope]} · {AGENT_TASK_ENTRY_LABELS[task.entry]} ·{' '}
            {AGENT_TASK_CHANNEL_LABELS[task.channel]}（{AGENT_TASK_CHANNEL_SOURCE_LABELS[task.channelSource]}）
          </p>
        </div>
        <div className="agent-task-window-controls">
          <button
            type="button"
            className="agent-task-icon-button"
            aria-label={`最小化 ${task.title}`}
            onClick={handlers.onMinimize}
          >
            –
          </button>
          <button
            type="button"
            className="agent-task-icon-button"
            aria-label={`关闭 ${task.title}`}
            onClick={handlers.onClose}
          >
            ×
          </button>
        </div>
      </header>

      {task.channelSource === 'quota_fallback' && (
        <p className="agent-task-notice" role="status">
          平台用量受限，已回退到模型通道；本任务后续轮次固定使用模型通道。
        </p>
      )}
      {isModelChannel && isSpecialized && (
        <p className="agent-task-notice" role="status">
          当前为模型替代结果：原专用任务不会执行，如需原生执行请切回平台通道后重新提交。
        </p>
      )}

      <div className="agent-task-window-body">
        <div className="agent-task-field-row">
          <label className="agent-task-field-label" htmlFor={`${task.id}-agent`}>
            Agent
          </label>
          {task.availableAgents.length > 0 && !task.agentLocked ? (
            <select
              id={`${task.id}-agent`}
              className="agent-task-select"
              value={task.agentId}
              disabled={task.busy}
              onChange={(event) => handlers.onAgentChange(event.target.value)}
            >
              {task.availableAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          ) : (
            <span id={`${task.id}-agent`} className="agent-task-field-value">
              {task.agentName}
            </span>
          )}
          {task.agentLocked && <span className="agent-task-hint">首次发送后已锁定</span>}
        </div>

        <div className="agent-task-field-row">
          <label className="agent-task-field-label" htmlFor={`${task.id}-channel`}>
            通道
          </label>
          <select
            id={`${task.id}-channel`}
            className="agent-task-select"
            value={task.channel}
            disabled={task.busy}
            onChange={(event) => handlers.onChannelChange(event.target.value as AgentTaskChannel)}
          >
            <option value="platform">{AGENT_TASK_CHANNEL_LABELS.platform}</option>
            <option value="model">{AGENT_TASK_CHANNEL_LABELS.model}</option>
          </select>
          {task.sessionId && <span className="agent-task-hint">下一轮生效</span>}
        </div>

        <div className="agent-task-context">
          <div className="agent-task-context-head">
            <span className="agent-task-field-label">任务上下文</span>
            <button type="button" className="agent-task-link-button" onClick={handlers.onToggleContextEdit}>
              {task.contextEditing ? '收起上下文' : '编辑上下文'}
            </button>
          </div>
          {task.contextEditing ? (
            <div className="agent-task-context-editor">
              <textarea
                className="agent-task-textarea"
                aria-label="任务上下文 JSON"
                rows={5}
                spellCheck={false}
                value={task.contextDraft}
                onChange={(event) => handlers.onContextDraftChange(event.target.value)}
              />
              <button
                type="button"
                className="agent-task-secondary-button"
                disabled={task.busy}
                onClick={handlers.onSaveContext}
              >
                保存上下文
              </button>
            </div>
          ) : (
            <pre className="agent-task-context-preview">
              {Object.keys(task.context).length > 0 ? JSON.stringify(task.context, null, 2) : '暂无上下文'}
            </pre>
          )}
        </div>

        <div className="agent-task-messages" aria-live="polite">
          {task.messages.length === 0 ? (
            <p className="agent-task-empty">描述你希望 Agent 完成的任务；发送后才会创建会话并开始执行。</p>
          ) : (
            task.messages.map((message) => (
              <article
                key={message.id}
                className={`agent-task-message agent-task-message-${message.role}`}
              >
                <header className="agent-task-message-head">
                  <span className="agent-task-message-role">
                    {message.role === 'user' ? '你' : 'Agent'}
                  </span>
                  {message.role === 'assistant' && (
                    <span className="agent-task-message-status">
                      {AGENT_TASK_MESSAGE_STATUS_LABELS[message.status]}
                    </span>
                  )}
                </header>
                {message.role === 'assistant' && message.error && (
                  <p className="agent-task-message-error" role="alert">
                    {message.error.message}
                  </p>
                )}
                {message.content ? (
                  <p className="agent-task-message-content">{message.content}</p>
                ) : message.role === 'assistant' && PENDING_STATUSES.includes(message.status) ? (
                  <p className="agent-task-message-pending" aria-busy="true">
                    生成中…
                  </p>
                ) : null}
                {message.role === 'assistant' && message.status === 'succeeded' && (
                  <div className="agent-task-message-actions">
                    <button
                      type="button"
                      className="agent-task-link-button"
                      disabled={task.busy}
                      onClick={() => handlers.onGenerateCandidate(message.id, 'convert')}
                    >
                      转换当前输出
                    </button>
                    <button
                      type="button"
                      className="agent-task-link-button"
                      disabled={task.busy}
                      onClick={() => handlers.onGenerateCandidate(message.id, 'rerun')}
                    >
                      重新调用 Agent
                    </button>
                  </div>
                )}
              </article>
            ))
          )}
        </div>

        {task.candidates.length > 0 && (
          <div className="agent-task-candidates">
            <p className="agent-task-field-label">候选</p>
            {task.candidates.map((candidate) => (
              <article key={candidate.id} className="agent-task-candidate">
                <header className="agent-task-candidate-head">
                  <span>
                    {AGENT_TASK_CANDIDATE_KIND_LABELS[candidate.kind]} ·{' '}
                    {AGENT_TASK_CANDIDATE_MODE_LABELS[candidate.mode]}
                  </span>
                  <span className="agent-task-candidate-status">
                    {AGENT_TASK_CANDIDATE_STATUS_LABELS[candidate.status]}
                  </span>
                </header>
                {candidate.kind === 'specialized_draft' && isModelChannel && (
                  <p className="agent-task-hint">模型替代草案：确认后仅保存草案，原专用任务未执行。</p>
                )}
                {candidate.status === 'pending' && (
                  <button
                    type="button"
                    className="agent-task-primary-button"
                    disabled={task.busy}
                    onClick={() => handlers.onConfirmCandidate(candidate.id)}
                  >
                    {candidate.kind === 'specialized_draft' && isModelChannel
                      ? '保存模型替代草案（原专用任务未执行）'
                      : '确认候选'}
                  </button>
                )}
              </article>
            ))}
          </div>
        )}

        {task.error && (
          <p className="agent-task-error" role="alert">
            {task.error}
          </p>
        )}
      </div>

      <form
        className="agent-task-composer"
        onSubmit={(event) => {
          event.preventDefault();
          handlers.onSend();
        }}
      >
        <textarea
          className="agent-task-textarea"
          aria-label="输入任务消息"
          placeholder="输入要交给 Agent 的任务或补充要求…"
          rows={2}
          value={task.draftMessage}
          disabled={task.busy}
          onChange={(event) => handlers.onDraftChange(event.target.value)}
        />
        <button type="submit" className="agent-task-primary-button" disabled={!canSubmit}>
          {task.sessionId ? '发送' : '开始任务'}
        </button>
      </form>
    </section>
  );
}
