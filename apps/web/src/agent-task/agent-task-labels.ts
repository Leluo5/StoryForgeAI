import type {
  AgentTaskCandidateKind,
  AgentTaskCandidateMode,
  AgentTaskCandidateStatus,
  AgentTaskChannel,
  AgentTaskChannelSource,
  AgentTaskEntry,
  AgentTaskMessageStatus,
  AgentTaskScope
} from '@storyforge/contracts';

// 浮窗文案映射（中文界面唯一来源，避免组件内硬编码中文散落）

export const AGENT_TASK_SCOPE_LABELS: Record<AgentTaskScope, string> = {
  chapter: '章节续写',
  editor: '选区改写',
  plot: '剧情推演',
  character: '角色生成',
  role_profile: '角色资料',
  workflow_run: '工作流运行',
  character_map: '角色建图',
  knowledge_job: '知识库库务'
};

export const AGENT_TASK_ENTRY_LABELS: Record<AgentTaskEntry, string> = {
  editor: '编辑器',
  workbench: '工作台',
  plot: '剧情',
  character: '角色',
  knowledge: '知识库'
};

export const AGENT_TASK_CHANNEL_LABELS: Record<AgentTaskChannel, string> = {
  platform: '平台通道',
  model: '模型通道'
};

export const AGENT_TASK_CHANNEL_SOURCE_LABELS: Record<AgentTaskChannelSource, string> = {
  default_platform: '默认平台',
  manual_platform: '手动切回平台',
  manual_model: '手动切换模型',
  quota_fallback: '平台限额回退'
};

export const AGENT_TASK_MESSAGE_STATUS_LABELS: Record<AgentTaskMessageStatus, string> = {
  queued: '排队中',
  running: '执行中',
  streaming: '生成中',
  succeeded: '已完成',
  failed: '失败'
};

export const AGENT_TASK_CANDIDATE_MODE_LABELS: Record<AgentTaskCandidateMode, string> = {
  convert: '转换当前输出',
  rerun: '重新调用 Agent'
};

export const AGENT_TASK_CANDIDATE_KIND_LABELS: Record<AgentTaskCandidateKind, string> = {
  generation: '生成任务候选',
  specialized_draft: '专用任务草案'
};

export const AGENT_TASK_CANDIDATE_STATUS_LABELS: Record<AgentTaskCandidateStatus, string> = {
  pending: '待确认',
  confirmed: '已确认',
  failed: '已失败'
};
