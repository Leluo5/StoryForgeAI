// 接口契约 §5.7.2 库务 Job 创建（步 2）· 服务层单测（真实 PostgreSQL）
// 覆盖：批量上限 422 / 工具停用 409 TOOL_DISABLED / 条目归属 404 / 作品归属 403 /
//      Agent 解析序（请求覆写 → 工具绑定 → 系统兜底）/ 作者限流 429 / 同条目互斥 409 /
//      只落 queued 不投递队列。
import { randomUUID } from 'node:crypto';
import { HttpException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeAgentJobService } from './knowledge-agent-jobs.service';
import { KnowledgeJobService } from './jobs.processor';
import { AgentEntity } from '../database/agent.entity';
import { AiToolEntity } from '../database/ai-tool.entity';
import { KnowledgeToolBindingEntity } from '../database/knowledge-tool-binding.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import type { AgentService } from '../agent/agent.service';
import type { KnowledgeAgentJobCreateRequest } from '@storyforge/contracts';

let fixture: WritingFixture;
let service: KnowledgeAgentJobService;
let queueAdds: string[];
let fallbackAgent: AgentEntity;
let queueOptions: Array<{ jobId: string; authorId?: string; attempts?: number; backoffMs?: number }>;

beforeEach(async () => {
  fixture = await createWritingFixture();
  queueAdds = [];
  queueOptions = [];
  fallbackAgent = await createAgent(fixture.authorId, '默认创作 Agent', true);
  const fakeQueue = {
    async add(
      jobId: string,
      authorId?: string,
      options?: { attempts: number; backoffMs: number }
    ): Promise<void> {
      queueAdds.push(jobId);
      queueOptions.push({ jobId, ...(authorId ? { authorId } : {}), ...(options ?? {}) });
    },
    async close(): Promise<void> {}
  };
  const jobs = new KnowledgeJobService(fixture.dataSource, fakeQueue);
  const agents = {
    ensureDefaultAgent: async () => fallbackAgent
  } as unknown as AgentService;
  service = new KnowledgeAgentJobService(fixture.dataSource, jobs, agents);
});

afterEach(() => destroyWritingFixture(fixture));

async function createAgent(authorId: string, name: string, isDefault = false): Promise<AgentEntity> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  return repo.save(repo.create({
    id: randomUUID(),
    author_id: authorId,
    name,
    platform: 'mock',
    model_id: 'mock-default',
    model_config: {},
    status: 'active',
    is_default: isDefault
  }));
}

async function createEntry(
  ownerId: string,
  opts: { scope?: 'global' | 'work'; workId?: string | null; title?: string } = {}
): Promise<KnowledgeEntryEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const title = opts.title ?? `条目-${randomUUID().slice(0, 8)}`;
  const scope = opts.scope ?? 'global';
  return repo.save(repo.create({
    id: randomUUID(),
    owner_id: ownerId,
    library_scope: scope,
    work_id: scope === 'work' ? opts.workId ?? fixture.workId : null,
    visibility: 'global',
    home_work_id: null,
    entry_type: 'setting',
    type_source: 'manual',
    type_confidence: null,
    title,
    title_key: title,
    original_text: `${title} 的正文。`,
    content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
    search_text: `${title} 的正文。`,
    structured: null,
    outline_status: null,
    outline: null
  }));
}

const request = (overrides: Partial<KnowledgeAgentJobCreateRequest> = {}): KnowledgeAgentJobCreateRequest => ({
  kind: 'kb.type_detect',
  entry_id: randomUUID(),
  ...overrides
});

