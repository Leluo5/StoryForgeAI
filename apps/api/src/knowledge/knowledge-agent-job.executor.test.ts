// 接口契约 §5.7.2 / §5.7.4 库务 Job 执行器单测（真实 PostgreSQL）
// 覆盖：各 kind result 产物 / ContextPort 注入与 fail-open / 有界重试（running→queued→failed）/
//      D29 角色 Agent 不执行（回落兜底并回写 agent_id）/ 条目不存在不重试。
import { randomUUID } from 'node:crypto';
import { AgentEntity } from '../database/agent.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { KnowledgeJobService } from './jobs.processor';
import {
  KnowledgeAgentJobExecutor,
  KnowledgeAgentJobRetrySignal
} from './knowledge-agent-job.executor';
import { KnowledgeAgentJobConsumeService } from './knowledge-agent-job.consume.service';
import { KnowledgeSettingsService } from './knowledge-settings.service';
import { AuditService } from '../revision/audit.service';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import type { AgentService } from '../agent/agent.service';
import type { KnowledgeContextService } from './knowledge-context.service';
import type { KnowledgeStructureProvider } from './structure.provider';
import type { KnowledgeTypeDetectionPort } from './knowledge-type-detection.port';
import type { ModelExecutionResolver } from '../model/model-execution.resolver';
import type { ModelConnectionService } from '../model/model-connection.service';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';

let fixture: WritingFixture;
let jobs: KnowledgeJobService;
let fallbackAgent: AgentEntity;
let detection: { detectType: ReturnType<typeof vi.fn> };
let structure: { structure: ReturnType<typeof vi.fn> };
let tagSuggestions: { runSuggestionForEntryDetailed: ReturnType<typeof vi.fn> };
let contextPort: { assemble: ReturnType<typeof vi.fn> };
let settings: { get: ReturnType<typeof vi.fn> };
let consume: { apply: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  fixture = await createWritingFixture();
  const fakeQueue = { async add(): Promise<void> {}, async close(): Promise<void> {} };
  jobs = new KnowledgeJobService(fixture.dataSource, fakeQueue);
  fallbackAgent = await createAgent(fixture.authorId, '默认创作 Agent', { isDefault: true });
  detection = {
    detectType: vi.fn(async () => ({ type: 'setting', confidence: 0.92, reason: '世界观设定' }))
  };
  structure = {
    structure: vi.fn(async () => ({ structured: { summary: '结构化摘要' }, blockCount: 1, warnings: [] }))
  };
  tagSuggestions = {
    runSuggestionForEntryDetailed: vi.fn(async (_authorId: string, entryId: string) => ({
      suggestions: [
        {
          id: randomUUID(),
          entry_id: entryId,
          name: '世界观',
          slug: 'world',
          category: 'theme',
          confidence: 0.88,
          source: 'rule',
          reason: '词典命中',
          status: 'pending',
          created_at: new Date().toISOString(),
          decided_at: null
        }
      ],
      new_tag_candidates: [],
      prefilled: [],
      llm_dropped: true
    }))
  };
  contextPort = {
    assemble: vi.fn(async () => ({
      subgraph_block: null,
      reference_blocks: [],
      meta: { entry_ids: [], truncated: false, chars: 0, scope_used: 'global' }
    }))
  };
  // D-6：默认 off，且自动 apply 默认走真实消费服务（写库 + 审计）
  settings = { get: vi.fn(async () => ({ trust_auto_tag: false })) };
  consume = { apply: vi.fn() };
});

afterEach(() => destroyWritingFixture(fixture));

