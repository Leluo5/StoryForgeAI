import { useState } from 'react';
import { AiTaskPanel } from '../ai/ai-task-panel';
import { isAgentTaskWindowEnabled } from './agent-task-entry-adapter';
import { AgentTaskEntryPanel } from './agent-task-entry-panel';

export interface AgentTaskEntrySwitchProps {
  workId: string;
  chapterId: string;
}

/**
 * 工作台 AI 面板入口互斥（P3-4）：
 * - agent.taskWindow 关闭（默认）：保持既有 AiTaskPanel 行为，零新增请求；
 * - 开启：隐藏旧 AI 任务面板入口，展示浮窗入口与任务记录，旧记录只读保留。
 */
export function AgentTaskEntrySwitch({ workId, chapterId }: AgentTaskEntrySwitchProps) {
  const [enabled] = useState(() => isAgentTaskWindowEnabled());
  if (!enabled) return <AiTaskPanel workId={workId} chapterId={chapterId} />;
  return (
    <AgentTaskEntryPanel
      workId={workId}
      chapterId={chapterId}
      entry="workbench"
      scope="chapter"
      title="AI 创作"
      context={{ work_id: workId, chapter_id: chapterId }}
    />
  );
}
