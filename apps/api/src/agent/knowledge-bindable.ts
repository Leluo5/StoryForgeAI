import type { AgentEntity } from '../database/agent.entity';

/**
 * 知识库工具判定（接口契约 §5.7.6）：kb. 前缀为库务工具命名空间，其余为写作工具。
 */
export function isKnowledgeToolId(toolId: string): boolean {
  return toolId.startsWith('kb.');
}

/**
 * D29（挂载设计 §7.1）：角色身份 Agent 不得绑定/执行知识库工具。
 * role_agent 或已匹配角色身份（character_id 非空）均为 false，其余 kind 可作库务执行者。
 */
export function isKnowledgeBindableAgent(
  agent: Pick<AgentEntity, 'kind' | 'character_id'>
): boolean {
  return agent.kind !== 'role_agent' && !agent.character_id;
}