function makeExecutor(overrides: Partial<{
  agentService: AgentService;
  detectionPort: KnowledgeTypeDetectionPort;
  structureProvider: KnowledgeStructureProvider;
  tagService: KnowledgeTagSuggestionService;
  context: KnowledgeContextService;
  settingsService: KnowledgeSettingsService;
  consumeService: KnowledgeAgentJobConsumeService;
  modelResolver?: ModelExecutionResolver;
  modelConnectionService?: ModelConnectionService;
}> = {}): KnowledgeAgentJobExecutor {
  const agents = overrides.agentService ?? ({
    ensureDefaultAgent: async () => fallbackAgent
  } as unknown as AgentService);
  return new KnowledgeAgentJobExecutor(
    fixture.dataSource,
    jobs,
    agents,
    overrides.detectionPort ?? (detection as unknown as KnowledgeTypeDetectionPort),
    overrides.structureProvider ?? (structure as unknown as KnowledgeStructureProvider),
    overrides.tagService ?? (tagSuggestions as unknown as KnowledgeTagSuggestionService),
    overrides.context ?? (contextPort as unknown as KnowledgeContextService),
    overrides.settingsService ?? (settings as unknown as KnowledgeSettingsService),
    overrides.consumeService ?? (consume as unknown as KnowledgeAgentJobConsumeService),
    overrides.modelResolver,
    overrides.modelConnectionService
  );
}

/** D-6 自动 apply 需要真实消费链路（写标签 + 审计），与消费服务单测同源装配 */
function makeRealConsume(): KnowledgeAgentJobConsumeService {
  return new KnowledgeAgentJobConsumeService(
    fixture.dataSource,
    new KnowledgeTagSuggestionService(fixture.dataSource, jobs),
    new KnowledgeEntriesService(fixture.dataSource),
    new AuditService(fixture.dataSource)
  );
}

async function createAgent(
  authorId: string,
  name: string,
  opts: { isDefault?: boolean; kind?: string; characterId?: string | null; status?: string } = {}
): Promise<AgentEntity> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  return repo.save(repo.create({
    id: randomUUID(),
    author_id: authorId,
    name,
    platform: 'mock',
    model_id: 'mock-default',
    model_config: {},
    status: opts.status ?? 'active',
    is_default: opts.isDefault ?? false,
    kind: opts.kind ?? 'tool_agent',
    character_id: opts.characterId ?? null
  }));
}

async function createEntry(
  overrides: Partial<KnowledgeEntryEntity> = {}
): Promise<KnowledgeEntryEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const title = overrides.title ?? `条目-${randomUUID().slice(0, 8)}`;
  return repo.save(repo.create({
    id: randomUUID(),
    owner_id: fixture.authorId,
    library_scope: 'global',
    work_id: null,
    visibility: 'global',
    home_work_id: null,
    entry_type: 'setting',
    type_source: 'manual',
    type_confidence: null,
    title,
    title_key: title,
    original_text: `${title} 的正文：星海帝国以量子航道立国。`,
    content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
    search_text: `${title} 的正文。`,
    structured: null,
    outline_status: null,
    outline: null,
    ...overrides
  }));
}

/** 直接落一个 queued 作业并置 running（模拟 worker 已开始执行） */
async function startJob(
  kind: string,
  entryIds: string[],
  opts: { agentId?: string | null; input?: Record<string, unknown>; scope?: 'global' | 'work'; workId?: string | null } = {}
): Promise<KnowledgeJobEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeJobEntity);
  const job = await repo.save(repo.create({
    id: randomUUID(),
    owner_id: fixture.authorId,
    library_scope: opts.scope ?? 'global',
    work_id: opts.workId ?? null,
    entry_id: entryIds[0] ?? null,
    agent_id: opts.agentId ?? fallbackAgent.id,
    kind,
    status: 'queued',
    progress: { stage: 'queued', processed: 0, total: entryIds.length, percent: 0 },
    input: { entry_ids: entryIds, agent_source: 'fallback', ...(opts.input ?? {}) },
    result: {},
    error: null,
    staging_path: null,
    idempotency_key: null,
    event_seq: 0,
    created_by: fixture.authorId,
    started_at: null,
    finished_at: null,
    consumed_at: null,
    consume_action: null
  }));
  await jobs.startRunning(job.id);
  return (await repo.findOneByOrFail({ id: job.id }))!;
}

