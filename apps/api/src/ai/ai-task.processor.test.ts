import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AiTaskProcessor, type AiResultMapperPort, type AiRevisionSetResult } from './ai-task.processor';
import { MockAiModelProvider, AiModelError } from './ai-model.provider';
import { MockSelectionRewriteProvider } from './selection-rewrite.provider';
import { AiTaskService } from './ai-task.service';
import { AgentService } from '../agent/agent.service';
import { AiTaskEventBus } from './ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AgentEntity } from '../database/agent.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { CharacterMapTaskHandler } from '../character/character-map.handler';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeContextService } from '../knowledge/knowledge-context.service';
import { ModelExecutionResolver } from '../model/model-execution.resolver';
import { ModelConnectionService } from '../model/model-connection.service';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { MockPlotModelProvider } from '../plot/plot-model.provider';
import { PlotTaskHandler } from '../plot/plot-task.handler';

let fixture: WritingFixture;
let processor: AiTaskProcessor;
let mapperCalls: number;
let mapperStale: boolean;

function idempotencyKey(): string {
  return `m3a-a5-${randomUUID()}`;
}

function makeMapper(): AiResultMapperPort {
  return {
    async toAiRevisionSet(
      manager: EntityManager,
      ctx: { authorId: string; workId: string; chapterId: string; baseVersion: number }
    ): Promise<AiRevisionSetResult> {
      mapperCalls += 1;
      const revisionSet = await manager.getRepository(RevisionSetEntity).save(
        manager.getRepository(RevisionSetEntity).create({
          id: randomUUID(),
          chapter_id: ctx.chapterId,
          base_version: ctx.baseVersion,
          actor_type: 'ai',
          actor_id: null,
          operations: [{ index: 0, step: { type: 'replace', from: 0, to: 1 }, status: 'pending' }],
          status: 'pending',
          ai_set: true
        })
      );
      return { revision_set_id: revisionSet.id, stale: mapperStale };
    }
  };
}

function makeJob(taskId: string, attemptsMade: number, totalAttempts = 3): Job<{ taskId: string }> {
  return {
    data: { taskId },
    attemptsMade,
    opts: { attempts: totalAttempts }
  } as unknown as Job<{ taskId: string }>;
}

/** 造一条作者全局知识条目（§5.7.1 服务端组装的真实数据源） */
async function seedKnowledgeEntry(entryType: string, title: string, text: string): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const entry = await repo.save(repo.create({
    id: randomUUID(),
    owner_id: fixture.authorId,
    library_scope: 'global',
    visibility: 'global',
    entry_type: entryType,
    title,
    title_key: title,
    original_text: text,
    content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
    search_text: `${title} ${text}`
  }));
  return entry.id;
}

async function createQueuedTask(
  tool: 'continue' | 'rewrite' | 'expand' | 'polish' = 'continue',
  extraSummary: Record<string, unknown> = {}
): Promise<AiTaskEntity> {
  const service = new AiTaskService(fixture.dataSource, {
    record: vi.fn(async () => ({ id: randomUUID() }))
  } as never, {
    enqueue: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined)
  }, new AiTaskEventBus(),
  new AgentService(fixture.dataSource, { record: vi.fn() } as never, {} as never, {} as never, {} as never, {} as never));
  const { task } = await service.createTask(fixture.authorId, fixture.workId, fixture.chapterId, {
    tool, input_summary: { selection: { from: 0, to: 10 }, ...extraSummary }, idempotency_key: idempotencyKey()
  });
  return fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  mapperCalls = 0;
  mapperStale = false;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await destroyWritingFixture(fixture);
});

