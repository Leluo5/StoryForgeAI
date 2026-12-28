import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AgentEntity } from '../database/agent.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { SiteConfigEntity } from '../database/site-config.entity';
import { ModelService } from './model.service';
import { ModelLegacyReportService } from './model-legacy-report.service';

let fixture: WritingFixture;
let reportService: ModelLegacyReportService;
let modelService: ModelService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  reportService = new ModelLegacyReportService(fixture.dataSource);
  modelService = new ModelService(fixture.dataSource);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function createModel(modelId: string, status: 'active' | 'disabled' = 'active'): Promise<string> {
  const model = await modelService.createModel(fixture.authorId, {
    name: `模型 ${modelId}`,
    provider: 'openai',
    model_id: modelId,
    status
  });
  return model.id;
}

async function createAgent(modelId: string, name = '测试 Agent'): Promise<string> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  const agent = await repo.save(repo.create({
    id: crypto.randomUUID(),
    author_id: fixture.authorId,
    name,
    platform: 'mock',
    model_id: modelId
  }));
  return agent.id;
}

async function createWorkflow(model: string, name = '测试工作流'): Promise<string> {
  const repo = fixture.dataSource.getRepository(WorkflowEntity);
  const wf = await repo.save(repo.create({
    id: crypto.randomUUID(),
    author_id: fixture.authorId,
    name,
    platform: 'flowise',
    llm_config: { model }
  }));
  return wf.id;
}

describe('ModelLegacyReportService（旧配置迁移报告，P4）', () => {
  it('returns matched items for agent, workflow and global legacy values', async () => {
    await createModel('gpt-4o-mini');
    await createModel('deepseek-chat');
    await createModel('claude-sonnet');

    await createAgent('gpt-4o-mini', '章节 Agent');
    await createWorkflow('deepseek-chat', '主线工作流');
    // global：作者 site_config.llm_config.model
    const siteRepo = fixture.dataSource.getRepository(SiteConfigEntity);
    await siteRepo.save(siteRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.authorId,
      site_name: '我的创作站',
      llm_config: { model: 'claude-sonnet' }
    }));

    const report = await reportService.buildLegacyReport(fixture.authorId);
    expect(report.items).toHaveLength(3);
    expect(report.matched_count).toBe(3);
    expect(report.unmatched_count).toBe(0);

    // 排序 source：agent → global → workflow
    expect(report.items.map((i) => i.source)).toEqual(['agent', 'global', 'workflow']);
    for (const item of report.items) {
      expect(item.match_status).toBe('matched');
      expect(item.matched_catalog_id).toBeTruthy();
      expect(item.matched_model_id).toBe(item.legacy_model_id);
      expect(item.unmatched_reason).toBeNull();
    }
    const agent = report.items.find((i) => i.source === 'agent')!;
    expect(agent.label).toBe('章节 Agent');
    const workflow = report.items.find((i) => i.source === 'workflow')!;
    expect(workflow.label).toBe('主线工作流');
    const global = report.items.find((i) => i.source === 'global')!;
    expect(global.id).toBe('global');
    expect(global.label).toBeNull();
  });

  it('marks model_id_not_found when the catalog has no matching model_id', async () => {
    await createAgent('gpt-4o-mini');
    const report = await reportService.buildLegacyReport(fixture.authorId);
    expect(report.matched_count).toBe(0);
    expect(report.unmatched_count).toBe(1);
    const item = report.items[0]!;
    expect(item.match_status).toBe('unmatched');
    expect(item.unmatched_reason).toBe('model_id_not_found');
    expect(item.matched_catalog_id).toBeNull();
  });

  it('marks model_inactive when the catalog entry is disabled', async () => {
    await createModel('gpt-4o-mini', 'disabled');
    await createAgent('gpt-4o-mini');
    const report = await reportService.buildLegacyReport(fixture.authorId);
    const item = report.items[0]!;
    expect(item.match_status).toBe('unmatched');
    expect(item.unmatched_reason).toBe('model_inactive');
  });

  it('marks legacy_value_invalid for an empty-string legacy model id', async () => {
    await createModel('gpt-4o-mini');
    await createAgent('');
    const report = await reportService.buildLegacyReport(fixture.authorId);
    const item = report.items[0]!;
    expect(item.match_status).toBe('unmatched');
    expect(item.unmatched_reason).toBe('legacy_value_invalid');
  });

  it('isolates by author: other authors legacy values never appear', async () => {
    // 当前作者：一个能匹配的 agent
    await createModel('gpt-4o-mini');
    await createAgent('gpt-4o-mini', '本人 Agent');

    // 他人作者：agent / workflow / site_config 各造一个，其目录条目也是他人
    const otherAgentRepo = fixture.dataSource.getRepository(AgentEntity);
    await otherAgentRepo.save(otherAgentRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.otherAuthorId,
      name: '他人 Agent',
      platform: 'mock',
      model_id: 'other-model'
    }));
    const otherWfRepo = fixture.dataSource.getRepository(WorkflowEntity);
    await otherWfRepo.save(otherWfRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.otherAuthorId,
      name: '他人工作流',
      platform: 'flowise',
      llm_config: { model: 'other-wf-model' }
    }));
    const siteRepo = fixture.dataSource.getRepository(SiteConfigEntity);
    await siteRepo.save(siteRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.otherAuthorId,
      site_name: '他人站点',
      llm_config: { model: 'other-global-model' }
    }));

    const report = await reportService.buildLegacyReport(fixture.authorId);
    expect(report.items).toHaveLength(1);
    expect(report.items[0]!.label).toBe('本人 Agent');
    expect(report.items[0]!.legacy_model_id).toBe('gpt-4o-mini');
  });

  it('returns an empty report when there is no legacy config', async () => {
    const report = await reportService.buildLegacyReport(fixture.authorId);
    expect(report.items).toHaveLength(0);
    expect(report.matched_count).toBe(0);
    expect(report.unmatched_count).toBe(0);
  });

  it('skips non-string legacy values entirely (matches resolver semantics)', async () => {
    // workflow llm_config.model 为非字符串：不产出 item
    const wfRepo = fixture.dataSource.getRepository(WorkflowEntity);
    await wfRepo.save(wfRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.authorId,
      name: '数字模型工作流',
      platform: 'flowise',
      llm_config: { model: 123 }
    }));
    // site_config.llm_config.model 缺失：不产出 item
    const siteRepo = fixture.dataSource.getRepository(SiteConfigEntity);
    await siteRepo.save(siteRepo.create({
      id: crypto.randomUUID(),
      author_id: fixture.authorId,
      site_name: '无模型站点',
      llm_config: {}
    }));
    const report = await reportService.buildLegacyReport(fixture.authorId);
    expect(report.items).toHaveLength(0);
  });
});