describe('KnowledgeAgentJobExecutor · result 产物', () => {
  it('kb.type_detect：产出 type/confidence 并推进进度', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    expect(saved.result).toMatchObject({
      type: 'setting',
      confidence: 0.92,
      reason: '世界观设定',
      meta: { agent_id: fallbackAgent.id, entry_count: 1 }
    });
    expect(saved.progress).toMatchObject({ processed: 1, total: 1, percent: 100 });
  });

  it('kb.structure：只产出结构化草案，不写条目', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.structure', [entry.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.result).toMatchObject({
      type: 'setting',
      structured: { summary: '结构化摘要' }
    });
    const fresh = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(fresh.structured).toBeNull();
    expect(fresh.structure_status).toBe('pending');
  });

  it('kb.auto_tag：产出 suggestions 且不写条目标签', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.auto_tag', [entry.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.result).toMatchObject({
      suggestions: [{ name: '世界观' }],
      new_tag_candidates: [],
      llm_dropped: true
    });
  });

  it('kb.link_suggest：ContextPort 注入 + 相似度建议，不自动建边', async () => {
    const source = await createEntry({ title: '星海航道', original_text: '星海帝国以量子航道立国，航道连接各大星区。' });
    const similar = await createEntry({ title: '量子航道', original_text: '量子航道是星海帝国立国的根基，连接各大星区。' });
    const job = await startJob('kb.link_suggest', [source.id]);
    contextPort.assemble.mockResolvedValueOnce({
      subgraph_block: null,
      reference_blocks: [],
      meta: { entry_ids: [similar.id], truncated: false, chars: 10, scope_used: 'global' }
    });

    await makeExecutor().execute(job, 0);

    expect(contextPort.assemble).toHaveBeenCalledTimes(1);
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    const result = saved.result as { links: Array<{ target_entry_id: string }>; meta: { context_entry_ids: string[] } };
    expect(result.links.map((link) => link.target_entry_id)).toContain(similar.id);
    expect(result.meta.context_entry_ids).toEqual([similar.id]);
    const links = await fixture.dataSource.query('SELECT 1 FROM knowledge_entry_links WHERE source_entry_id = $1', [source.id]);
    expect(links).toHaveLength(0);
  });

  it('kb.link_suggest：ContextPort 失败 fail-open，仍产出建议', async () => {
    const source = await createEntry({ title: '星海航道', original_text: '星海帝国以量子航道立国。' });
    await createEntry({ title: '量子航道', original_text: '量子航道是星海帝国立国的根基。' });
    const job = await startJob('kb.link_suggest', [source.id]);
    contextPort.assemble.mockRejectedValueOnce(new Error('subgraph_timeout'));

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    const result = saved.result as { links: unknown[]; meta: { context_error?: string } };
    expect(result.meta.context_error).toBe('context_error');
    expect(result.links.length).toBeGreaterThan(0);
  });

  it('kb.consistency_check：只读 findings（含 entryId 与级别）', async () => {
    const missing = await createEntry({ title: '重复标题' });
    const duplicate = await createEntry({ title: '重复标题' });
    const job = await startJob('kb.consistency_check', [missing.id, duplicate.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    const findings = (saved.result as { findings: Array<{ level: string; entry_id?: string; message: string }> }).findings;
    expect(findings.some((f) => f.entry_id === missing.id && f.level === 'P2')).toBe(true);
    expect(findings.some((f) => f.level === 'P1' && f.message.includes('重复'))).toBe(true);
    const entry = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: missing.id });
    expect(entry.structured).toBeNull();
  });
});

