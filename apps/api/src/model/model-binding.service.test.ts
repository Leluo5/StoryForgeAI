import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { UpsertModelBindingInput } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AgentEntity } from '../database/agent.entity';
import { AuditService } from '../revision/audit.service';
import { ModelService } from './model.service';
import { ModelBindingService } from './model-binding.service';

let fixture: WritingFixture;
let service: ModelBindingService;
let modelService: ModelService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  const audit = new AuditService(fixture.dataSource);
  modelService = new ModelService(fixture.dataSource, audit);
  service = new ModelBindingService(fixture.dataSource, audit);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function createModel(modelId = 'gpt-4o-mini'): Promise<string> {
  const model = await modelService.createModel(fixture.authorId, {
    name: `模型 ${modelId}`,
    provider: 'openai',
    model_id: modelId,
    status: 'active'
  });
  return model.id;
}

function upsert(overrides: Record<string, unknown> = {}): UpsertModelBindingInput {
  return { scope: 'global', model_catalog_id: '00000000-0000-4000-8000-000000000000', ...overrides } as UpsertModelBindingInput;
}

describe('ModelBindingService', () => {
  // ── upsertModelBinding ──

  it('creates a global binding', async () => {
    const modelId = await createModel();
    const binding = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    expect(binding.scope).toBe('global');
    expect(binding.model_catalog_id).toBe(modelId);
    expect(binding.work_id).toBeNull();
    expect(binding.author_id).toBe(fixture.authorId);
  });

  it('upserts the same global binding in place (no duplicate row)', async () => {
    const modelId = await createModel();
    const first = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    const second = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    expect(second.id).toBe(first.id);
    const list = await service.listBindings(fixture.authorId, { scope: 'global' });
    expect(list.total).toBe(1);
  });

  it('rejects a disabled model with 409 MODEL_DISABLED', async () => {
    const modelId = await createModel();
    await modelService.updateModel(fixture.authorId, modelId, { status: 'disabled' });
    await expect(service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId })))
      .rejects.toMatchObject({ response: { code: 'MODEL_DISABLED' } });
    await expect(service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId })))
      .rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a model that belongs to another author with 404', async () => {
    const otherModel = await modelService.createModel(fixture.otherAuthorId, {
      name: '其他作者模型',
      model_id: 'other-model'
    });
    await expect(service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: otherModel.id })))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('creates a work binding and rejects another work of another author', async () => {
    const modelId = await createModel();
    const binding = await service.upsertModelBinding(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      model_catalog_id: modelId
    } as UpsertModelBindingInput);
    expect(binding.work_id).toBe(fixture.workId);

    // 构造他人作品：他人作者新建作品
    const { WorkService } = await import('../writing/work.service');
    const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他人作品',
      description: ''
    });
    await expect(
      service.upsertModelBinding(fixture.authorId, {
        scope: 'work',
        work_id: otherWork.work.id,
        model_catalog_id: modelId
      } as UpsertModelBindingInput)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('creates a built-in function binding keyed by (work_id, function_key)', async () => {
    const modelId = await createModel();
    const binding = await service.upsertModelBinding(fixture.authorId, {
      scope: 'function',
      function_key: 'plot',
      work_id: fixture.workId,
      model_catalog_id: modelId
    } as UpsertModelBindingInput);
    expect(binding.function_key).toBe('plot');
    expect(binding.target_id).toBeNull();
  });

  it('creates an agent instance binding and validates agent ownership', async () => {
    const modelId = await createModel();
    const agentRepo = fixture.dataSource.getRepository(AgentEntity);
    const agent = await agentRepo.save(agentRepo.create({
      id: '11111111-1111-4111-8111-111111111111',
      author_id: fixture.authorId,
      name: '测试 Agent',
      platform: 'mock',
      model_id: 'gpt-4o-mini'
    }));

    const binding = await service.upsertModelBinding(fixture.authorId, {
      scope: 'function',
      function_key: 'agent',
      target_id: agent.id,
      model_catalog_id: modelId
    } as UpsertModelBindingInput);
    expect(binding.target_id).toBe(agent.id);
    expect(binding.work_id).toBeNull();

    // 他人 Agent：404（不泄露存在性）
    const otherAgent = await agentRepo.save(agentRepo.create({
      id: '22222222-2222-4222-8222-222222222222',
      author_id: fixture.otherAuthorId,
      name: '他人 Agent',
      platform: 'mock',
      model_id: 'gpt-4o-mini'
    }));
    await expect(
      service.upsertModelBinding(fixture.authorId, {
        scope: 'function',
        function_key: 'agent',
        target_id: otherAgent.id,
        model_catalog_id: modelId
      } as UpsertModelBindingInput)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('creates a knowledge_agent binding', async () => {
    const modelId = await createModel();
    const binding = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId, scope: 'knowledge_agent' }));
    expect(binding.scope).toBe('knowledge_agent');
  });

  // ── listBindings ──

  it('lists bindings scoped to the author with scope filtering and pagination', async () => {
    const modelId = await createModel();
    const otherModel = await modelService.createModel(fixture.otherAuthorId, {
      name: '其他作者模型 3',
      model_id: 'other-m3'
    });
    await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    await service.upsertModelBinding(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      model_catalog_id: modelId
    } as UpsertModelBindingInput);
    await service.upsertModelBinding(fixture.otherAuthorId, upsert({ model_catalog_id: otherModel.id }));

    const all = await service.listBindings(fixture.authorId, {});
    expect(all.total).toBe(2);
    const globalOnly = await service.listBindings(fixture.authorId, { scope: 'global' });
    expect(globalOnly.total).toBe(1);
    const workOnly = await service.listBindings(fixture.authorId, { work_id: fixture.workId });
    expect(workOnly.total).toBe(1);
    expect(workOnly.page_size).toBe(20);
  });

  // ── deleteBinding ──

  it('deletes an owned binding and 404s for another author\u2019s binding', async () => {
    const modelId = await createModel();
    const mine = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    const otherModel = await modelService.createModel(fixture.otherAuthorId, {
      name: '其他作者模型 2',
      model_id: 'other-m2'
    });
    await service.upsertModelBinding(fixture.otherAuthorId, upsert({ model_catalog_id: otherModel.id }));

    await expect(service.deleteBinding(fixture.otherAuthorId, mine.id)).rejects.toBeInstanceOf(NotFoundException);
    const result = await service.deleteBinding(fixture.authorId, mine.id);
    expect(result.deleted).toBe(true);
    const list = await service.listBindings(fixture.authorId, {});
    expect(list.total).toBe(0);
  });

  // ── 审计 ──

  it('writes audit logs for create/update/delete', async () => {
    const modelId = await createModel();
    const binding = await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    await service.upsertModelBinding(fixture.authorId, upsert({ model_catalog_id: modelId }));
    await service.deleteBinding(fixture.authorId, binding.id);

    const logs = await fixture.dataSource.getRepository(AuditLogEntity).find({
      where: { target_type: 'ai_model_binding' }
    });
    const actions = logs.map((log) => log.action);
    expect(actions).toContain('model_binding_create');
    expect(actions).toContain('model_binding_update');
    expect(actions).toContain('model_binding_delete');
    // 审计 detail 不得回显模型明文凭据字段（仅允许结构化元数据）
    for (const log of logs) {
      expect(JSON.stringify(log.detail)).not.toContain('api_key');
    }
  });

  // ── 冲突兜底（部分唯一索引）──

  it('maps an unsupported scope to 409 MODEL_BINDING_CONFLICT', async () => {
    const modelId = await createModel();
    // 契约层已拦截非法 scope；服务层对未知 scope 的防御性 409 用于防绕过契约的直调。
    await expect(
      service.upsertModelBinding(fixture.authorId, {
        scope: 'workspace',
        model_catalog_id: modelId
      } as unknown as UpsertModelBindingInput)
    ).rejects.toMatchObject({ response: { code: 'MODEL_BINDING_CONFLICT' } });
  });
});
