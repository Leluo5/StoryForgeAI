import { ApiError } from '../api/client';
import type { AgentListItem, AiToolListItem, AiToolGroup } from '@storyforge/contracts';

// 知识库工具绑定（接口契约 §5.7.6 · 步 3 / 挂载设计 §3.3 配置挂载）
// 作者级绑定：工具按 group 分 writing / knowledge；知识库工具的候选 Agent 必须是
// knowledge_tool_bindable=true（D29 角色 Agent 不可绑定）；解绑即提交 agent_id: null。

/** 工具分组：优先服务端 group，缺失（旧服务端）时按 kb. 前缀兜底 */
export function toolGroupOf(tool: Pick<AiToolListItem, 'tool_id' | 'group'>): AiToolGroup {
  if (tool.group) return tool.group;
  return tool.tool_id.startsWith('kb.') ? 'knowledge' : 'writing';
}

export function isKnowledgeTool(tool: Pick<AiToolListItem, 'tool_id' | 'group'>): boolean {
  return toolGroupOf(tool) === 'knowledge';
}

/** 按分组拆工具，保持服务端顺序（组内顺序不变） */
export function splitToolsByGroup<T extends Pick<AiToolListItem, 'tool_id' | 'group'>>(
  tools: T[]
): { writing: T[]; knowledge: T[] } {
  return {
    writing: tools.filter((tool) => toolGroupOf(tool) === 'writing'),
    knowledge: tools.filter((tool) => toolGroupOf(tool) === 'knowledge')
  };
}

/**
 * D29：角色身份 Agent（role_agent 或 character_id 非空）不可绑定/执行知识库工具。
 * 服务端始终返回 knowledge_tool_bindable；缺失（旧服务端）时按 character_id 兜底。
 */
export function isKnowledgeBindableAgent(agent: AgentListItem): boolean {
  if (agent.knowledge_tool_bindable !== undefined) return agent.knowledge_tool_bindable;
  return !agent.character_id;
}

/** 知识库工具的可选 Agent 候选：只保留可绑定的 Agent（角色 Agent 不出现） */
export function knowledgeAgentCandidates(agents: AgentListItem[]): AgentListItem[] {
  return agents.filter(isKnowledgeBindableAgent);
}

/** 候选下拉文案：名称 + 已绑定工具数，便于作者判断执行者负载 */
export function agentCandidateLabel(agent: AgentListItem): string {
  return `${agent.name}（${agent.bound_tool_count} 个工具）`;
}

const KNOWLEDGE_BINDING_ERROR: Record<string, string> = {
  AGENT_NOT_BINDABLE: '该 Agent 是角色 Agent，不能绑定知识库工具，请改选其他 Agent',
  TOOL_DISABLED: '工具已停用，无法绑定 Agent'
};

/** 业务子码：外层 code 由 HTTP 状态映射，知识库绑定错误在 details.subcode（§5.7.6） */
export function knowledgeBindSubcode(cause: unknown): string | undefined {
  if (!(cause instanceof ApiError)) return undefined;
  const details = cause.details as { subcode?: unknown; code?: unknown } | undefined;
  if (details && typeof details.subcode === 'string') return details.subcode;
  if (details && typeof details.code === 'string') return details.code;
  return cause.code;
}

/** 绑定 / 解绑失败提示：已知子码给可读文案，其余沿用服务端 message */
export function knowledgeBindingErrorMessage(cause: unknown, fallback = '知识库工具绑定失败'): string {
  const subcode = knowledgeBindSubcode(cause);
  if (subcode && KNOWLEDGE_BINDING_ERROR[subcode]) return KNOWLEDGE_BINDING_ERROR[subcode];
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback;
}
