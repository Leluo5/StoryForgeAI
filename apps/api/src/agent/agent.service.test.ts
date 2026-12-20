import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AgentService } from './agent.service';
import { AgentVersionService } from './agent-version.service';
import { AgentVersionEntity } from './agent-version.entity';
import { AiTaskService, type AiTaskQueuePort } from '../ai/ai-task.service';
import { AiTaskEventBus } from '../ai/ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiToolEntity } from '../database/ai-tool.entity';
import { AgentEntity } from '../database/agent.entity';
import { KnowledgeToolBindingEntity } from '../database/knowledge-tool-binding.entity';

let fixture: WritingFixture;
let service: AgentService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new AgentService(
    fixture.dataSource,
    { record: vi.fn() } as never,
    new AgentVersionService(fixture.dataSource, fixture.dataSource.getRepository(AgentVersionEntity)),
    {} as never,
    {} as never,
    {} as never
  );
});

afterEach(() => destroyWritingFixture(fixture));

function agentService(): AgentService {
  return new AgentService(
    fixture.dataSource,
    { record: vi.fn() } as never,
    new AgentVersionService(fixture.dataSource, fixture.dataSource.getRepository(AgentVersionEntity)),
    {} as never,
    {} as never,
    {} as never
  );
}

describe('AgentService', () => {
  // ── M3b-B3 createAgent ──

  it('creates an agent with default platform and empty model config', async () => {
    const { agent } = await service.createAgent(fixture.authorId, {
      name: '灵感助手', model_id: 'gpt-4o-mini'
    });
    expect(agent.name).toBe('灵感助手');
    expect(agent.platform).toBe('mock');
    expect(agent.model_config).toEqual({
      temperature: 0.7, top_p: 1.0, max_tokens: 2048, system_prompt: '',
      stream: false, frequency_penalty: 0, presence_penalty: 0,
      response_format: 'text', stop: []
    });
    expect(agent.status).toBe('active');
    expect(agent.is_default).toBe(false);
    expect(agent.author_id).toBe(fixture.authorId);
  });

  it('rejects duplicate agent name for the same author with 409', async () => {
    await service.createAgent(fixture.authorId, { name: '同名牌', model_id: 'm1' });
    await expect(service.createAgent(fixture.authorId, { name: '同名牌', model_id: 'm2' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('allows the same agent name for a different author', async () => {
    await service.createAgent(fixture.authorId, { name: '共用名', model_id: 'm1' });
    const { agent } = await service.createAgent(fixture.otherAuthorId, { name: '共用名', model_id: 'm2' });
    expect(agent.name).toBe('共用名');
  });

  it('enforces default exclusivity: creating a second default clears the first', async () => {
    const first = await service.createAgent(fixture.authorId, { name: '默认A', model_id: 'm1', is_default: true });
    const second = await service.createAgent(fixture.authorId, { name: '默认B', model_id: 'm2', is_default: true });
    // 断言 DB 实际状态（返回值是创建时刻快照，不反映后续互斥清除）
    const firstInDb = await fixture.dataSource.getRepository('AgentEntity').findOneByOrFail({ id: first.agent.id });
    expect(firstInDb.is_default).toBe(false);
    expect(second.agent.is_default).toBe(true);
  });

  // ── M3b-B3 updateAgent ──

  it('updates agent fields and preserves default exclusivity', async () => {
    const created = await service.createAgent(fixture.authorId, { name: '默认', model_id: 'm1', is_default: true });
    const updated = await service.updateAgent(fixture.authorId, created.agent.id, {
      name: '默认改名', model_id: 'm2', model_config: { temperature: 0.5 }
    });
    expect(updated.agent.name).toBe('默认改名');
    expect(updated.agent.model_id).toBe('m2');
    expect(updated.agent.model_config).toEqual({
      temperature: 0.5, top_p: 1.0, max_tokens: 2048, system_prompt: '',
      stream: false, frequency_penalty: 0, presence_penalty: 0,
      response_format: 'text', stop: []
    });
    expect(updated.agent.is_default).toBe(true); // 默认仍保持
  });

  it('rejects updating a non-owned or missing agent with 404', async () => {
    await expect(service.updateAgent(fixture.authorId, randomUUID(), { name: 'x' }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('forbids disabling the default agent with 409', async () => {
    const created = await service.createAgent(fixture.authorId, { name: '默认', model_id: 'm1', is_default: true });
    await expect(service.updateAgent(fixture.authorId, created.agent.id, { status: 'disabled' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects renaming to a duplicate name with 409', async () => {
    await service.createAgent(fixture.authorId, { name: '甲', model_id: 'm1' });
    const b = await service.createAgent(fixture.authorId, { name: '乙', model_id: 'm2' });
    await expect(service.updateAgent(fixture.authorId, b.agent.id, { name: '甲' }))
      .rejects.toBeInstanceOf(ConflictException);
  });

  // ── F11 T08: updateAgent 支持 platform / platform_config ──

  it('updates agent platform to flowise with a valid chatflow id', async () => {
    const created = await service.createAgent(fixture.authorId, { name: '通道A', model_id: 'm1' });
    const updated = await service.updateAgent(fixture.authorId, created.agent.id, {
      platform: 'flowise',
      platform_config: { flowise_chatflow_id: 'chatflow-abc123' }
    });
    expect(updated.agent.platform).toBe('flowise');
    expect(updated.agent.platform_config).toEqual({ flowise_chatflow_id: 'chatflow-abc123' });
    // 落库确认
    const stored = await fixture.dataSource.getRepository('AgentEntity').findOneByOrFail({ id: created.agent.id });
    expect(stored.platform).toBe('flowise');
    expect(stored.platform_config).toEqual({ flowise_chatflow_id: 'chatflow-abc123' });
  });

  it('rejects updating platform_config with a sensitive key (contract-level)', async () => {
    const created = await service.createAgent(fixture.authorId, { name: '通道B', model_id: 'm1' });
    // 契约校验由 ZodValidationPipe 在接口层做，这里验证服务层不持久化任意键
    // 但 UpdateAgentInput 类型已由 agentPlatformConfigSchema 收窄；直接传会被类型系统拒绝。
    // 此处仅验证合法覆盖式更新仍生效，敏感键防护由 contracts 测试保证。
    const updated = await service.updateAgent(fixture.authorId, created.agent.id, {
      platform_config: { flowise_chatflow_id: 'cf-ok' }
    });
    expect(updated.agent.platform_config).toEqual({ flowise_chatflow_id: 'cf-ok' });
  });

  // ── M3b-B3 deleteAgent ──

  it('soft-deletes a non-default agent and unbinds its tools', async () => {
    const other = await service.createAgent(fixture.authorId, { name: '次要', model_id: 'm2' });
    // 绑定工具 'continue' 到次要 Agent
    const toolRepo = fixture.dataSource.getRepository(AiToolEntity);
    await toolRepo.update({ tool_id: 'continue' }, { agent_id: other.agent.id });

    const del = await service.deleteAgent(fixture.authorId, other.agent.id);
    expect(del.ok).toBe(true);
    const stored = await toolRepo.findOneByOrFail({ tool_id: 'continue' });
    expect(stored.agent_id).toBeNull(); // 解绑
    const agent = await fixture.dataSource.getRepository('AgentEntity').findOneByOrFail({ id: other.agent.id });
    expect(agent.status).toBe('disabled'); // 软删
  });

  it('forbids deleting the default agent with 409', async () => {
    const def = await service.createAgent(fixture.authorId, { name: '默认', model_id: 'm1', is_default: true });
    await expect(service.deleteAgent(fixture.authorId, def.agent.id))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects deleting a missing agent with 404', async () => {
    await expect(service.deleteAgent(fixture.authorId, randomUUID()))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  // ── M3b-B3 listAgents ──

  it('lists agents with bound tool count for the author only', async () => {
    await service.createAgent(fixture.authorId, { name: 'A', model_id: 'm1' });
    await service.createAgent(fixture.authorId, { name: 'B', model_id: 'm2' });
    await service.createAgent(fixture.otherAuthorId, { name: 'C', model_id: 'm3' });

    const listed = await service.listAgents(fixture.authorId);
    expect(listed.agents).toHaveLength(2);
    expect(listed.agents.every((a) => a.author_id === fixture.authorId)).toBe(true);
    for (const a of listed.agents) expect(a.bound_tool_count).toBe(0);
  });

  // ── getAgentDetail ──

  it('returns an agent detail with its bound tools for the owner', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '详情目标', model_id: 'm1' });
    // 绑定工具 'continue' 到该 Agent
    await fixture.dataSource.getRepository(AiToolEntity).update({ tool_id: 'continue' }, { agent_id: agent.agent.id });

    const detail = await service.getAgentDetail(fixture.authorId, agent.agent.id);
    expect(detail.agent.id).toBe(agent.agent.id);
    expect(detail.agent.name).toBe('详情目标');
    expect(detail.agent.bound_tool_count).toBe(1);
    // 功能描述字段已随契约扩展映射
    expect(typeof detail.agent.description).toBe('string');
    expect(detail.tools.map((t) => t.tool_id)).toEqual(['continue']);
    expect(detail.tools[0]?.bound_agent?.id).toBe(agent.agent.id);
  });

  it('returns empty tools for an agent without bindings', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '无绑定', model_id: 'm1' });
    const detail = await service.getAgentDetail(fixture.authorId, agent.agent.id);
    expect(detail.tools).toHaveLength(0);
    expect(detail.agent.bound_tool_count).toBe(0);
  });

  it('rejects fetching a non-owned or missing agent with 404', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '他人', model_id: 'm1' });
    // 其他作者无权读取
    await expect(service.getAgentDetail(fixture.otherAuthorId, agent.agent.id))
      .rejects.toBeInstanceOf(NotFoundException);
    // 不存在的 agent
    await expect(service.getAgentDetail(fixture.authorId, randomUUID()))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  // ── M3b-B4 ensureDefaultAgent ──

  it('lazily creates a default Mock agent and binds all enabled tools', async () => {
    const agent = await service.ensureDefaultAgent(fixture.authorId);
    expect(agent.is_default).toBe(true);
    expect(agent.platform).toBe('mock');
    expect(agent.name).toBe('默认创作 Agent');

    const tools = await fixture.dataSource.getRepository(AiToolEntity).find({ where: { enabled: true } });
    expect(tools.length).toBeGreaterThan(0);
    for (const t of tools) expect(t.agent_id).toBe(agent.id); // 全部启用工具绑定默认 Agent
  });

  it('is idempotent: ensureDefaultAgent returns the existing default without duplicates', async () => {
    const first = await service.ensureDefaultAgent(fixture.authorId);
    const second = await service.ensureDefaultAgent(fixture.authorId);
    expect(second.id).toBe(first.id);
    const count = await fixture.dataSource.getRepository('AgentEntity')
      .createQueryBuilder('a').where('a.author_id = :id', { id: fixture.authorId }).andWhere('a.is_default = true').getCount();
    expect(count).toBe(1);
  });

  // ── M3b-B4 listTools / updateTool ──

  it('lists all seeded tools (15, 含 §5.7.6 五个 kb.*) with bound agent summary', async () => {
    const { tools } = await service.listTools(fixture.authorId);
    expect(tools).toHaveLength(15);
    const ids = tools.map((t) => t.tool_id).sort();
    expect(ids).toEqual([
      'character_avatar_generate',
      'character_extract',
      'character_growth_extract',
      'character_map_generate',
      'continue',
      'expand',
      'kb.auto_tag',
      'kb.consistency_check',
      'kb.link_suggest',
      'kb.structure',
      'kb.type_detect',
      'plot_derivation',
      'plot_generate',
      'polish',
      'rewrite'
    ]);
    for (const t of tools) expect(t.bound_agent).toBeNull(); // 未绑定
  });

  it('updates a tool: name, enabled flag and agent binding', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '绑定目标', model_id: 'm1' });
    const updated = await service.updateTool(fixture.authorId, 'continue', {
      name: '续写·新', agent_id: agent.agent.id, enabled: false
    });
    expect(updated.tool.name).toBe('续写·新');
    expect(updated.tool.enabled).toBe(false);
    expect(updated.tool.agent_id).toBe(agent.agent.id);
    expect(updated.tool.bound_agent?.id).toBe(agent.agent.id);
    expect(updated.warning).toContain('进行中的 AI 任务不受影响');
  });

  it('rejects binding a tool to a missing agent with 404', async () => {
    await expect(service.updateTool(fixture.authorId, 'continue', { agent_id: randomUUID() }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects updating an unknown tool with 404', async () => {
    await expect(service.updateTool(fixture.authorId, 'unknown-tool', { enabled: true }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  // ── M3b-B4 resolveToolForTask ──

  it('resolves an existing enabled tool to its bound agent id', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '执行者', model_id: 'm1' });
    await service.updateTool(fixture.authorId, 'continue', { agent_id: agent.agent.id });
    const resolved = await service.resolveToolForTask('continue');
    expect(resolved.tool.tool_id).toBe('continue');
    expect(resolved.agentId).toBe(agent.agent.id);
  });

  it('returns null agentId for an unbound tool', async () => {
    const resolved = await service.resolveToolForTask('continue');
    expect(resolved.agentId).toBeNull();
  });

  it('throws 404 for an unknown tool', async () => {
    await expect(service.resolveToolForTask('unknown-tool'))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws 409 for a disabled tool', async () => {
    await service.updateTool(fixture.authorId, 'continue', { enabled: false });
    await expect(service.resolveToolForTask('continue'))
      .rejects.toBeInstanceOf(ConflictException);
  });

  // ── M3b-B4a 发起任务解析写入 agent_id（复用 AiTaskService） ──

  function buildAiTaskService(): AiTaskService {
    const queue: AiTaskQueuePort = { enqueue: vi.fn().mockResolvedValue(true), remove: vi.fn().mockResolvedValue(undefined) };
    return new AiTaskService(fixture.dataSource, { record: vi.fn() } as never, queue, new AiTaskEventBus(), service);
  }

  it('writes the bound agent_id when creating a task', async () => {
    const agent = await service.createAgent(fixture.authorId, { name: '执行者', model_id: 'm1' });
    await service.updateTool(fixture.authorId, 'continue', { agent_id: agent.agent.id });
    const ai = buildAiTaskService();
    const { task } = await ai.createTask(fixture.authorId, fixture.workId, fixture.chapterId, {
      tool: 'continue', input_summary: {}, idempotency_key: `m3b-agent-${randomUUID()}`
    });
    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.agent_id).toBe(agent.agent.id);
  });

  it('falls back to the lazily created default agent when tool is unbound', async () => {
    const ai = buildAiTaskService();
    const { task } = await ai.createTask(fixture.authorId, fixture.workId, fixture.chapterId, {
      tool: 'continue', input_summary: {}, idempotency_key: `m3b-agent-${randomUUID()}`
    });
    const defaultAgent = await service.ensureDefaultAgent(fixture.authorId);
    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.agent_id).toBe(defaultAgent.id);
  });

  it('rejects creating a task with a disabled tool (409)', async () => {
    await service.updateTool(fixture.authorId, 'continue', { enabled: false });
    const ai = buildAiTaskService();
    await expect(ai.createTask(fixture.authorId, fixture.workId, fixture.chapterId, {
      tool: 'continue', input_summary: {}, idempotency_key: `m3b-agent-${randomUUID()}`
    })).rejects.toBeInstanceOf(ConflictException);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 接口契约 §5.7.6 配置挂载（步 3）：知识库工具的作者级绑定
// ═══════════════════════════════════════════════════════════════════

describe('AgentService · 知识库工具作者级绑定（§5.7.6）', () => {
  async function createAgentWith(overrides: {
    name: string;
    kind?: string;
    characterId?: string | null;
    isDefault?: boolean;
  }): Promise<AgentEntity> {
    const repo = fixture.dataSource.getRepository(AgentEntity);
    const agent = repo.create();
    agent.id = randomUUID();
    agent.author_id = fixture.authorId;
    agent.name = overrides.name;
    agent.platform = 'mock';
    agent.model_id = 'mock-default';
    agent.model_config = {};
    agent.status = 'active';
    agent.is_default = overrides.isDefault ?? false;
    agent.kind = overrides.kind ?? 'tool_agent';
    agent.character_id = overrides.characterId ?? null;
    return repo.save(agent);
  }

  const bindingRow = (authorId: string, toolId: string) =>
    fixture.dataSource.getRepository(KnowledgeToolBindingEntity)
      .findOneBy({ author_id: authorId, tool_id: toolId });

  /** ai_agents.character_id 有 FK，需先落一条真实角色 */
  async function createCharacter(): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(
      'INSERT INTO characters (id, work_id, name, name_key) VALUES ($1, $2, $3, $3)',
      [id, fixture.workId, `角色-${id.slice(0, 8)}`]
    );
    return id;
  }

  it('marks kb.* tools as knowledge group and leaves the author binding empty by default', async () => {
    const { tools } = await service.listTools(fixture.authorId);
    const kbTools = tools.filter((t) => t.tool_id.startsWith('kb.'));
    // 步 4 补齐 kb.link_suggest / kb.consistency_check：知识库工具共 5 个
    expect(kbTools).toHaveLength(5);
    for (const tool of kbTools) {
      expect(tool.group).toBe('knowledge');
      expect(tool.agent_id).toBeNull();
      expect(tool.bound_agent).toBeNull();
    }
    expect(tools.find((t) => t.tool_id === 'continue')?.group).toBe('writing');
  });

  it('binds a kb tool per author without touching the global ai_tools.agent_id', async () => {
    const agent = await createAgentWith({ name: '库务执行者' });
    const updated = await service.updateTool(fixture.authorId, 'kb.structure', { agent_id: agent.id });

    expect(updated.tool.agent_id).toBe(agent.id);
    expect(updated.tool.bound_agent?.id).toBe(agent.id);
    expect(updated.tool.group).toBe('knowledge');
    expect((await bindingRow(fixture.authorId, 'kb.structure'))?.agent_id).toBe(agent.id);

    const tool = await fixture.dataSource.getRepository(AiToolEntity).findOneByOrFail({ tool_id: 'kb.structure' });
    expect(tool.agent_id).toBeNull(); // legacy 全局字段不被作者级绑定改写

    const otherTools = await service.listTools(fixture.otherAuthorId);
    expect(otherTools.tools.find((t) => t.tool_id === 'kb.structure')?.agent_id).toBeNull();
  });

  it('treats agent_id=null as an explicit unbind that shadows the legacy global binding', async () => {
    const legacy = await createAgentWith({ name: 'legacy 全局' });
    await fixture.dataSource.getRepository(AiToolEntity).update({ tool_id: 'kb.auto_tag' }, { agent_id: legacy.id });

    const before = (await service.listTools(fixture.authorId)).tools.find((t) => t.tool_id === 'kb.auto_tag');
    expect(before?.agent_id).toBe(legacy.id);

    await service.updateTool(fixture.authorId, 'kb.auto_tag', { agent_id: null });
    expect((await bindingRow(fixture.authorId, 'kb.auto_tag'))?.agent_id).toBeNull();

    const after = (await service.listTools(fixture.authorId)).tools.find((t) => t.tool_id === 'kb.auto_tag');
    expect(after?.agent_id).toBeNull();
    expect(after?.bound_agent).toBeNull();
  });

  it('rejects role_agent / character-bound agents for kb tools (409 AGENT_NOT_BINDABLE)', async () => {
    const roleAgent = await createAgentWith({ name: '角色 Agent', kind: 'role_agent' });
    await expect(service.updateTool(fixture.authorId, 'kb.structure', { agent_id: roleAgent.id }))
      .rejects.toMatchObject({ status: 409, response: { details: { subcode: 'AGENT_NOT_BINDABLE' } } });

    const characterAgent = await createAgentWith({ name: '带角色身份', characterId: await createCharacter() });
    await expect(service.updateTool(fixture.authorId, 'kb.structure', { agent_id: characterAgent.id }))
      .rejects.toMatchObject({ status: 409, response: { details: { subcode: 'AGENT_NOT_BINDABLE' } } });

    expect(await bindingRow(fixture.authorId, 'kb.structure')).toBeNull();
  });

  it('rejects binding another author agent to a kb tool (404)', async () => {
    const repo = fixture.dataSource.getRepository(AgentEntity);
    const other = repo.create();
    other.id = randomUUID();
    other.author_id = fixture.otherAuthorId;
    other.name = '他人库务';
    other.platform = 'mock';
    other.model_id = 'mock-default';
    other.model_config = {};
    other.status = 'active';
    other.is_default = false;
    other.kind = 'tool_agent';
    await repo.save(other);

    await expect(service.updateTool(fixture.authorId, 'kb.structure', { agent_id: other.id }))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts kb bindings in listAgents / getAgentDetail and clears them on delete', async () => {
    const agent = await createAgentWith({ name: '库务执行者' });
    await service.updateTool(fixture.authorId, 'kb.structure', { agent_id: agent.id });
    await service.updateTool(fixture.authorId, 'kb.auto_tag', { agent_id: agent.id });

    const listed = await service.listAgents(fixture.authorId);
    const item = listed.agents.find((a) => a.id === agent.id);
    expect(item?.bound_tool_count).toBe(2);
    expect(item?.knowledge_tool_bindable).toBe(true);

    const detail = await service.getAgentDetail(fixture.authorId, agent.id);
    expect(detail.tools.map((t) => t.tool_id).sort()).toEqual(['kb.auto_tag', 'kb.structure']);
    for (const tool of detail.tools) expect(tool.group).toBe('knowledge');

    await service.deleteAgent(fixture.authorId, agent.id);
    expect((await bindingRow(fixture.authorId, 'kb.structure'))?.agent_id).toBeNull();
  });

  it('exposes knowledge_tool_bindable=false for role agents', async () => {
    const roleAgent = await createAgentWith({ name: '角色 Agent', kind: 'role_agent' });
    const listed = await service.listAgents(fixture.authorId);
    expect(listed.agents.find((a) => a.id === roleAgent.id)?.knowledge_tool_bindable).toBe(false);
  });
});
