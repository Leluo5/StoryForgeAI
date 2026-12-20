import { describe, expect, it } from 'vitest';
import type { AgentListItem, AiToolListItem } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  agentCandidateLabel,
  isKnowledgeBindableAgent,
  isKnowledgeTool,
  knowledgeAgentCandidates,
  knowledgeBindSubcode,
  knowledgeBindingErrorMessage,
  splitToolsByGroup,
  toolGroupOf
} from './knowledge-tool-binding';

const MODEL_CONFIG = {
  temperature: 0.7, top_p: 1.0, max_tokens: 2048, system_prompt: '',
  stream: false, frequency_penalty: 0, presence_penalty: 0, response_format: 'text' as const, stop: []
};

function agent(overrides: Partial<AgentListItem> = {}): AgentListItem {
  return {
    id: 'agent-1', author_id: 'author-1', name: '库务助手', platform: 'mock', platform_config: {},
    model_id: 'gpt-4o-mini', model_config: MODEL_CONFIG, status: 'active', is_default: false,
    description: '', character_id: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
    bound_tool_count: 0,
    ...overrides
  };
}

function tool(toolId: string, overrides: Partial<AiToolListItem> = {}): AiToolListItem {
  return {
    id: `id-${toolId}`, tool_id: toolId, name: toolId, description: null, agent_id: null, enabled: true,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
    bound_agent: null,
    ...overrides
  };
}

describe('toolGroupOf', () => {
  it('prefers the server group field', () => {
    expect(toolGroupOf(tool('kb.auto_tag', { group: 'knowledge' }))).toBe('knowledge');
    expect(toolGroupOf(tool('continue', { group: 'writing' }))).toBe('writing');
  });

  it('falls back to the kb. prefix when group is absent (old server)', () => {
    expect(toolGroupOf(tool('kb.structure'))).toBe('knowledge');
    expect(toolGroupOf(tool('continue'))).toBe('writing');
    expect(isKnowledgeTool(tool('kb.auto_tag'))).toBe(true);
    expect(isKnowledgeTool(tool('continue'))).toBe(false);
  });
});

describe('splitToolsByGroup', () => {
  it('splits tools into writing and knowledge while keeping order', () => {
    const grouped = splitToolsByGroup([
      tool('continue', { group: 'writing' }),
      tool('kb.auto_tag', { group: 'knowledge' }),
      tool('polish', { group: 'writing' }),
      tool('kb.type_detect', { group: 'knowledge' })
    ]);
    expect(grouped.writing.map((item) => item.tool_id)).toEqual(['continue', 'polish']);
    expect(grouped.knowledge.map((item) => item.tool_id)).toEqual(['kb.auto_tag', 'kb.type_detect']);
  });
});

describe('isKnowledgeBindableAgent', () => {
  it('follows knowledge_tool_bindable from the server', () => {
    expect(isKnowledgeBindableAgent(agent({ knowledge_tool_bindable: true }))).toBe(true);
    expect(isKnowledgeBindableAgent(agent({ knowledge_tool_bindable: false }))).toBe(false);
  });

  it('falls back to character_id when the field is missing (D29)', () => {
    expect(isKnowledgeBindableAgent(agent({ character_id: null }))).toBe(true);
    expect(isKnowledgeBindableAgent(agent({ character_id: 'char-1' }))).toBe(false);
  });

  it('filters role agents out of the candidate list only', () => {
    const candidates = knowledgeAgentCandidates([
      agent({ id: 'agent-1', knowledge_tool_bindable: true }),
      agent({ id: 'agent-role', character_id: 'char-1', knowledge_tool_bindable: false })
    ]);
    expect(candidates.map((item) => item.id)).toEqual(['agent-1']);
  });
});

describe('agentCandidateLabel', () => {
  it('shows the bound tool count next to the agent name', () => {
    expect(agentCandidateLabel(agent({ name: '库务助手', bound_tool_count: 3 }))).toBe('库务助手（3 个工具）');
  });
});

describe('knowledgeBindingErrorMessage', () => {
  it('returns a readable message for the 409 AGENT_NOT_BINDABLE subcode', () => {
    const cause = new ApiError(409, 'CONFLICT', '角色 Agent 不能绑定知识库工具', { subcode: 'AGENT_NOT_BINDABLE' }, 'req-1');
    expect(knowledgeBindSubcode(cause)).toBe('AGENT_NOT_BINDABLE');
    expect(knowledgeBindingErrorMessage(cause)).toBe('该 Agent 是角色 Agent，不能绑定知识库工具，请改选其他 Agent');
  });

  it('reads details.code and the outer code as fallbacks', () => {
    expect(knowledgeBindSubcode(new ApiError(409, 'CONFLICT', 'x', { code: 'TOOL_DISABLED' }, 'r'))).toBe('TOOL_DISABLED');
    expect(knowledgeBindSubcode(new ApiError(409, 'AGENT_NOT_BINDABLE', 'x', undefined, 'r'))).toBe('AGENT_NOT_BINDABLE');
  });

  it('keeps the server message for unknown subcodes and falls back for empty errors', () => {
    expect(knowledgeBindingErrorMessage(new ApiError(500, 'INTERNAL', '服务器开小差', {}, 'r'))).toBe('服务器开小差');
    expect(knowledgeBindingErrorMessage(new Error('网络中断'))).toBe('网络中断');
    expect(knowledgeBindingErrorMessage({})).toBe('知识库工具绑定失败');
    expect(knowledgeBindingErrorMessage({}, '工具配置保存失败')).toBe('工具配置保存失败');
  });
});
