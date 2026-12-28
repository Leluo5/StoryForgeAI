import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import type { UpsertModelBindingInput } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AgentEntity } from '../database/agent.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { SiteConfigEntity } from '../database/site-config.entity';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { AuditService } from '../revision/audit.service';
import { ModelService } from './model.service';
import { ModelBindingService } from './model-binding.service';
import { ModelResolutionService } from './model-resolution.service';

let fixture: WritingFixture;
let resolution: ModelResolutionService;
let binding: ModelBindingService;
let models: ModelService;
let gpt4o: string;
let deepseek: string;

beforeEach(async () => {
  fixture = await createWritingFixture();
  const audit = new AuditService(fixture.dataSource);
  models = new ModelService(fixture.dataSource, audit);
  binding = new ModelBindingService(fixture.dataSource, audit);
  resolution = new ModelResolutionService(fixture.dataSource);

  gpt4o = (await models.createModel(fixture.authorId, {
    name: 'GPT-4o', provider: 'openai', model_id: 'gpt-4o', status: 'active'
  })).id;
  deepseek = (await models.createModel(fixture.authorId, {
    name: 'DeepSeek', provider: 'deepseek', model_id: 'deepseek-chat', status: 'active'
  })).id;
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function setWork(workId: string, modelCatalogId: string): Promise<void> {
  await binding.upsertModelBinding(fixture.authorId, {
    scope: 'work', work_id: workId, model_catalog_id: modelCatalogId
  } as UpsertModelBindingInput);
}

async function setGlobal(modelCatalogId: string): Promise<void> {
  await binding.upsertModelBinding(fixture.authorId, {
    scope: 'global', model_catalog_id: modelCatalogId
  } as UpsertModelBindingInput);
}

async function setBuiltIn(workId: string, functionKey: string, modelCatalogId: string): Promise<void> {
  await binding.upsertModelBinding(fixture.authorId, {
    scope: 'function', function_key: functionKey, work_id: workId, model_catalog_id: modelCatalogId
  } as UpsertModelBindingInput);
}

async function createAgent(overrides: Partial<AgentEntity> = {}): Promise<AgentEntity> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  return repo.save(repo.create({
    id: randomUUID(),
    author_id: fixture.authorId,
    name: '解析测试 Agent',
    platform: 'mock',
    model_id: '',
    ...overrides
  }));
}

async function createWorkflow(overrides: Partial<WorkflowEntity> = {}): Promise<WorkflowEntity> {
  const repo = fixture.dataSource.getRepository(WorkflowEntity);
  return repo.save(repo.create({
    id: randomUUID(),
    author_id: fixture.authorId,
    name: '解析测试工作流',
    platform: 'flowise',
    llm_config: {},
    ...overrides
  }));
}

describe('ModelResolutionService', () => {
  // ── 内置功能解析 ──

  it('resolves built-in function binding over work binding over global binding', async () => {
    await setGlobal(gpt4o);
    await setWork(fixture.workId, deepseek);
    await setBuiltIn(fixture.workId, 'plot', gpt4o);

    // plot：功能级命中
    const plot = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'plot');
    expect(plot.model_id).toBe('gpt-4o');
    expect(plot.source_scope).toBe('function');
    expect(plot.source_ref).toBe('plot');

    // chapter：功能级缺失 → 作品级
    const chapter = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(chapter.model_id).toBe('deepseek-chat');
    expect(chapter.source_scope).toBe('work');
    expect(chapter.source_ref).toBe(fixture.workId);
  });

  it('falls back to global when no work binding exists', async () => {
    await setGlobal(deepseek);
    const result = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(result.model_id).toBe('deepseek-chat');
    expect(result.source_scope).toBe('global');
  });

  it('skips disabled model and falls back to next layer with fallback_reasons', async () => {
    await setGlobal(deepseek);
    await setWork(fixture.workId, gpt4o);
    await models.updateModel(fixture.authorId, gpt4o, { status: 'disabled' });

    const result = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(result.model_id).toBe('deepseek-chat');
    expect(result.source_scope).toBe('global');
    expect(result.fallback_reasons).toContainEqual({ scope: 'work', reason: 'model_disabled' });
  });

  it('throws MODEL_NOT_CONFIGURED when no layer resolves and no legacy config', async () => {
    await expect(resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter'))
      .rejects.toMatchObject({ response: { code: 'MODEL_NOT_CONFIGURED' } });
  });

  // ── Agent 解析 ──

  it('resolves agent instance binding, preferring its work when no instance binding exists', async () => {
    await setGlobal(deepseek);
    await setWork(fixture.workId, gpt4o);
    const agent = await createAgent({ project_id: fixture.workId });

    // 无实例绑定 → 按 agent.project_id 走作品级
    const resolved = await resolution.resolveAgent(fixture.authorId, agent.id);
    expect(resolved.model_id).toBe('gpt-4o');
    expect(resolved.source_scope).toBe('work');

    // 有实例绑定 → 实例优先
    await binding.upsertModelBinding(fixture.authorId, {
      scope: 'function', function_key: 'agent', target_id: agent.id, model_catalog_id: deepseek
    } as UpsertModelBindingInput);
    const withInstance = await resolution.resolveAgent(fixture.authorId, agent.id);
    expect(withInstance.model_id).toBe('deepseek-chat');
    expect(withInstance.source_scope).toBe('function');
    expect(withInstance.source_ref).toBe(agent.id);
  });

  it('rejects resolution for another author\u2019s agent with 404', async () => {
    await createAgent(); // 作者自己的 Agent
    const otherAgent = await createAgent({
      author_id: fixture.otherAuthorId,
      name: '他人 Agent'
    });
    await expect(resolution.resolveAgent(fixture.authorId, otherAgent.id))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('prefers legacy agent.model_id over work binding when present (legacy function config)', async () => {
    // §4.2：旧功能级配置在新功能绑定缺失时优先于新作品级/新全局级参与。
    await setGlobal(deepseek);
    await setWork(fixture.workId, gpt4o);
    const agent = await createAgent({ project_id: fixture.workId, model_id: 'legacy-agent-model' });

    const resolved = await resolution.resolveAgent(fixture.authorId, agent.id);
    expect(resolved.model_id).toBe('legacy-agent-model');
    expect(resolved.source_scope).toBe('function'); // legacy 功能级
  });

  // ── 工作流解析 ──

  it('resolves workflow instance binding, preferring its work', async () => {
    await setGlobal(deepseek);
    await setWork(fixture.workId, gpt4o);
    const wf = await createWorkflow({ work_id: fixture.workId });

    const resolved = await resolution.resolveWorkflow(fixture.authorId, wf.id);
    expect(resolved.model_id).toBe('gpt-4o');
    expect(resolved.source_scope).toBe('work');

    await binding.upsertModelBinding(fixture.authorId, {
      scope: 'function', function_key: 'workflow', target_id: wf.id, model_catalog_id: deepseek
    } as UpsertModelBindingInput);
    const withInstance = await resolution.resolveWorkflow(fixture.authorId, wf.id);
    expect(withInstance.model_id).toBe('deepseek-chat');
    expect(withInstance.source_scope).toBe('function');
  });

  // ── 知识库解析 ──

  it('resolves knowledge_agent binding over global, and does not read work-level binding', async () => {
    await setGlobal(gpt4o);
    await setWork(fixture.workId, deepseek);
    await binding.upsertModelBinding(fixture.authorId, {
      scope: 'knowledge_agent', model_catalog_id: deepseek
    } as UpsertModelBindingInput);

    // 知识库：knowledge_agent 命中，忽略作品级
    const resolved = await resolution.resolveKnowledgeAgent(fixture.authorId);
    expect(resolved.model_id).toBe('deepseek-chat');
    expect(resolved.source_scope).toBe('knowledge_agent');
  });

  it('knowledge resolution falls back to global and ignores work binding', async () => {
    await setGlobal(gpt4o);
    await setWork(fixture.workId, deepseek);
    const resolved = await resolution.resolveKnowledgeAgent(fixture.authorId);
    expect(resolved.model_id).toBe('gpt-4o');
    expect(resolved.source_scope).toBe('global');
  });

  // ── legacy 兜底 ──

  it('falls back to legacy site_config.llm_config.model when no binding resolves', async () => {
    const siteRepo = fixture.dataSource.getRepository(SiteConfigEntity);
    let site = await siteRepo.findOneBy({ author_id: fixture.authorId });
    if (!site) {
      site = siteRepo.create({ id: randomUUID(), author_id: fixture.authorId });
    }
    site.llm_config = { ...(site.llm_config ?? {}), model: 'legacy-model' };
    await siteRepo.save(site);

    const result = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(result.model_id).toBe('legacy-model');
    expect(result.source_scope).toBe('legacy');
    expect(result.provider).toBe('other');
  });

  it('legacy unmatched records fallback_reason and throws MODEL_NOT_CONFIGURED', async () => {
    await expect(resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter'))
      .rejects.toMatchObject({ response: { code: 'MODEL_NOT_CONFIGURED' } });
  });

  // ── connection_type 补充（cURL 条目 → curl_openai_chat，普通条目 → provider） ──

  async function attachCurlConnection(modelCatalogId: string): Promise<void> {
    const repo = fixture.dataSource.getRepository(ModelConnectionEntity);
    const conn = repo.create();
    conn.id = randomUUID();
    conn.model_catalog_id = modelCatalogId;
    conn.connection_type = 'curl_openai_chat';
    conn.template_ciphertext = 'test-ciphertext';
    conn.key_version = 1;
    conn.summary = {
      method: 'POST',
      host: 'api.example.com',
      path: '/chat/completions',
      headers: ['authorization', 'content-type'],
      body_fields: ['model', 'messages'],
      model: 'curl-model',
      auth: 'bearer',
      has_credential: true
    };
    await repo.save(conn);
  }

  it('returns curl_openai_chat connection_type when the resolved model has a cURL connection', async () => {
    await setGlobal(gpt4o);
    await attachCurlConnection(gpt4o);

    const result = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(result.model_id).toBe('gpt-4o');
    expect(result.connection_type).toBe('curl_openai_chat');
  });

  it('returns provider connection_type for a plain provider model entry', async () => {
    await setGlobal(deepseek);

    const result = await resolution.resolveBuiltIn(fixture.authorId, fixture.workId, 'chapter');
    expect(result.model_id).toBe('deepseek-chat');
    expect(result.connection_type).toBe('provider');
  });
});
