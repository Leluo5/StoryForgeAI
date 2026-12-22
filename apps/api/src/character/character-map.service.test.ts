import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AiTaskService, type AiTaskQueuePort } from '../ai/ai-task.service';
import { AiTaskEventBus } from '../ai/ai-task.sse';
import { AgentService } from '../agent/agent.service';
import { CharacterMapService, CHARACTER_MAP_TOOL } from './character-map.service';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';

let fixture: WritingFixture;
let service: CharacterMapService;
let enqueued: string[];

beforeEach(async () => {
  fixture = await createWritingFixture();
  enqueued = [];
  const queue: AiTaskQueuePort = {
    enqueue: vi.fn(async (taskId: string) => { enqueued.push(taskId); }),
    remove: vi.fn(async () => undefined)
  };
  const aiTaskService = new AiTaskService(
    fixture.dataSource,
    { record: vi.fn(async () => ({ id: 'audit-1', action: 'ai_task_create', target_type: 'ai_task', target_id: 't-1', detail: {}, actor_id: fixture.authorId, created_at: new Date().toISOString() })) } as never,
    queue,
    new AiTaskEventBus(),
    new AgentService(fixture.dataSource, { record: vi.fn() } as never, {} as never, {} as never, {} as never, {} as never)
  );
  service = new CharacterMapService(fixture.dataSource, aiTaskService);
});

afterEach(() => destroyWritingFixture(fixture));