describe('KnowledgeAgentJobService · 创建与校验', () => {
  it('creates a queued job with the fallback agent and enqueues it with bounded retries', async () => {
    const entry = await createEntry(fixture.authorId);

    const result = await service.create(fixture.authorId, request({ entry_id: entry.id }));

    expect(result.status).toBe('queued');
    expect(result.agent_id).toBe(fallbackAgent.id);
    expect(result.progress).toEqual({ done: 0, total: 1 });
    // 步 4：创建即投递 knowledge-jobs 队列，带作者上下文与有界退避重试
    expect(queueAdds).toEqual([result.job_id]);
    expect(queueOptions).toEqual([
      { jobId: result.job_id, authorId: fixture.authorId, attempts: 3, backoffMs: 2_000 }
    ]);

    const job = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: result.job_id });
    expect(job).toMatchObject({
      owner_id: fixture.authorId,
      kind: 'kb.type_detect',
      status: 'queued',
      entry_id: entry.id,
      agent_id: fallbackAgent.id,
      library_scope: 'global'
    });
    expect(job.input).toMatchObject({ entry_ids: [entry.id], agent_source: 'fallback' });
  });

  it('resolves agent in order: request override → tool binding → fallback', async () => {
    const [overrideEntry, toolEntry, ignoreEntry] = await Promise.all([
      createEntry(fixture.authorId),
      createEntry(fixture.authorId),
      createEntry(fixture.authorId)
    ]);
    const tool = await fixture.dataSource.getRepository(AiToolEntity).findOneByOrFail({ tool_id: 'kb.auto_tag' });
    const bound = await createAgent(fixture.authorId, '工具绑定 Agent');
    const requested = await createAgent(fixture.authorId, '单次覆写 Agent');
    tool.agent_id = bound.id;
    await fixture.dataSource.getRepository(AiToolEntity).save(tool);

    // 1) 请求覆写优先
    const overridden = await service.create(
      fixture.authorId,
      request({ kind: 'kb.auto_tag', entry_id: overrideEntry.id, agent_id: requested.id })
    );
    expect(overridden.agent_id).toBe(requested.id);

    // 2) 无覆写 → 工具默认绑定
    const toolBound = await service.create(fixture.authorId, request({ kind: 'kb.auto_tag', entry_id: toolEntry.id }));
    expect(toolBound.agent_id).toBe(bound.id);

    // 3) 请求的 agent 非本人可用 → 回落工具绑定（不报参数错误）
    const other = await createAgent(fixture.otherAuthorId, '他人 Agent');
    const ignored = await service.create(
      fixture.authorId,
      request({ kind: 'kb.auto_tag', entry_id: ignoreEntry.id, agent_id: other.id })
    );
    expect(ignored.agent_id).toBe(bound.id);
  });

  it('rejects batches above the per-kind limit with 422 BATCH_LIMIT_EXCEEDED', async () => {
    const entries = await Promise.all(Array.from({ length: 21 }, () => createEntry(fixture.authorId)));
    await expect(
      service.create(fixture.authorId, {
        kind: 'kb.structure',
        entry_ids: entries.map((e) => e.id)
      })
    ).rejects.toMatchObject({
      status: 422,
      response: { details: { subcode: 'BATCH_LIMIT_EXCEEDED', kind: 'kb.structure', max: 20, got: 21 } }
    });
  });

  it('returns 409 TOOL_DISABLED when the tool is disabled', async () => {
    const entry = await createEntry(fixture.authorId);
    const tool = await fixture.dataSource.getRepository(AiToolEntity).findOneByOrFail({ tool_id: 'kb.structure' });
    tool.enabled = false;
    await fixture.dataSource.getRepository(AiToolEntity).save(tool);

    await expect(
      service.create(fixture.authorId, request({ kind: 'kb.structure', entry_id: entry.id }))
    ).rejects.toMatchObject({
      status: 409,
      response: { details: { subcode: 'TOOL_DISABLED', tool_id: 'kb.structure' } }
    });
  });

  it('registers the K-Agent-3 tools kb.link_suggest / kb.consistency_check (step 4)', async () => {
    const rows = await fixture.dataSource.query<{ tool_id: string; enabled: boolean }[]>(
      "SELECT tool_id, enabled FROM ai_tools WHERE tool_id IN ('kb.link_suggest','kb.consistency_check') ORDER BY tool_id"
    );
    expect(rows).toEqual([
      { tool_id: 'kb.consistency_check', enabled: true },
      { tool_id: 'kb.link_suggest', enabled: true }
    ]);
  });

  it('hides entries of other authors (404) and rejects foreign work (403)', async () => {
    const foreignEntry = await createEntry(fixture.otherAuthorId);
    await expect(
      service.create(fixture.authorId, request({ entry_id: foreignEntry.id }))
    ).rejects.toBeInstanceOf(NotFoundException);

    const entry = await createEntry(fixture.authorId);
    await expect(
      service.create(fixture.authorId, request({ entry_id: entry.id, work_id: fixture.workId }))
    ).resolves.toMatchObject({ status: 'queued' });

    const { WorkService } = await import('../writing/work.service');
    const otherWorkId = (await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他人作品',
      description: ''
    })).work.id;
    await expect(
      service.create(fixture.authorId, request({ entry_id: entry.id, work_id: otherWorkId }))
    ).rejects.toMatchObject({ status: 403, response: { code: 'KNOWLEDGE_AGENT_JOB_FORBIDDEN' } });
  });

  it('derives work scope from work entries and rejects mixed works', async () => {
    const { WorkService } = await import('../writing/work.service');
    const workEntry = await createEntry(fixture.authorId, { scope: 'work', workId: fixture.workId });
    const result = await service.create(fixture.authorId, request({ entry_id: workEntry.id }));
    const job = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: result.job_id });
    expect(job).toMatchObject({ library_scope: 'work', work_id: fixture.workId });

    const secondWork = (await new WorkService(fixture.dataSource).create(fixture.authorId, {
      title: '第二作品',
      description: ''
    })).work.id;
    const otherWorkEntry = await createEntry(fixture.authorId, { scope: 'work', workId: secondWork });
    await expect(
      service.create(fixture.authorId, {
        kind: 'kb.auto_tag',
        entry_ids: [workEntry.id, otherWorkEntry.id]
      })
    ).rejects.toMatchObject({ status: 400, response: { details: { subcode: 'BATCH_SCOPE_MIXED' } } });
  });

  it('rejects a second in-flight job for the same entry and kind chain (409 JOB_IN_FLIGHT)', async () => {
    const entry = await createEntry(fixture.authorId);
    await service.create(fixture.authorId, request({ kind: 'kb.structure', entry_id: entry.id }));
    await expect(
      service.create(fixture.authorId, request({ kind: 'kb.structure', entry_id: entry.id }))
    ).rejects.toMatchObject({ status: 409, response: { details: { subcode: 'JOB_IN_FLIGHT' } } });

    // structure ↔ auto_tag 同链
    await expect(
      service.create(fixture.authorId, request({ kind: 'kb.auto_tag', entry_id: entry.id }))
    ).rejects.toMatchObject({ status: 409, response: { details: { subcode: 'JOB_IN_FLIGHT' } } });
  });

  it('rate-limits the author by queued+running jobs and by entry ops per hour (429 RATE_LIMITED)', async () => {    await fixture.dataSource.query(
      `INSERT INTO knowledge_jobs (id, owner_id, library_scope, kind, status, input, created_by, created_at)
       SELECT gen_random_uuid(), $1, 'global', 'kb.type_detect', 'queued', '{}'::jsonb, $1, now()
       FROM generate_series(1, 20)`,
      [fixture.authorId]
    );
    const entry = await createEntry(fixture.authorId);
    const active = await service.create(fixture.authorId, request({ entry_id: entry.id })).then(
      () => null,
      (error: HttpException) => error
    );
    expect(active).toBeInstanceOf(HttpException);
    expect(active?.getStatus()).toBe(429);
    expect(active?.getResponse()).toMatchObject({
      details: { subcode: 'RATE_LIMITED', limit: 'author_queued_running', max: 20 }
    });

    // 清空后按「条目·次/小时」限流：已用 500 次，再创建 1 条即超限
    await fixture.dataSource.query('DELETE FROM knowledge_jobs WHERE owner_id = $1', [fixture.authorId]);
    await fixture.dataSource.query(
      `INSERT INTO knowledge_jobs (id, owner_id, library_scope, kind, status, input, created_by, created_at)
       VALUES (
         gen_random_uuid(), $1, 'global', 'kb.auto_tag', 'succeeded',
         jsonb_build_object('entry_ids', (
           SELECT jsonb_agg(g::text) FROM generate_series(1, 500) AS g
         )),
         $1, now()
       )`,
      [fixture.authorId]
    );
    const ops = await service.create(fixture.authorId, request({ entry_id: entry.id })).then(
      () => null,
      (error: HttpException) => error
    );
    expect(ops).toBeInstanceOf(HttpException);
    expect(ops?.getStatus()).toBe(429);
    expect(ops?.getResponse()).toMatchObject({
      details: { subcode: 'RATE_LIMITED', limit: 'author_entry_ops_hour', max: 500 }
    });
  });

  // ── §5.7.6 步 3：作者级绑定表优先于 legacy 全局绑定 ──

  async function bindTool(toolId: string, agentId: string | null, authorId = fixture.authorId): Promise<void> {
    const repo = fixture.dataSource.getRepository(KnowledgeToolBindingEntity);
    await repo.save(repo.create({ author_id: authorId, tool_id: toolId, agent_id: agentId }));
  }

  it('prefers the author-level binding row over the legacy ai_tools binding', async () => {
    const entry = await createEntry(fixture.authorId);
    const legacyAgent = await createAgent(fixture.authorId, 'legacy 全局');
    const authorAgent = await createAgent(fixture.authorId, '作者绑定');
    const tool = await fixture.dataSource.getRepository(AiToolEntity).findOneByOrFail({ tool_id: 'kb.auto_tag' });
    tool.agent_id = legacyAgent.id;
    await fixture.dataSource.getRepository(AiToolEntity).save(tool);
    await bindTool('kb.auto_tag', authorAgent.id);

    const result = await service.create(fixture.authorId, request({ kind: 'kb.auto_tag', entry_id: entry.id }));
    expect(result.agent_id).toBe(authorAgent.id);

    const job = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: result.job_id });
    expect(job.input).toMatchObject({ agent_source: 'tool' });
  });

  it('honours an explicit unbind (binding row with null agent) and falls back to the default agent', async () => {
    const entry = await createEntry(fixture.authorId);
    const legacyAgent = await createAgent(fixture.authorId, 'legacy 全局');
    const tool = await fixture.dataSource.getRepository(AiToolEntity).findOneByOrFail({ tool_id: 'kb.structure' });
    tool.agent_id = legacyAgent.id;
    await fixture.dataSource.getRepository(AiToolEntity).save(tool);
    await bindTool('kb.structure', null);

    const result = await service.create(fixture.authorId, request({ kind: 'kb.structure', entry_id: entry.id }));
    expect(result.agent_id).toBe(fallbackAgent.id);
    expect(result.agent_id).not.toBe(legacyAgent.id);
  });

  it('rejects a role_agent request override with 409 AGENT_NOT_BINDABLE (D29)', async () => {
    const entry = await createEntry(fixture.authorId);
    const repo = fixture.dataSource.getRepository(AgentEntity);
    const roleAgent = repo.create();
    roleAgent.id = randomUUID();
    roleAgent.author_id = fixture.authorId;
    roleAgent.name = '角色 Agent';
    roleAgent.platform = 'mock';
    roleAgent.model_id = 'mock-default';
    roleAgent.model_config = {};
    roleAgent.status = 'active';
    roleAgent.is_default = false;
    roleAgent.kind = 'role_agent';
    await repo.save(roleAgent);

    await expect(service.create(fixture.authorId, request({ entry_id: entry.id, agent_id: roleAgent.id })))
      .rejects.toMatchObject({ status: 409, response: { details: { subcode: 'AGENT_NOT_BINDABLE' } } });

    // 绑定行指向角色 Agent 时同样不可执行，回落系统兜底
    await bindTool('kb.type_detect', roleAgent.id);
    const fallback = await service.create(fixture.authorId, request({ entry_id: entry.id }));
    expect(fallback.agent_id).toBe(fallbackAgent.id);
  });
});