describe('KnowledgeAgentJobExecutor · D-6 信任自动标', () => {
  it('默认 off：kb.auto_tag 成功只产建议，不自动写标签', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.auto_tag', [entry.id]);

    await makeExecutor({ consumeService: makeRealConsume() }).execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    expect(saved.consumed_at).toBeNull();
    expect((saved.result as Record<string, unknown>).meta).not.toHaveProperty('auto_apply');
    const tags = await fixture.dataSource.query(
      'SELECT 1 FROM knowledge_entry_tags WHERE entry_id = $1',
      [entry.id]
    );
    expect(tags).toHaveLength(0);
  });

  it('on：kb.auto_tag 成功后自动 apply（merge_empty_only）并写审计', async () => {
    settings.get.mockResolvedValue({ trust_auto_tag: true });
    const entry = await createEntry();
    const job = await startJob('kb.auto_tag', [entry.id]);

    await makeExecutor({ consumeService: makeRealConsume() }).execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    expect(saved.consume_action).toBe('accept');
    expect(saved.consumed_at).not.toBeNull();
    expect((saved.result as Record<string, unknown>).meta).toMatchObject({
      auto_apply: { status: 'applied', tag_mode: 'merge_empty_only', applied_count: 1, entry_ids: [entry.id] }
    });

    const rows = await fixture.dataSource.query<{ name: string }[]>(
      `SELECT t.name FROM knowledge_entry_tags et JOIN knowledge_tags t ON t.id = et.tag_id WHERE et.entry_id = $1`,
      [entry.id]
    );
    expect(rows.map((row) => row.name)).toEqual(['世界观']);

    const audits = await fixture.dataSource.query<{ detail: Record<string, unknown> }[]>(
      "SELECT detail FROM audit_logs WHERE action = 'knowledge_job_apply' AND target_id = $1",
      [job.id]
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.detail).toMatchObject({
      operator: 'system',
      trust_auto_tag: true,
      tag_mode: 'merge_empty_only',
      applied_count: 1,
      applied_entry_ids: [entry.id]
    });
  });

  it('on 但自动 apply 失败：Job 仍 succeeded，失败原因记入 meta.auto_apply', async () => {
    settings.get.mockResolvedValue({ trust_auto_tag: true });
    consume.apply.mockRejectedValueOnce(new Error('tag write failed'));
    const entry = await createEntry();
    const job = await startJob('kb.auto_tag', [entry.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    expect(saved.consume_action).toBeNull();
    expect((saved.result as Record<string, unknown>).meta).toMatchObject({
      auto_apply: { status: 'failed', tag_mode: 'merge_empty_only', applied_count: 0, error: 'tag write failed' }
    });
  });

  it('on 但不扩散：kb.link_suggest 不触发自动 apply', async () => {
    settings.get.mockResolvedValue({ trust_auto_tag: true });
    const source = await createEntry({ title: '星海航道', original_text: '星海帝国以量子航道立国。' });
    await createEntry({ title: '量子航道', original_text: '量子航道是星海帝国立国的根基。' });
    const job = await startJob('kb.link_suggest', [source.id]);

    await makeExecutor({ consumeService: makeRealConsume() }).execute(job, 0);

    expect(consume.apply).not.toHaveBeenCalled();
    const links = await fixture.dataSource.query(
      'SELECT 1 FROM knowledge_entry_links WHERE source_entry_id = $1',
      [source.id]
    );
    expect(links).toHaveLength(0);
  });
});

describe('KnowledgeAgentJobExecutor · 重试与 D29', () => {
  it('可重试错误：attempt 0 → running 落回 queued 并抛重试信号', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);
    detection.detectType.mockRejectedValue(new Error('provider timeout'));

    await expect(makeExecutor().execute(job, 0)).rejects.toBeInstanceOf(KnowledgeAgentJobRetrySignal);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('queued');
    expect(saved.error).toMatchObject({ code: 'KNOWLEDGE_AGENT_JOB_FAILED', message: 'provider timeout' });
  });

  it('达到重试上限：落 failed，错误可追溯', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);
    detection.detectType.mockRejectedValue(new Error('provider timeout'));

    await makeExecutor().execute(job, 2);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('failed');
    expect(saved.error).toMatchObject({ code: 'KNOWLEDGE_AGENT_JOB_FAILED' });
    expect(saved.finished_at).not.toBeNull();
  });

  it('条目已删：不重试，直接 failed', async () => {
    const entry = await createEntry();
    await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .update({ id: entry.id }, { deleted_at: new Date() });
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('failed');
    expect(saved.error).toMatchObject({ code: 'KNOWLEDGE_ENTRY_NOT_FOUND' });
  });

  it('D29：任务指向角色 Agent 时回落兜底 Agent，角色 Agent 不执行', async () => {
    const entry = await createEntry();
    const roleAgent = await createAgent(fixture.authorId, '角色 Agent', { kind: 'role_agent' });
    const job = await startJob('kb.type_detect', [entry.id], { agentId: roleAgent.id });

    await makeExecutor().execute(job, 0);

    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    expect(saved.agent_id).toBe(fallbackAgent.id);
    expect(saved.result).toMatchObject({
      meta: { agent_id: fallbackAgent.id, agent_source: 'fallback', agent_fallback: true }
    });
  });
});