describe('CharacterMapService', () => {
  it('发起建图：创建 scope=character_map 的排队任务并入队', async () => {
    const { aiTaskId } = await service.generate(fixture.authorId, fixture.workId);
    const task = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: aiTaskId });
    expect(task.scope).toBe('character_map');
    expect(task.tool).toBe(CHARACTER_MAP_TOOL);
    expect(task.chapter_id).toBeNull();
    expect(task.base_version).toBe(0);
    expect(task.status).toBe('queued');
    expect(enqueued).toEqual([aiTaskId]);
  });

  it('在途重复发起（queued）：返回既有任务不重复入队', async () => {
    const first = await service.generate(fixture.authorId, fixture.workId);
    enqueued.length = 0;
    const second = await service.generate(fixture.authorId, fixture.workId);
    expect(second.aiTaskId).toBe(first.aiTaskId);
    expect(enqueued).toEqual([]);
  });

  it('作品不存在 → 404', async () => {
    await expect(service.generate(fixture.authorId, randomUUID())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('查询任务归属校验：非作者作品 → 404', async () => {
    const { aiTaskId } = await service.generate(fixture.authorId, fixture.workId);
    await expect(service.getTask(fixture.otherAuthorId, fixture.workId, aiTaskId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('查询任务：作者可读且返回 AiTask', async () => {
    const { aiTaskId } = await service.generate(fixture.authorId, fixture.workId);
    const task = await service.getTask(fixture.authorId, fixture.workId, aiTaskId);
    expect(task.id).toBe(aiTaskId);
    expect(task.scope).toBe('character_map');
    expect(task.summary).toBeNull(); // 未收尾：无统计
  });

  it('成功后再次发起：新建任务并入队（支持「重新建图」，幂等键带 attempt 序号）', async () => {
    const first = await service.generate(fixture.authorId, fixture.workId);
    const repo = fixture.dataSource.getRepository(AiTaskEntity);
    await repo.update({ id: first.aiTaskId }, { status: 'succeeded' });
    enqueued.length = 0;

    const second = await service.generate(fixture.authorId, fixture.workId);
    expect(second.aiTaskId).not.toBe(first.aiTaskId);
    expect(enqueued).toEqual([second.aiTaskId]);

    const firstRow = await repo.findOneByOrFail({ id: first.aiTaskId });
    const secondRow = await repo.findOneByOrFail({ id: second.aiTaskId });
    expect(firstRow.idempotency_key).toBe(`character_map:generate:${fixture.workId}:0`);
    expect(secondRow.idempotency_key).toBe(`character_map:generate:${fixture.workId}:1`);
    expect(secondRow.status).toBe('queued');
  });

  it('失败后再次发起：同样新建任务（失败重试不被旧幂等键挡住）', async () => {
    const first = await service.generate(fixture.authorId, fixture.workId);
    await fixture.dataSource
      .getRepository(AiTaskEntity)
      .update({ id: first.aiTaskId }, { status: 'failed', error: { code: 'UPSTREAM' } });
    enqueued.length = 0;

    const retry = await service.generate(fixture.authorId, fixture.workId);
    expect(retry.aiTaskId).not.toBe(first.aiTaskId);
    expect(enqueued).toEqual([retry.aiTaskId]);
  });

  it('在途任务（running）重复发起：复用既有任务，不再入队', async () => {
    const first = await service.generate(fixture.authorId, fixture.workId);
    await fixture.dataSource
      .getRepository(AiTaskEntity)
      .update({ id: first.aiTaskId }, { status: 'running' });
    enqueued.length = 0;

    const again = await service.generate(fixture.authorId, fixture.workId);
    expect(again.aiTaskId).toBe(first.aiTaskId);
    expect(enqueued).toEqual([]);
  });

  it('查询任务：succeeded 事件统计映射为 summary，无事件时为 null', async () => {
    const { aiTaskId } = await service.generate(fixture.authorId, fixture.workId);
    const events = fixture.dataSource.getRepository(AiTaskEventEntity);
    // 建图任务创建时已写一条 queued 事件（event_seq=1），收尾事件取 2
    await events.save(
      events.create({
        id: randomUUID(),
        task_id: aiTaskId,
        event_seq: 2,
        type: 'succeeded',
        payload: {
          tool: CHARACTER_MAP_TOOL,
          relations_considered: 4,
          relations_created: 2,
          relations_skipped_missing_char: 1,
          relations_skipped_self: 0,
          relations_skipped_dup: 1,
          relations_skipped_unknown_type: 0
        }
      })
    );
    const task = await service.getTask(fixture.authorId, fixture.workId, aiTaskId);
    expect(task.summary).toEqual({
      relations_considered: 4,
      relations_created: 2,
      relations_skipped_missing_char: 1,
      relations_skipped_self: 0,
      relations_skipped_dup: 1,
      relations_skipped_unknown_type: 0
    });

    // 无 succeeded 事件（进行中 / 失败）→ null，不抛错
    await fixture.dataSource
      .getRepository(AiTaskEntity)
      .update({ id: aiTaskId }, { status: 'succeeded' });
    const second = await service.generate(fixture.authorId, fixture.workId);
    const bare = await service.getTask(fixture.authorId, fixture.workId, second.aiTaskId);
    expect(bare.summary).toBeNull();
  });

  // 批次 5 T5.1：回退样本 / 输入截断随 succeeded 事件透传；旧事件缺字段时 summary 维持原形状
  it('查询任务：type_fallbacks 与 input_truncated 透传，旧事件缺字段时为空', async () => {
    const { aiTaskId } = await service.generate(fixture.authorId, fixture.workId);
    const events = fixture.dataSource.getRepository(AiTaskEventEntity);
    await events.save(
      events.create({
        id: randomUUID(),
        task_id: aiTaskId,
        event_seq: 2,
        type: 'succeeded',
        payload: {
          tool: CHARACTER_MAP_TOOL,
          relations_considered: 3,
          relations_created: 2,
          relations_skipped_missing_char: 1,
          relations_skipped_self: 0,
          relations_skipped_dup: 0,
          relations_skipped_unknown_type: 0,
          type_fallbacks: { count: 2, samples: ['莫须有'] },
          input_truncated: true
        }
      })
    );
    const task = await service.getTask(fixture.authorId, fixture.workId, aiTaskId);
    expect(task.summary?.type_fallbacks).toEqual({ count: 2, samples: ['莫须有'] });
    expect(task.summary?.input_truncated).toBe(true);

    // 旧事件（无新增字段）→ 两个键都不出现，行为与改动前一致
    await fixture.dataSource.getRepository(AiTaskEntity).update({ id: aiTaskId }, { status: 'succeeded' });
    const legacyTask = await service.generate(fixture.authorId, fixture.workId);
    await events.save(
      events.create({
        id: randomUUID(),
        task_id: legacyTask.aiTaskId,
        event_seq: 2,
        type: 'succeeded',
        payload: {
          tool: CHARACTER_MAP_TOOL,
          relations_considered: 0,
          relations_created: 0,
          relations_skipped_missing_char: 0,
          relations_skipped_self: 0,
          relations_skipped_dup: 0,
          relations_skipped_unknown_type: 0
        }
      })
    );
    const legacy = await service.getTask(fixture.authorId, fixture.workId, legacyTask.aiTaskId);
    expect(legacy.summary).not.toHaveProperty('type_fallbacks');
    expect(legacy.summary).not.toHaveProperty('input_truncated');
  });
});
