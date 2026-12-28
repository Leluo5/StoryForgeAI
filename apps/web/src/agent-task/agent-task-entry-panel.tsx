import { useState } from 'react';
import type { AgentTaskEntry, AgentTaskScope } from '@storyforge/contracts';
import { describeEntryLaunchFailure, launchAgentTaskEntry } from './agent-task-entry-adapter';
import { AgentTaskRecords } from './agent-task-records';
import { AGENT_TASK_SCOPE_LABELS } from './agent-task-labels';

export interface AgentTaskEntryPanelProps {
  workId: string;
  chapterId?: string | null;
  entry: AgentTaskEntry;
  scope: AgentTaskScope;
  title?: string;
  /** 入口默认预填的任务指令（可在浮窗内继续修改） */
  defaultInstruction?: string;
  /** 入口自动继承的上下文（可见可编辑，不回写原作品数据） */
  context?: Record<string, unknown>;
}

/**
 * 开关开启态的工作台入口（P3-4）：旧 AI 任务面板入口隐藏，
 * 由作者触发后打开浮窗并预填指令与上下文；浮窗等待发送，不自动发起调用。
 * 下方保留 Agent 任务记录（P3-5）与旧 AI 任务记录只读入口。
 */
export function AgentTaskEntryPanel({
  workId,
  chapterId,
  entry,
  scope,
  title,
  defaultInstruction = '',
  context
}: AgentTaskEntryPanelProps) {
  const [instruction, setInstruction] = useState(defaultInstruction);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function open(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const result = await launchAgentTaskEntry({
        scope,
        entry,
        title: title ?? `${AGENT_TASK_SCOPE_LABELS[scope]} · Agent 任务`,
        workId,
        chapterId: chapterId ?? null,
        context: {
          ...(context ?? {}),
          ...(workId ? { work_id: workId } : {}),
          ...(chapterId ? { chapter_id: chapterId } : {})
        },
        prefillMessage: instruction.trim()
      });
      if (!result.opened) setNotice(describeEntryLaunchFailure(result));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="agent-task-entry-panel">
      <h2>{title ?? 'AI 创作'}</h2>
      <p className="agent-task-hint">Agent 任务浮窗已开启：点击下方按钮打开浮窗，确认指令后再发送。</p>
      <label className="agent-task-field-label" htmlFor={`agent-task-entry-${entry}-${scope}`}>
        补充说明（可选）
      </label>
      <textarea
        id={`agent-task-entry-${entry}-${scope}`}
        className="agent-task-textarea"
        rows={3}
        value={instruction}
        placeholder="例如：让主角在雨中第一次遇见对手……"
        onChange={(event) => setInstruction(event.target.value)}
      />
      <button type="button" className="agent-task-primary-button" disabled={busy} onClick={() => void open()}>
        {busy ? '打开中…' : '打开 Agent 任务浮窗'}
      </button>
      {notice && (
        <p className="agent-task-error" role="alert">
          {notice}
        </p>
      )}
      <AgentTaskRecords
        workId={workId}
        chapterId={chapterId ?? null}
        entry={entry}
        scope={scope}
        showLegacyRecords
      />
    </div>
  );
}