describe('AiTaskProcessor', () => {
  it('runs a queued task to success: running → model → mapper → succeeded with revision_set_id', async () => {
    const task = await createQueuedTask();
    const model = new MockAiModelProvider();
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('succeeded');
    expect(stored.result_revision_set_id).not.toBeNull();
    expect(stored.attempts).toBe(1);
    expect(mapperCalls).toBe(1);

    const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
    const types = events.map((e) => e.type);
    expect(types).toContain('running');
    expect(types).toContain('succeeded');
    // 事件序号单调递增
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i]!.event_seq).toBeGreaterThan(events[i - 1]!.event_seq);
    }
    const succeeded = events.find((e) => e.type === 'succeeded')!;
    expect(succeeded.payload.revision_set_id).toBe(stored.result_revision_set_id);
    expect(succeeded.payload.stale).toBe(false);
  });

  // 06 域 T1.4（D-3=A）：任务绑定 Agent 的三个参数真实透传到 Provider 上下文
  it('passes Agent model_config temperature / max_tokens / system_prompt to the provider', async () => {
    const task = await createQueuedTask();
    expect(task.agent_id).not.toBeNull();
    const agentRepo = fixture.dataSource.getRepository(AgentEntity);
    const agent = await agentRepo.findOneByOrFail({ id: task.agent_id! });
    await agentRepo.update(
      { id: agent.id },
      {
        model_config: {
          ...(agent.model_config ?? {}),
          temperature: 0.2,
          max_tokens: 1234,
          system_prompt: '你是测试用文风助手'
        }
      }
    );

    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.temperature).toBe(0.2);
    expect(contextArg?.maxTokens).toBe(1234);
    expect(contextArg?.systemPrompt).toBe('你是测试用文风助手');
  });

  it('renders server-assembled knowledge context into model and records meta on succeeded event (D12 / §5.7.1)', async () => {
    // 服务端组装（KNOWLEDGE_INJECTION 测试环境默认开）：真源是 DB 条目，不是前端快照
    const worldId = await seedKnowledgeEntry('setting', '世界观', '灵气复苏三百年后。');
    const characterId = await seedKnowledgeEntry('article', '林川', '外卖员觉醒。');
    const dropped = randomUUID();
    const task = await createQueuedTask('continue', {
      entry_ids: [worldId, characterId],
      knowledge_injection: {
        refs: [{ entry_id: dropped, title: '前端快照条目', entry_type: 'world', excerpt: '不应被采用', source: 'manual' }],
        total_chars: 6,
        dropped_entry_ids: [dropped]
      }
    });
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    // 渲染块来自服务端解析：含【参考素材】与两个 DB 条目，不含前端快照条目
    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toContain('【参考素材】');
    expect(contextArg?.knowledgePromptBlock).toContain('《世界观》');
    expect(contextArg?.knowledgePromptBlock).toContain('《林川》');
    expect(contextArg?.knowledgePromptBlock).not.toContain('前端快照条目');

    // 事件 meta 记录实际带入（服务端结果）与被丢弃条目
    const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
    const succeeded = events.find((e) => e.type === 'succeeded')!;
    const meta = succeeded.payload.knowledge_injection as {
      included_entry_ids: string[];
      dropped_entry_ids: string[];
      total_chars: number;
    };
    expect(meta.included_entry_ids.sort()).toEqual([worldId, characterId].sort());
    expect(meta.dropped_entry_ids).toEqual([]);
    expect(meta.total_chars).toBeGreaterThan(0);

    // 服务端组装结果回写 input_summary.knowledge_injection（审计/重放真源）
    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    const snapshot = stored.input_summary.knowledge_injection as { refs: { entry_id: string }[] };
    expect(snapshot.refs.map((ref) => ref.entry_id).sort()).toEqual([worldId, characterId].sort());
  });

  it('falls back to the front-end snapshot when KNOWLEDGE_INJECTION is off (关闭态与改造前一致)', async () => {
    const env = (await import('../config/env')).env as { KNOWLEDGE_INJECTION: boolean };
    const original = env.KNOWLEDGE_INJECTION;
    env.KNOWLEDGE_INJECTION = false;
    try {
      const snapshotEntry = randomUUID();
      const task = await createQueuedTask('continue', {
        knowledge_injection: {
          refs: [
            { entry_id: snapshotEntry, title: '前端快照条目', entry_type: 'world', excerpt: '关闭态沿用', source: 'manual' }
          ],
          total_chars: 6,
          dropped_entry_ids: []
        }
      });
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      processor = new AiTaskProcessor(fixture.dataSource, {
        record: vi.fn(async () => ({ id: randomUUID() }))
      } as never, model, makeMapper(), new AiTaskEventBus());

      await processor.process(makeJob(task.id, 0));

      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.knowledgePromptBlock).toContain('《前端快照条目》');
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      const snapshot = stored.input_summary.knowledge_injection as { refs: { entry_id: string }[] };
      // 关闭态不写回：快照原样保留
      expect(snapshot.refs[0]!.entry_id).toBe(snapshotEntry);
    } finally {
      env.KNOWLEDGE_INJECTION = original;
    }
  });

  it('drops deleted entries when the server assembles the context', async () => {
    const liveId = await seedKnowledgeEntry('setting', '有效条目', '仍在库中的设定。');
    const deletedId = await seedKnowledgeEntry('setting', '已删条目', '已被删除的设定。');
    await fixture.dataSource.query(`UPDATE knowledge_entries SET deleted_at = now() WHERE id = $1`, [deletedId]);
    const task = await createQueuedTask('continue', { entry_ids: [liveId, deletedId] });
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toContain('《有效条目》');
    expect(contextArg?.knowledgePromptBlock).not.toContain('已删条目');
    const succeeded = (
      await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id })
    ).find((e) => e.type === 'succeeded')!;
    const meta = succeeded.payload.knowledge_injection as { included_entry_ids: string[] };
    expect(meta.included_entry_ids).toEqual([liveId]);
  });

  it('treats malformed knowledge_injection as empty injection (D12 fallback)', async () => {
    const task = await createQueuedTask('continue', { knowledge_injection: { refs: 'bad' } });
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toBe('');
    const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
    const succeeded = events.find((e) => e.type === 'succeeded')!;
    expect(succeeded.payload.knowledge_injection).toEqual({
      included_entry_ids: [],
      dropped_entry_ids: [],
      total_chars: 0
    });
  });

  it('assembles knowledge through ContextPort when KNOWLEDGE_INJECTION is on (P0-3)', async () => {
    const entryId = await seedKnowledgeEntry('article', '来源条目', '由 ContextPort 组装的知识条目。');
    const task = await createQueuedTask('continue', { entry_ids: [entryId] });
    const assembleSpy = vi.spyOn(KnowledgeContextService.prototype, 'resolveForGeneration');
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    // ContextPort 被调用一次：作者 / 作品 / 点选条目原样透传，不重复构建子图（§7.2）
    expect(assembleSpy).toHaveBeenCalledTimes(1);
    const [authorId, workId, request] = assembleSpy.mock.calls[0]!;
    expect(authorId).toBe(fixture.authorId);
    expect(workId).toBe(fixture.workId);
    expect(request.extra_entry_ids).toEqual([entryId]);
    expect(request.include_subgraph).toBe(false);

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toContain('《来源条目》');
    expect(contextArg?.knowledgePromptBlock).toContain('【参考素材】');
  });

  it('把推荐「加入生成」extras 同时交给 ContextPort（卷 F 第五部）', async () => {
    const extraEntry = await seedKnowledgeEntry('article', '推荐条目', '推荐加入生成的条目。');
    const extraFocus = randomUUID();
    const task = await createQueuedTask('continue', {
      extra_focus_ids: [extraFocus],
      extra_entry_ids: [extraEntry]
    });
    const assembleSpy = vi.spyOn(KnowledgeContextService.prototype, 'resolveForGeneration');
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const [, , request] = assembleSpy.mock.calls[0]!;
    // 同一份 extras：焦点与条目都进入 ContextPort，条目不丢（extra 优先于普通 retrieve）
    expect(request.extra_focus_ids).toEqual([extraFocus]);
    expect(request.extra_entry_ids).toEqual([extraEntry]);
    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toContain('《推荐条目》');
  });

  it('does not touch ContextPort when KNOWLEDGE_INJECTION is off (关闭态零查询)', async () => {
    const env = (await import('../config/env')).env as { KNOWLEDGE_INJECTION: boolean };
    const original = env.KNOWLEDGE_INJECTION;
    env.KNOWLEDGE_INJECTION = false;
    try {
      const task = await createQueuedTask('continue');
      const assembleSpy = vi.spyOn(KnowledgeContextService.prototype, 'resolveForGeneration');
      const querySpy = vi.spyOn(fixture.dataSource, 'query');
      const model = new MockAiModelProvider();
      processor = new AiTaskProcessor(fixture.dataSource, {
        record: vi.fn(async () => ({ id: randomUUID() }))
      } as never, model, makeMapper(), new AiTaskEventBus());

      await processor.process(makeJob(task.id, 0));

      expect(assembleSpy).not.toHaveBeenCalled();
      const knowledgeQueries = querySpy.mock.calls.filter(([sql]) => String(sql).includes('knowledge_'));
      expect(knowledgeQueries).toEqual([]);
    } finally {
      env.KNOWLEDGE_INJECTION = original;
    }
  });

  it('fail-open: a ContextPort error yields an empty injection and the task still succeeds (P0-3)', async () => {
    const entryId = await seedKnowledgeEntry('article', '故障条目', 'ContextPort 故障时不应阻断。');
    const task = await createQueuedTask('continue', { entry_ids: [entryId] });
    vi.spyOn(KnowledgeContextService.prototype, 'assemble').mockRejectedValueOnce(new Error('context down'));
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('succeeded');
    expect(generateSpy.mock.calls[0]?.[0]?.knowledgePromptBlock).toBe('');
    const succeeded = (
      await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id })
    ).find((e) => e.type === 'succeeded')!;
    expect((succeeded.payload.knowledge_injection as { included_entry_ids: string[] }).included_entry_ids).toEqual([]);
  });

  it('keeps partial_errors out of the prompt while still injecting references (P0-3)', async () => {
    const entryId = await seedKnowledgeEntry('article', '软失败条目', '软失败不影响注入。');
    const task = await createQueuedTask('continue', { entry_ids: [entryId] });
    vi.spyOn(KnowledgeContextService.prototype, 'resolveForGeneration').mockResolvedValueOnce({
      subgraph_block: null,
      reference_blocks: [
        { entry_id: entryId, title: '软失败条目', type: 'article', snippet: '软失败不影响注入。', source: 'extra' }
      ],
      meta: { entry_ids: [entryId], truncated: true, chars: 12, scope_used: 'work_then_global', partial_errors: ['subgraph_timeout'] }
    });
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.knowledgePromptBlock).toContain('《软失败条目》');
    expect(contextArg?.knowledgePromptBlock).not.toContain('subgraph_timeout');
    expect(contextArg?.subgraphPromptBlock).toBe('');
  });

  it('passes input_summary.subgraph.rendered to the provider as subgraphPromptBlock (M3c-7 T08)', async () => {
    const seedId = randomUUID();
    const task = await createQueuedTask();
    const repo = fixture.dataSource.getRepository(AiTaskEntity);
    const stored = await repo.findOneByOrFail({ id: task.id });
    stored.input_summary = {
      ...stored.input_summary,
      subgraph: {
        version: 1,
        rendered: '【关系约束】\n- 林川 —[宿敌]→ 陈默',
        node_ids: [seedId],
        edge_ids: [],
        seed_ids: [seedId],
        budget: 600,
        used: 20,
        degraded: false,
        reasons: []
      }
    };
    await repo.save(stored);
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const contextArg = generateSpy.mock.calls[0]?.[0];
    expect(contextArg?.subgraphPromptBlock).toContain('【关系约束】');
    expect(contextArg?.subgraphPromptBlock).toContain('宿敌');
  });

  it('treats malformed input_summary.subgraph as an empty block (M3c-7 T08 fallback)', async () => {
    const task = await createQueuedTask('continue', { subgraph: { version: 2, rendered: 42 } });
    const model = new MockAiModelProvider();
    const generateSpy = vi.spyOn(model, 'generate');
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    expect(generateSpy.mock.calls[0]?.[0]?.subgraphPromptBlock).toBe('');
  });

  it('marks stale when the mapper reports a stale result', async () => {
    const task = await createQueuedTask();
    mapperStale = true;
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, new MockAiModelProvider(), makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('succeeded');
    const succeeded = await fixture.dataSource.getRepository(AiTaskEventEntity).findOneBy({
      task_id: task.id, type: 'succeeded'
    });
    expect(succeeded!.payload.stale).toBe(true);
  });

  it('rethrows a retryable model error on a non-final attempt without marking failed', async () => {
    const task = await createQueuedTask();
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, new MockAiModelProvider({ fail: true }), makeMapper(), new AiTaskEventBus());

    await expect(processor.process(makeJob(task.id, 0))).rejects.toBeInstanceOf(AiModelError);

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('running'); // 保留 running，等待 BullMQ 退避重试
    expect(stored.error).toBeNull();
  });

  it('marks failed on the final attempt after retries are exhausted', async () => {
    const task = await createQueuedTask();
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, new MockAiModelProvider({ fail: true }), makeMapper(), new AiTaskEventBus());

    // 第 3 次尝试（attemptsMade=2, total=3）→ 超限标 failed
    await expect(processor.process(makeJob(task.id, 2, 3))).rejects.toBeInstanceOf(AiModelError);

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('failed');
    expect(stored.error).toMatchObject({ code: 'MOCK_FAIL', retryable: true });

    const failed = await fixture.dataSource.getRepository(AiTaskEventEntity).findOneBy({
      task_id: task.id, type: 'failed'
    });
    expect(failed).not.toBeNull();
    expect(failed!.payload.code).toBe('MOCK_FAIL');
  });

  it('marks failed immediately and throws UnrecoverableError for a non-retryable model error', async () => {
    const task = await createQueuedTask();
    const failingModel = {
      async generate(): Promise<never> {
        throw new AiModelError('permission denied', false, 'MOCK_FATAL');
      }
    };
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, failingModel, makeMapper(), new AiTaskEventBus());

    await expect(processor.process(makeJob(task.id, 0))).rejects.toBeInstanceOf(UnrecoverableError);

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('failed');
    expect(stored.error).toMatchObject({ code: 'MOCK_FATAL', retryable: false });
  });

  it('skips result landing when the task is cancelled during execution', async () => {
    const task = await createQueuedTask();
    const model = {
      async generate(): Promise<{ candidateDocument: ProseMirrorNode }> {
        // 模拟执行期间被取消：置为 cancelled
        await fixture.dataSource.getRepository(AiTaskEntity).update({ id: task.id }, { status: 'cancelled' });
        return { candidateDocument: { type: 'doc', content: [] } };
      }
    };
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('cancelled'); // 不覆盖取消状态
    expect(stored.result_revision_set_id).toBeNull();
    expect(mapperCalls).toBe(0);
  });

  it('skips execution when the task is already terminal (idempotent re-delivery)', async () => {
    const task = await createQueuedTask();
    await fixture.dataSource.getRepository(AiTaskEntity).update({ id: task.id }, { status: 'succeeded' });
    const model = new MockAiModelProvider();
    processor = new AiTaskProcessor(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, model, makeMapper(), new AiTaskEventBus());

    await processor.process(makeJob(task.id, 0));

    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.status).toBe('succeeded');
    expect(mapperCalls).toBe(0); // 未重复执行
  });

  it('dispatches scope=character_map to CharacterMapTaskHandler and succeeds', async () => {
    const service = new AiTaskService(fixture.dataSource, {
      record: vi.fn(async () => ({ id: randomUUID() }))
    } as never, {
      enqueue: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined)
    }, new AiTaskEventBus(),
    new AgentService(fixture.dataSource, { record: vi.fn() } as never, {} as never, {} as never, {} as never, {} as never));
    const { task } = await service.createCharacterMapTask(fixture.authorId, fixture.workId, {
      tool: 'character_map_generate',
      inputSummary: { work_id: fixture.workId },
      idempotencyKey: `cmap-${randomUUID()}`
    });
    const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
    expect(stored.scope).toBe('character_map');

    const mapHandler = {
      handle: vi.fn(async () => ({ relations_created: 2 }))
    } as unknown as CharacterMapTaskHandler;
    processor = new AiTaskProcessor(
      fixture.dataSource,
      { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
      new MockAiModelProvider(),
      makeMapper(),
      new AiTaskEventBus(),
      undefined,
      undefined,
      undefined, // characterHandler
      mapHandler, // characterMapHandler（第 9 参数）
      undefined,
      undefined
    );

    await processor.process(makeJob(stored.id, 0));

    expect(mapHandler.handle).toHaveBeenCalledWith(expect.objectContaining({
      taskId: stored.id,
      authorId: fixture.authorId,
      workId: fixture.workId,
      tool: 'character_map_generate'
    }));
    const done = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: stored.id });
    expect(done.status).toBe('succeeded');
    expect(mapperCalls).toBe(0); // 建图不产生 revision_set
  });

  it('W28 P1：候选上限按作者生效值收敛，请求 5 条时按作者上限生成', async () => {
    const task = await createQueuedTask('continue', {
      mode: 'continue', from: 0, to: 0, length: 0, candidates: 5
    });
    // 通用 createTask 未按 tool 推导 scope，这里显式置为 editor 以进入选区分支
    await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, { scope: 'editor' });
    processor = new AiTaskProcessor(
      fixture.dataSource,
      { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
      new MockAiModelProvider(),
      makeMapper(),
      new AiTaskEventBus(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new MockSelectionRewriteProvider(),
      // 逐作者生效值：该作者把候选上限调到 5
      {
        getEffectiveValue: async (_authorId: string, key: string) =>
          key === 'writing.selection_max_candidates' ? 5 : undefined
      } as never
    );

    await processor.process(makeJob(task.id, 0));

    const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
    expect(events.filter((event) => event.type === 'candidate')).toHaveLength(5);
    expect(events.find((event) => event.type === 'succeeded')?.payload.candidates_count).toBe(5);
  });

  it('W28 P1：未接线作者沿用默认候选上限 3（请求 5 收敛为 3）', async () => {
    const task = await createQueuedTask('continue', {
      mode: 'continue', from: 0, to: 0, length: 0, candidates: 5
    });
    await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, { scope: 'editor' });
    processor = new AiTaskProcessor(
      fixture.dataSource,
      { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
      new MockAiModelProvider(),
      makeMapper(),
      new AiTaskEventBus(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new MockSelectionRewriteProvider()
    );

    await processor.process(makeJob(task.id, 0));

    const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
    expect(events.filter((event) => event.type === 'candidate')).toHaveLength(3);
  });

  // ═══════════════════════════════════════════════════════════════════
  // 模型配置中心 P3：执行层模型解析接入
  // ═══════════════════════════════════════════════════════════════════

  it('P3：开关开启时章节任务写入 input_summary.model_resolution 快照并透传 model', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'glm-4-plus',
          resolution: {
            model_catalog_id: randomUUID(),
            provider: 'openai',
            model_id: 'glm-4-plus',
            connection_type: 'provider',
            source_scope: 'function',
            source_ref: 'chapter',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        model,
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver
      );

      await processor.process(makeJob(task.id, 0));

      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.model).toBe('glm-4-plus');
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      const resolution = stored.input_summary.model_resolution as {
        model_id: string;
        source_scope: string;
      };
      expect(resolution.model_id).toBe('glm-4-plus');
      expect(resolution.source_scope).toBe('function');
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3：开关关闭时章节任务零行为变化（不写快照、不透传 model）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = false;
    try {
      const task = await createQueuedTask();
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      const fakeResolver = {
        isEnabled: () => false,
        resolveForExecution: async () => null
      } as unknown as ModelExecutionResolver;
      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        model,
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver
      );

      await processor.process(makeJob(task.id, 0));

      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.model).toBeUndefined();
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.input_summary.model_resolution).toBeUndefined();
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3：解析失败 fail-open 回落既有模型（不写快照、不透传 model、任务仍成功）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => null // 解析失败 / cURL 条目 → null
      } as unknown as ModelExecutionResolver;
      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        model,
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver
      );

      await processor.process(makeJob(task.id, 0));

      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.model).toBeUndefined();
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      expect(stored.input_summary.model_resolution).toBeUndefined();
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // 模型配置中心 P3b：cURL 条目运行时接入（章节链路）
  // ═══════════════════════════════════════════════════════════════════

  it('P3b：cURL 条目解密模板失败时 fail-open 回落既有 Provider（任务仍成功，不写 cURL 运行时日志）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      const catalogId = randomUUID();
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-1',
          resolution: {
            model_catalog_id: catalogId,
            provider: 'other',
            model_id: 'curl-model-1',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'chapter',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      // 解密模板抛错 → cURL 运行时不可用，fail-open 回落 this.model
      const connectionService = {
        getConnectionTemplate: vi.fn(async () => {
          throw new Error('cURL 模板解密失败（密钥版本不在当前密钥环中）');
        })
      } as unknown as ModelConnectionService;

      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        model,
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver,
        connectionService
      );

      await processor.process(makeJob(task.id, 0));

      // fail-open：回落既有 Provider 且透传 model 名
      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.model).toBe('curl-model-1');
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      // 快照落账 connection_type=curl_openai_chat，但绝不落模板/凭据
      const resolution = stored.input_summary.model_resolution as {
        model_id: string;
        connection_type: string;
      };
      expect(resolution.model_id).toBe('curl-model-1');
      expect(resolution.connection_type).toBe('curl_openai_chat');
      expect(JSON.stringify(stored.input_summary)).not.toContain('Bearer');
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3b：cURL 条目未注入连接服务时 fail-open 回落既有 Provider（任务仍成功）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const model = new MockAiModelProvider();
      const generateSpy = vi.spyOn(model, 'generate');
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-1',
          resolution: {
            model_catalog_id: randomUUID(),
            provider: 'other',
            model_id: 'curl-model-1',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'chapter',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;

      // modelConnectionService 缺省（null）→ cURL 运行时不可用，fail-open
      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        model,
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver,
        undefined
      );

      await processor.process(makeJob(task.id, 0));

      const contextArg = generateSpy.mock.calls[0]?.[0];
      expect(contextArg?.model).toBe('curl-model-1');
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3b：选区链路 cURL 条目解密失败时 fail-open 回落既有选区 Provider（任务仍成功）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask('continue', {
        mode: 'continue', from: 0, to: 0, length: 0, candidates: 3
      });
      // 通用 createTask 未按 tool 推导 scope，显式置为 editor 进入选区分支
      await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, { scope: 'editor' });
      const selectionRewrite = new MockSelectionRewriteProvider();
      const generateSpy = vi.spyOn(selectionRewrite, 'generate');
      const catalogId = randomUUID();
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-editor',
          resolution: {
            model_catalog_id: catalogId,
            provider: 'other',
            model_id: 'curl-model-editor',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'editor',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      const connectionService = {
        getConnectionTemplate: vi.fn(async () => {
          throw new Error('cURL 模板解密失败');
        })
      } as unknown as ModelConnectionService;

      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        new MockAiModelProvider(),
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        selectionRewrite,
        undefined,
        undefined,
        fakeResolver,
        connectionService
      );

      await processor.process(makeJob(task.id, 0));

      // fail-open：解密失败回落既有选区 Provider，候选照常产出
      expect(generateSpy).toHaveBeenCalledTimes(1);
      const events = await fixture.dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: task.id });
      expect(events.find((event) => event.type === 'succeeded')?.payload.candidates_count).toBe(3);
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      expect(connectionService.getConnectionTemplate).toHaveBeenCalledWith(
        fixture.authorId,
        catalogId
      );
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3b：选区链路 cURL 条目逐请求构造 cURL 客户端执行（候选文本来自 cURL 响应）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask('continue', {
        mode: 'continue', from: 0, to: 0, length: 20, candidates: 3
      });
      await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, { scope: 'editor' });
      const catalogId = randomUUID();
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-editor',
          resolution: {
            model_catalog_id: catalogId,
            provider: 'other',
            model_id: 'curl-model-editor',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'editor',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      const connectionService = {
        getConnectionTemplate: vi.fn(async () => ({
          id: 'conn-editor',
          template: JSON.stringify({
            type: 'curl_openai_chat',
            protocol_version: 1,
            method: 'POST',
            url: 'https://api.example.com/v1/chat/completions',
            headers: { 'content-type': 'application/json', authorization: 'Bearer editor-key' },
            body: { model: 'curl-model-editor', messages: [{ role: 'user', content: 'placeholder' }] },
            auth: 'bearer'
          })
        }))
      } as unknown as ModelConnectionService;
      const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '改写后的选区内容（来自 cURL 端点）' } }]
          }),
          { status: 200 }
        )
      );
      vi.stubGlobal('fetch', fetcher);

      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        new MockAiModelProvider(),
        makeMapper(),
        new AiTaskEventBus(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver,
        connectionService
      );

      await processor.process(makeJob(task.id, 0));

      // cURL 客户端被真实构造并发出请求（逐请求替换选区 chat 端口），任务不因 cURL 执行失败而阻断
      expect(fetcher).toHaveBeenCalledTimes(1);
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      const init = fetcher.mock.calls[0]![1] as { headers: Record<string, string>; body: string };
      expect(init.headers['authorization']).toBe('Bearer editor-key');
      expect(JSON.parse(init.body).model).toBe('curl-model-editor');
      vi.unstubAllGlobals();
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3b：剧情链路 cURL 条目解密失败时 fail-open 回落既有剧情 Provider（任务仍成功）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const draftId = randomUUID();
      await fixture.dataSource.getRepository(PlotGenerationDraftEntity).save({
        id: draftId,
        work_id: fixture.workId,
        source: 'outline',
        input_text: '测试剧情大纲',
        input_chapter_id: null,
        status: 'pending',
        payload: null,
        error: null,
        task_id: task.id,
        source_range: null,
        diff_json: null,
        merge_key: null,
        merge_result: null
      } as never);
      await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, {
        scope: 'plot',
        tool: 'plot_generate',
        input_summary: { draft_id: draftId, source: 'outline' }
      });

      const plotModel = new MockPlotModelProvider();
      const generateTreeSpy = vi.spyOn(plotModel, 'generateTree');
      const catalogId = randomUUID();
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-plot',
          resolution: {
            model_catalog_id: catalogId,
            provider: 'other',
            model_id: 'curl-model-plot',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'plot',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      const connectionService = {
        getConnectionTemplate: vi.fn(async () => {
          throw new Error('cURL 模板解密失败');
        })
      } as unknown as ModelConnectionService;

      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        new MockAiModelProvider(),
        makeMapper(),
        new AiTaskEventBus(),
        plotModel,
        new PlotTaskHandler(),
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver,
        connectionService
      );

      await processor.process(makeJob(task.id, 0));

      // fail-open：解密失败回落既有剧情 Provider，generateTree 被调用
      expect(generateTreeSpy).toHaveBeenCalledTimes(1);
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      expect(connectionService.getConnectionTemplate).toHaveBeenCalledWith(fixture.authorId, catalogId);
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });

  it('P3b：剧情链路 cURL 条目逐请求构造 cURL 客户端执行（generateTree 由 cURL Provider 驱动）', async () => {
    const env = (await import('../config/env')).env as { MODEL_CONFIG_CENTER: boolean };
    const original = env.MODEL_CONFIG_CENTER;
    env.MODEL_CONFIG_CENTER = true;
    try {
      const task = await createQueuedTask();
      const draftId = randomUUID();
      await fixture.dataSource.getRepository(PlotGenerationDraftEntity).save({
        id: draftId,
        work_id: fixture.workId,
        source: 'outline',
        input_text: '测试剧情大纲',
        input_chapter_id: null,
        status: 'pending',
        payload: null,
        error: null,
        task_id: task.id,
        source_range: null,
        diff_json: null,
        merge_key: null,
        merge_result: null
      } as never);
      await fixture.dataSource.getRepository(AiTaskEntity).update(task.id, {
        scope: 'plot',
        tool: 'plot_generate',
        input_summary: { draft_id: draftId, source: 'outline' }
      });

      const catalogId = randomUUID();
      const fakeResolver = {
        isEnabled: () => true,
        resolveForExecution: async () => ({
          model: 'curl-model-plot',
          resolution: {
            model_catalog_id: catalogId,
            provider: 'other',
            model_id: 'curl-model-plot',
            connection_type: 'curl_openai_chat',
            source_scope: 'function',
            source_ref: 'plot',
            fallback_reasons: []
          }
        })
      } as unknown as ModelExecutionResolver;
      const connectionService = {
        getConnectionTemplate: vi.fn(async () => ({
          id: 'conn-plot',
          template: JSON.stringify({
            type: 'curl_openai_chat',
            protocol_version: 1,
            method: 'POST',
            url: 'https://api.example.com/v1/chat/completions',
            headers: { 'content-type': 'application/json', authorization: 'Bearer plot-key' },
            body: { model: 'curl-model-plot', messages: [{ role: 'user', content: 'placeholder' }] },
            auth: 'bearer'
          })
        }))
      } as unknown as ModelConnectionService;
      const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '{"nodes":[{"title":"开端","content":"主角启程","parent_index":null}]}'
                }
              }
            ]
          }),
          { status: 200 }
        )
      );
      vi.stubGlobal('fetch', fetcher);

      processor = new AiTaskProcessor(
        fixture.dataSource,
        { record: vi.fn(async () => ({ id: randomUUID() })) } as never,
        new MockAiModelProvider(),
        makeMapper(),
        new AiTaskEventBus(),
        new MockPlotModelProvider(),
        new PlotTaskHandler(),
        undefined,
        undefined,
        undefined,
        undefined,
        new MockSelectionRewriteProvider(),
        undefined,
        undefined,
        fakeResolver,
        connectionService
      );

      await processor.process(makeJob(task.id, 0));

      // cURL 客户端真实执行 generateTree（逐请求替换剧情 chat 端口）
      expect(fetcher).toHaveBeenCalledTimes(1);
      const stored = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: task.id });
      expect(stored.status).toBe('succeeded');
      const init = fetcher.mock.calls[0]![1] as { headers: Record<string, string>; body: string };
      expect(init.headers['authorization']).toBe('Bearer plot-key');
      expect(JSON.parse(init.body).model).toBe('curl-model-plot');
      vi.unstubAllGlobals();
    } finally {
      env.MODEL_CONFIG_CENTER = original;
    }
  });
});
