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

describe('KnowledgeContextService 分层软召回 A–E 映射（KNOWLEDGE_RECALL_LAYERED）', () => {
  async function seedWorkEntry(title: string, text: string, options: { tags?: string[]; ageDays?: number; pinned?: boolean } = {}): Promise<string> {
    const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
    const entry = await repo.save(repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'work',
      work_id: fixture.workId,
      visibility: 'work',
      entry_type: 'setting',
      title,
      title_key: title,
      original_text: text,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      search_text: `${title} ${text}`,
      pinned: options.pinned ?? false
    }));
    if (options.ageDays !== undefined) {
      await fixture.dataSource.query(
        `UPDATE knowledge_entries SET updated_at = now() - ($2 || ' days')::interval WHERE id = $1`,
        [entry.id, String(options.ageDays)]
      );
    }
    for (const name of options.tags ?? []) {
      const tagId = randomUUID();
      await fixture.dataSource.query(
        `INSERT INTO knowledge_tags (id, owner_id, scope, slug, name, category)
         VALUES ($1, $2, 'author', $3, $3, 'theme')
         ON CONFLICT DO NOTHING`,
        [tagId, fixture.authorId, name]
      );
      const rows = (await fixture.dataSource.query(
        `SELECT id FROM knowledge_tags WHERE owner_id = $1 AND scope = 'author' AND slug = $2`,
        [fixture.authorId, name]
      )) as { id: string }[];
      await fixture.dataSource.query(
        `INSERT INTO knowledge_entry_tags (entry_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [entry.id, rows[0]!.id]
      );
    }
    return entry.id;
  }

  function taggedRequest(tags: string[]): KnowledgeContextRequest {
    return {
      ...generationRequest([], fixture.workId),
      tag_filter: { tags, protect_hard_neighbors: true }
    };
  }

  it('开启后按层命中：A 层（work 标签交）排在 B 层（work 近更）之前，source=retrieve', async () => {
    const tagHit = await seedWorkEntry('标签命中', '玄幻世界观的宗门设定。', { tags: ['玄幻'], ageDays: 20 });
    const recent = await seedWorkEntry('近期更新', '最近更新的设定。', { ageDays: 2 });

    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, { layeredRecall: true });
    const result = await service.assemble(fixture.authorId, taggedRequest(['玄幻']));

    expect(result.reference_blocks.map((block) => block.entry_id)).toEqual([tagHit, recent]);
    expect(result.reference_blocks.every((block) => block.source === 'retrieve')).toBe(true);
  });

  it('关闭（默认）时仍走单档召回：近更条目在无 query/标签时不进上下文', async () => {
    const recent = await seedWorkEntry('近期更新', '最近更新的设定。', { ageDays: 2 });
    const legacy = new KnowledgeContextService(fixture.dataSource, emptySubgraph);
    const result = await legacy.assemble(fixture.authorId, generationRequest([]));
    expect(result.reference_blocks.map((block) => block.entry_id)).not.toContain(recent);
  });

  it('开启但无标签/无 query：只取置顶，不制造「近期更新」噪声', async () => {
    const pinned = await seedWorkEntry('置顶条目', '作者置顶的核心设定。', { pinned: true, ageDays: 40 });
    await seedWorkEntry('普通近期条目', '没有被点选也没有标签。', { ageDays: 1 });

    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, { layeredRecall: true });
    const result = await service.assemble(fixture.authorId, generationRequest([]));
    expect(result.reference_blocks.map((block) => block.entry_id)).toEqual([pinned]);
    expect(result.reference_blocks[0]!.source).toBe('pin');
  });

  it('显式带入（extra）优先于分层召回；置顶不进 A–E 去重池', async () => {
    const extra = await seedWorkEntry('显式带入', '作者手动带入的条目。');
    const pinned = await seedWorkEntry('置顶且命中标签', '置顶条目。', { tags: ['玄幻'], pinned: true, ageDays: 40 });
    const tagHit = await seedWorkEntry('标签命中', '标签命中的条目。', { tags: ['玄幻'], ageDays: 40 });

    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, { layeredRecall: true });
    const result = await service.assemble(fixture.authorId, {
      ...taggedRequest(['玄幻']),
      extra_entry_ids: [extra]
    });

    expect(result.reference_blocks.map((block) => block.entry_id)).toEqual([extra, pinned, tagHit]);
    expect(result.reference_blocks.map((block) => block.source)).toEqual(['extra', 'pin', 'retrieve']);
  });

  it('分层召回超时 → partial_errors=retrieve_timeout，其余块照常返回', async () => {
    await seedWorkEntry('标签命中', '标签命中的条目。', { tags: ['玄幻'], ageDays: 40 });
    const service = new KnowledgeContextService(fixture.dataSource, emptySubgraph, {
      layeredRecall: true,
      timeoutMs: 0
    });
    const result = await service.assemble(fixture.authorId, taggedRequest(['玄幻']));
    expect(result.meta.partial_errors).toContain('retrieve_timeout');
    expect(result.reference_blocks).toEqual([]);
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
