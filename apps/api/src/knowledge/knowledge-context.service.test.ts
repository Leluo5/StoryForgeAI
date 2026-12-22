// ContextPort 服务层单测（P0-3）：与旧注入等价、fail-open、partial_errors 只进 meta、作者级限流
// 依赖真实 PostgreSQL（writing-fixture 提供作者/作品；与 ai-task.processor.test 同口径）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { env } from '../config/env';
import {
  KnowledgeContextService,
  type KnowledgeSubgraphPort
} from './knowledge-context.service';
import type { KnowledgeContextRequest } from '@storyforge/contracts';
import { KnowledgeInjectionService, renderKnowledgePromptBlock } from './knowledge-injection.service';
import { renderKnowledgeContextPromptBlocks } from './knowledge-context-prompt';

let fixture: WritingFixture;

/** 恒空子图端口（章节生成路径不构建子图） */
const emptySubgraph: KnowledgeSubgraphPort = {
  build: async () => ({ rendered: '', nodes: [] })
};

/** 恒抛错子图端口（验证软失败只进 meta） */
const throwingSubgraph: KnowledgeSubgraphPort = {
  build: async () => {
    throw new Error('subgraph boom');
  }
};

async function seedEntry(entryType: string, title: string, text: string): Promise<string> {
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

/** 与服务一致的请求构造（作者显式点选 + 旧注入预算） */
function generationRequest(
  entryIds: string[],
  workId: string | null = fixture.workId
): KnowledgeContextRequest {
  return {
    ...(workId ? { work_id: workId } : {}),
    task_type: 'scene_write',
    scene_ids: [],
    focus_ids: [],
    extra_focus_ids: [],
    extra_entry_ids: entryIds,
    extra_context_tags: [],
    include_subgraph: false,
    max_entries: 8,
    max_chars: 4000
  };
}

beforeEach(async () => {
  fixture = await createWritingFixture();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await destroyWritingFixture(fixture);
});

describe('KnowledgeContextService 生成路径（章节生成接入）', () => {
  it('同一 fixture 下与旧注入服务逐字等价（顺序 / 标题 / 行格式）', async () => {
    // 用非设定类条目：避免设定卡（新块）干扰逐字比对
    const articleId = await seedEntry('article', '世界观', '灵气复苏三百年后，宗门林立。');
    const referenceId = await seedEntry('reference_work', '税制参考', '架空王朝的税制参考资料。');
    const ids = [articleId, referenceId];

    const legacy = await new KnowledgeInjectionService(fixture.dataSource).resolveForGeneration(
      fixture.authorId,
      fixture.workId,
      ids
    );
    const context = new KnowledgeContextService(fixture.dataSource, emptySubgraph);
    const result = await context.assemble(fixture.authorId, generationRequest(ids));

    expect(result).not.toBeNull();
    expect(renderKnowledgeContextPromptBlocks(result).knowledgePromptBlock).toBe(
      renderKnowledgePromptBlock(legacy)
    );
    expect(result!.meta.entry_ids.sort()).toEqual([...ids].sort());
    expect(result!.setting_cards ?? []).toEqual([]);
    expect(result!.meta.partial_errors).toBeUndefined();
  });

  it('KNOWLEDGE_INJECTION 关闭：resolveForGeneration 直接返回 null 且零查询', async () => {
    const original = env.KNOWLEDGE_INJECTION;
    env.KNOWLEDGE_INJECTION = false;
    try {
      const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph);
      const query = vi.spyOn(fixture.dataSource, 'query');
      expect(await service.resolveForGeneration(fixture.authorId, fixture.workId, generationRequest([]))).toBeNull();
      expect(query).not.toHaveBeenCalled();
    } finally {
      env.KNOWLEDGE_INJECTION = original;
    }
  });

  it('ContextPort 失败 fail-open：不抛错、返回 null（不阻断生成）', async () => {
    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph);
    vi.spyOn(service, 'assemble').mockRejectedValueOnce(new Error('context port down'));
    await expect(
      service.resolveForGeneration(fixture.authorId, fixture.workId, generationRequest([]))
    ).resolves.toBeNull();
  });

  it('子图软失败只进 meta.partial_errors，参考素材照常返回', async () => {
    const entryId = await seedEntry('article', '失败兜底', '子图失败时仍要注入。');
    const service = new KnowledgeContextService(fixture.dataSource, throwingSubgraph);
    const result = await service.assemble(fixture.authorId, {
      ...generationRequest([entryId]),
      include_subgraph: true,
      focus_ids: [randomUUID()]
    });
    expect(result.meta.partial_errors).toContain('subgraph_error');
    expect(result.reference_blocks.map((block) => block.entry_id)).toEqual([entryId]);
    expect(renderKnowledgeContextPromptBlocks(result).knowledgePromptBlock).not.toContain('subgraph_error');
  });
});

describe('KnowledgeContextService 作者级限流（429）', () => {
  /** 最小 Redis 假实现（只覆盖限流命令） */
  function fakeLimiter(): Redis {
    const store = new Map<string, { count: number; expiresAt: number }>();
    const now = () => Date.now();
    return {
      connect: async () => undefined,
      incr: async (key: string) => {
        const entry = store.get(key);
        if (!entry || entry.expiresAt <= now()) {
          store.set(key, { count: 1, expiresAt: Number.POSITIVE_INFINITY });
          return 1;
        }
        entry.count += 1;
        return entry.count;
      },
      expire: async (key: string, seconds: number) => {
        const entry = store.get(key);
        if (!entry) return 0;
        entry.expiresAt = now() + seconds * 1000;
        return 1;
      },
      ttl: async (key: string) => {
        const entry = store.get(key);
        if (!entry) return -2;
        const remaining = Math.ceil((entry.expiresAt - now()) / 1000);
        return remaining > 0 ? remaining : -2;
      }
    } as unknown as Redis;
  }

  it('超过作者配额抛 429（subcode + retry_after_seconds），按作者隔离', async () => {
    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, {
      rateLimitPerMinute: 1,
      rateLimitWindowSeconds: 60
    }, fakeLimiter());

    await expect(service.assemble(fixture.authorId, generationRequest([]))).resolves.toBeTruthy();
    const error = await service.assemble(fixture.authorId, generationRequest([])).catch((err) => err);
    expect(error.getStatus()).toBe(429);
    expect((error.getResponse() as { details: Record<string, unknown> }).details).toMatchObject({
      subcode: 'KNOWLEDGE_CONTEXT_RATE_LIMITED',
      retry_after_seconds: expect.any(Number),
      max: 1
    });

    // 另一作者不受影响（不带 work_id 的 global 组装即可验证隔离）
    await expect(service.assemble(fixture.otherAuthorId, generationRequest([], null))).resolves.toBeTruthy();
  });

  it('配额 0 = 关闭：任意次调用都放行', async () => {
    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, {
      rateLimitPerMinute: 0
    }, fakeLimiter());
    for (let i = 0; i < 5; i += 1) {
      await expect(service.assemble(fixture.authorId, generationRequest([]))).resolves.toBeTruthy();
    }
  });

  it('生成路径遇 429 亦 fail-open（不阻断生成）', async () => {
    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, {
      rateLimitPerMinute: 1
    }, fakeLimiter());
    await service.assemble(fixture.authorId, generationRequest([]));
    await expect(
      service.resolveForGeneration(fixture.authorId, fixture.workId, generationRequest([]))
    ).resolves.toBeNull();
  });
});