// ───────────────────────────── P3 收敛子项：知识库库务逐请求模型解析 ─────────────────────────────
// 开关开启 → 解析 model 透传到 type_detect / structure / auto_tag 三端口；
// 未注入 resolver（= 开关关闭态）/ 解析失败 / cURL 条目 → 回落既有 env（不传 model），零行为变化。
describe('KnowledgeAgentJobExecutor · P3 知识库库务逐请求模型解析', () => {
  const resolver = (result: unknown): ModelExecutionResolver =>
    ({ resolveForExecution: vi.fn(async () => result) }) as unknown as ModelExecutionResolver;

  it('开关开启（resolver 注入）：解析出的 model 透传到 kb.type_detect', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor({ modelResolver: resolver({ model: 'author-kb-model', resolution: { model_id: 'author-kb-model' } }) })
      .execute(job, 0);

    expect(detection.detectType.mock.calls.at(0)?.at(0)).toMatchObject({ model: 'author-kb-model' });
    // 模型解析快照落 result.meta，与 AI 任务 input_summary.model_resolution 同口径
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.result).toMatchObject({ meta: { model_resolution: { model_id: 'author-kb-model' } } });
  });

  it('resolver 未注入（开关关闭态）：零变化，解析不触发、入参不含 model', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor().execute(job, 0);

    expect(detection.detectType.mock.calls.at(0)?.at(0)).toEqual(
      expect.not.objectContaining({ model: expect.anything() })
    );
  });

  it('解析失败 fail-open：回落 env，不阻断作业成功', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor({ modelResolver: resolver(null) }).execute(job, 0);

    expect(detection.detectType.mock.calls.at(0)?.at(0)).toEqual(
      expect.not.objectContaining({ model: expect.anything() })
    );
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
    // 解析失败不写快照（meta 不出现 model_resolution）
    expect((saved.result as { meta?: Record<string, unknown> } | null)?.meta?.model_resolution).toBeUndefined();
  });

  it('cURL 条目（resolver 返回 null，scope 未适配）：回落 env 不伪造覆盖', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor({ modelResolver: resolver(null) }).execute(job, 0);

    expect(detection.detectType.mock.calls.at(0)?.at(0)).toEqual(
      expect.not.objectContaining({ model: expect.anything() })
    );
  });

  it('开关开启：model 透传到 kb.structure 与 kb.auto_tag', async () => {
    const entry = await createEntry();
    const structureJob = await startJob('kb.structure', [entry.id]);
    await makeExecutor({ modelResolver: resolver({ model: 'author-kb-model', resolution: { model_id: 'author-kb-model' } }) })
      .execute(structureJob, 0);
    expect(structure.structure.mock.calls.at(0)?.at(0)).toMatchObject({ model: 'author-kb-model' });

    const tagJob = await startJob('kb.auto_tag', [entry.id]);
    await makeExecutor({ modelResolver: resolver({ model: 'author-kb-model', resolution: { model_id: 'author-kb-model' } }) })
      .execute(tagJob, 0);
    expect(tagSuggestions.runSuggestionForEntryDetailed.mock.calls.at(0)?.at(2)).toBe('author-kb-model');
  });

  // ───────────── P3b：知识库库务 cURL 运行时适配 ─────────────
  // cURL 条目（connection_type='curl_openai_chat'）：executor 经 ModelConnectionService 解密模板
  // 构造 CurlOpenAiChatClient，把 chat 作为逐请求 chatOverride 传给三消费点；
  // 解密失败 / 未注入连接服务 / 模板非法 → fail-open 回落既有 env chat 依赖（不传 chatOverride）。
  const curlTemplate = JSON.stringify({
    type: 'curl_openai_chat',
    protocol_version: 1,
    method: 'POST',
    url: 'https://api.example.com/v1/chat/completions',
    headers: { authorization: 'Bearer test-key' },
    body: { model: 'curl-model', messages: [] },
    auth: 'bearer'
  });

  const curlConnectionService = (): ModelConnectionService =>
    ({ getConnectionTemplate: vi.fn(async () => ({ summary: {}, template: curlTemplate })) }) as unknown as ModelConnectionService;

  const curlResolution = () => ({
    model: 'curl-model',
    resolution: {
      model_id: 'curl-model',
      connection_type: 'curl_openai_chat',
      model_catalog_id: 'catalog-curl'
    }
  });

  it('cURL 条目（kb.type_detect）：chatOverride 传至 detectType，模型名透传', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor({
      modelResolver: resolver(curlResolution()),
      modelConnectionService: curlConnectionService()
    }).execute(job, 0);

    const call = detection.detectType.mock.calls.at(0)?.at(0) as { model?: string; chatOverride?: unknown };
    expect(call.model).toBe('curl-model');
    expect(typeof call.chatOverride).toBe('function');
  });

  it('cURL 条目（kb.structure）：chatOverride 传至 structure', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.structure', [entry.id]);

    await makeExecutor({
      modelResolver: resolver(curlResolution()),
      modelConnectionService: curlConnectionService()
    }).execute(job, 0);

    const call = structure.structure.mock.calls.at(0)?.at(0) as { model?: string; chatOverride?: unknown };
    expect(call.model).toBe('curl-model');
    expect(typeof call.chatOverride).toBe('function');
  });

  it('cURL 条目（kb.auto_tag）：chatOverride 透传到 runSuggestionForEntryDetailed 第 4 参', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.auto_tag', [entry.id]);

    await makeExecutor({
      modelResolver: resolver(curlResolution()),
      modelConnectionService: curlConnectionService()
    }).execute(job, 0);

    const call = tagSuggestions.runSuggestionForEntryDetailed.mock.calls.at(0);
    expect(call?.at(2)).toBe('curl-model');
    expect(typeof call?.at(3)).toBe('function');
  });

  it('cURL 模板解密失败 fail-open：不传 chatOverride，回落既有 env chat 依赖，作业成功', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    const brokenConnection = {
      getConnectionTemplate: vi.fn(async () => {
        throw new Error('decrypt failed');
      })
    } as unknown as ModelConnectionService;

    await makeExecutor({
      modelResolver: resolver(curlResolution()),
      modelConnectionService: brokenConnection
    }).execute(job, 0);

    const call = detection.detectType.mock.calls.at(0)?.at(0) as { chatOverride?: unknown };
    expect(call.chatOverride).toBeUndefined();
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
  });

  it('未注入 ModelConnectionService fail-open：不传 chatOverride，作业成功', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    await makeExecutor({ modelResolver: resolver(curlResolution()) }).execute(job, 0);

    const call = detection.detectType.mock.calls.at(0)?.at(0) as { chatOverride?: unknown };
    expect(call.chatOverride).toBeUndefined();
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
  });

  it('cURL 模板结构非法 fail-open：不传 chatOverride，作业成功', async () => {
    const entry = await createEntry();
    const job = await startJob('kb.type_detect', [entry.id]);

    const badConnection = {
      getConnectionTemplate: vi.fn(async () => ({ summary: {}, template: JSON.stringify({ type: 'wrong' }) }))
    } as unknown as ModelConnectionService;

    await makeExecutor({
      modelResolver: resolver(curlResolution()),
      modelConnectionService: badConnection
    }).execute(job, 0);

    const call = detection.detectType.mock.calls.at(0)?.at(0) as { chatOverride?: unknown };
    expect(call.chatOverride).toBeUndefined();
    const saved = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(saved.status).toBe('succeeded');
  });
});
