// M3c-5 T05/T07 标签建议服务单测（真实 PostgreSQL）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2、§3.2、§4、§8.1
// 覆盖：入队参数校验（空 / 超上限 / 越权 404）、作业状态流转、建议表写入与查询、
//       T07 手动建议（不写库 / 预填 / 限流 429）、采纳与忽略（幂等 / 反向 409）。
import { BadRequestException, HttpException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeJobService } from './jobs.processor';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import {
  type KnowledgeTagSuggestionProvider,
  type TagSuggestionRequest
} from './tag-suggestion/tag-suggestion.provider';
import type { MergedTagSuggestion } from './tag-suggestion/tag-suggestion-parse';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';

let fixture: WritingFixture;
let entries: KnowledgeEntriesService;
let jobs: KnowledgeJobService;
let service: KnowledgeTagSuggestionService;
let queueAdds: string[];

// 内存队列：只记录入队，不依赖真实 Redis
const fakeQueue = {
  async add(jobId: string): Promise<void> {
    queueAdds.push(jobId);
  },
  async close(): Promise<void> {}
};

beforeEach(async () => {
  fixture = await createWritingFixture();
  queueAdds = [];
  entries = new KnowledgeEntriesService(fixture.dataSource);
  jobs = new KnowledgeJobService(fixture.dataSource, fakeQueue);
  service = new KnowledgeTagSuggestionService(fixture.dataSource, jobs);
});

afterEach(() => destroyWritingFixture(fixture));

async function createEntry(text: string): Promise<string> {
  const entry = await entries.createEntry(fixture.authorId, {
    scope: 'global',
    text,
    allow_structure: false
  } as Parameters<KnowledgeEntriesService['createEntry']>[1]);
  return entry.id;
}

describe('KnowledgeTagSuggestionService · 入队参数校验', () => {
  it('空列表 → 400', async () => {
    await expect(service.enqueueBatchSuggest(fixture.authorId, [])).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(queueAdds).toEqual([]);
  });

  it('超过 200 条 → 400，且不查库不入队', async () => {
    const ids = Array.from({ length: 201 }, () => randomUUID());
    await expect(service.enqueueBatchSuggest(fixture.authorId, ids)).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(queueAdds).toEqual([]);
  });

  it('条目不存在 / 属于他人 → 404（不泄露存在性）', async () => {
    const entryId = await createEntry('归属校验条目');
    await expect(service.enqueueBatchSuggest(fixture.otherAuthorId, [entryId])).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      service.enqueueBatchSuggest(fixture.authorId, [randomUUID()])
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(queueAdds).toEqual([]);
  });

  it('去重后入队：kind=tag_suggest、queued、只入队一次', async () => {
    const entryId = await createEntry('入队成功条目');
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entryId, entryId]);

    expect(job.kind).toBe('tag_suggest');
    expect(job.status).toBe('queued');
    expect(job.library_scope).toBe('global');
    expect((job.input as { entry_ids: string[] }).entry_ids).toEqual([entryId]);
    expect(queueAdds).toEqual([job.id]);
  });

  it('全部条目同属一个作品时落作品域作业', async () => {
    const entry = await entries.createEntry(fixture.authorId, {
      scope: 'work',
      work_id: fixture.workId,
      text: '作品域建议条目',
      allow_structure: false
    } as Parameters<KnowledgeEntriesService['createEntry']>[1]);
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entry.id]);
    expect(job.library_scope).toBe('work');
    expect(job.work_id).toBe(fixture.workId);
  });
});

describe('KnowledgeTagSuggestionService · 作业状态流转', () => {
  it('queued → running → succeeded，result 记录建议统计', async () => {
    const entryId = await createEntry('状态流转条目');
    const job = await service.enqueueBatchSuggest(fixture.authorId, [entryId]);

    const running = await jobs.startRunning(job.id);
    expect(running.status).toBe('running');

    const done = await jobs.finishSucceeded(job.id, { suggested: 2, written: 0, entry_count: 1 });
    expect(done.status).toBe('succeeded');
    expect(done.result).toEqual({ suggested: 2, written: 0, entry_count: 1 });
    expect(done.finished_at).not.toBeNull();
  });
});

describe('KnowledgeTagSuggestionService · 建议表持久化与查询', () => {
  it('写入待处理建议并按 created_at 倒序查询', async () => {
    const entryId = await createEntry('建议落库条目');
    const written = await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '玄幻', slug: '玄幻', category: 'theme', confidence: 0.9, source: 'rule' },
      {
        name: '伏笔',
        slug: '伏笔',
        category: 'craft',
        confidence: 0.75,
        source: 'llm',
        reason: '开篇埋线'
      }
    ]);
    expect(written).toHaveLength(2);

    const list = await service.listSuggestions(fixture.authorId, entryId);
    expect(list).toHaveLength(2);
    const byName = new Map(list.map((item) => [item.name, item]));
    expect(byName.get('玄幻')).toMatchObject({
      category: 'theme',
      confidence: 0.9,
      source: 'rule',
      status: 'pending',
      reason: null
    });
    expect(byName.get('伏笔')).toMatchObject({
      confidence: 0.75,
      source: 'llm',
      reason: '开篇埋线'
    });
  });

  it('再次写入替换旧 pending 建议，其他状态不受影响', async () => {
    const entryId = await createEntry('建议替换条目');
    await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '旧建议', slug: '旧建议', category: 'custom', confidence: 0.6, source: 'rule' }
    ]);
    const replaced = await service.persistSuggestions(fixture.authorId, entryId, [
      { name: '新建议', slug: '新建议', category: 'custom', confidence: 0.8, source: 'both' }
    ]);
    expect(replaced).toHaveLength(1);

    const pending = await service.listSuggestions(fixture.authorId, entryId, 'pending');
    expect(pending.map((item) => item.name)).toEqual(['新建议']);
    expect(await service.listSuggestions(fixture.authorId, entryId, 'accepted')).toEqual([]);
  });

  it('查询他人条目建议 → 404', async () => {
    const entryId = await createEntry('查询越权条目');
    await expect(
      service.listSuggestions(fixture.otherAuthorId, entryId)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('写入他人条目建议 → 404', async () => {
    const entryId = await createEntry('写入越权条目');
    await expect(
      service.persistSuggestions(fixture.otherAuthorId, entryId, [
        { name: '越权', slug: '越权', category: 'custom', confidence: 0.5, source: 'rule' }
      ])
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// ───────────────────────────── T07：手动建议 / 采纳 / 限流 ─────────────────────────────

/** 用可注入 provider 的建议服务（provider 为受控词表外的假实现） */
function buildServiceWithProvider(
  merged: MergedTagSuggestion,
  entriesService: KnowledgeEntriesService
): KnowledgeTagSuggestionService {
  const provider = {
    suggest: async (_req: TagSuggestionRequest): Promise<MergedTagSuggestion> => merged
  } as unknown as KnowledgeTagSuggestionProvider;
  return new KnowledgeTagSuggestionService(fixture.dataSource, jobs, provider, entriesService);
}

function suggestionFixture(
  name: string,
  category: string,
  confidence: number
): MergedTagSuggestion {
  return {
    suggestions: [
      {
        name,
        slug_hint: name,
        category: category as never,
        confidence,
        reason: '建议',
        source: 'rule' as const
      }
    ],
    new_tag_candidates: [],
    llm_dropped: false
  };
}

describe('KnowledgeTagSuggestionService · T07 手动建议', () => {
  it('默认返回建议但不写条目标签（D6：默认不写库）', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('北境', 'theme', 0.9), entries);
    const entryId = await createEntry('手动建议条目');

    const outcome = await svc.suggestForEntry(fixture.authorId, entryId);

    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]).toMatchObject({
      name: '北境',
      category: 'theme',
      confidence: 0.9,
      status: 'pending'
    });
    expect(outcome.prefilled).toEqual([]);
    expect(outcome.llm_dropped).toBe(false);
    // 未采纳前条目标签保持空
    const detail = await entries.getEntry(fixture.authorId, entryId, { scope: 'global' });
    expect(detail.tags).toEqual([]);
  });

  it('置信度低于 0.6 的建议被剔除', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('弱建议', 'custom', 0.5), entries);
    const entryId = await createEntry('弱建议条目');

    const outcome = await svc.suggestForEntry(fixture.authorId, entryId);
    expect(outcome.items).toEqual([]);
  });

  it('apply_prefill 只写 ≥0.8 的受控词，且只追加不覆盖', async () => {
    const merged: MergedTagSuggestion = {
      suggestions: [
        {
          name: '北境',
          slug_hint: '北境',
          category: 'theme' as never,
          confidence: 0.9,
          reason: '高置信',
          source: 'rule' as const
        },
        {
          name: '伏笔',
          slug_hint: '伏笔',
          category: 'craft' as never,
          confidence: 0.7,
          reason: '低于预填阈值',
          source: 'rule' as const
        }
      ],
      new_tag_candidates: [],
      llm_dropped: false
    };
    const svc = buildServiceWithProvider(merged, entries);
    const entryId = await createEntry('预填建议条目');

    const outcome = await svc.suggestForEntry(fixture.authorId, entryId, {
      applyPrefill: true
    });

    expect(outcome.prefilled.map((item) => item.name)).toEqual(['北境']);
    const detail = await entries.getEntry(fixture.authorId, entryId, { scope: 'global' });
    expect(detail.tags).toEqual(['北境']);
    // 已预填的建议落为 accepted
    expect(outcome.prefilled[0]?.status).toBe('accepted');
  });

  it('同一作者每分钟超 10 次 → 429', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('限流', 'theme', 0.9), entries);
    const entryId = await createEntry('限流条目');

    for (let i = 0; i < 10; i += 1) {
      await expect(
        svc.suggestForEntry(fixture.authorId, entryId)
      ).resolves.toMatchObject({ items: expect.any(Array) });
    }
    let limited: HttpException | undefined;
    await svc.suggestForEntry(fixture.authorId, entryId).catch(
      (err: HttpException) => (limited = err)
    );
    expect(limited).toBeDefined();
    expect(limited?.getStatus()).toBe(429);
    expect(limited?.getResponse()).toMatchObject({
      code: 'KNOWLEDGE_TAG_SUGGEST_RATE_LIMITED'
    });
  });

  it('provider 抛错 → fail-open 空建议（llm_dropped=true）', async () => {
    const svc = new KnowledgeTagSuggestionService(fixture.dataSource, jobs, {
      suggest: async (): Promise<never> => {
        throw new Error('boom');
      }
    } as unknown as KnowledgeTagSuggestionProvider);
    const entryId = await createEntry('provider 失败条目');

    const outcome = await svc.suggestForEntry(fixture.authorId, entryId);
    expect(outcome).toEqual({ items: [], candidates: [], llm_dropped: true, prefilled: [] });
  });
});

describe('KnowledgeTagSuggestionService · T07 采纳与忽略', () => {
  it('采纳：建标签写关联、刷 search_text；重复采纳幂等；反向操作 409', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('北境', 'theme', 0.9), entries);
    const entryId = await createEntry('采纳条目');
    const { items } = await svc.suggestForEntry(fixture.authorId, entryId);
    expect(items).toHaveLength(1);
    const suggestion = items[0] as { id: string };

    const first = await svc.decideSuggestions(fixture.authorId, entryId, {
      ids: [suggestion.id],
      action: 'accept'
    });
    expect(first).toEqual({ accepted: 1, ignored: 0, already_decided: [] });

    const detail = await entries.getEntry(fixture.authorId, entryId, { scope: 'global' });
    expect(detail.tags).toEqual(['北境']);
    // 采纳后 search_text 聚合刷新：标签名进入可检索字段
    const row = await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneBy({ id: entryId });
    expect(row?.search_text).toContain('北境');

    const again = await svc.decideSuggestions(fixture.authorId, entryId, {
      ids: [suggestion.id],
      action: 'accept'
    });
    expect(again).toEqual({
      accepted: 0,
      ignored: 0,
      already_decided: [suggestion.id]
    });

    await expect(
      svc.decideSuggestions(fixture.authorId, entryId, {
        ids: [suggestion.id],
        action: 'ignore'
      })
    ).rejects.toBeInstanceOf(ConflictException);

    // 重复采纳不重复建关联
    const pending = await svc.listSuggestions(fixture.authorId, entryId, 'pending');
    expect(pending).toEqual([]);
    const accepted = await svc.listSuggestions(fixture.authorId, entryId, 'accepted');
    expect(accepted).toHaveLength(1);
  });

  it('忽略：只改状态，不写标签；忽略后反向采纳 409', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('北境', 'theme', 0.9), entries);
    const entryId = await createEntry('忽略条目');
    const { items } = await svc.suggestForEntry(fixture.authorId, entryId);
    const suggestion = items[0] as { id: string };

    const res = await svc.decideSuggestions(fixture.authorId, entryId, {
      ids: [suggestion.id],
      action: 'ignore'
    });
    expect(res).toEqual({ accepted: 0, ignored: 1, already_decided: [] });

    const detail = await entries.getEntry(fixture.authorId, entryId, { scope: 'global' });
    expect(detail.tags).toEqual([]);
    expect(await svc.listSuggestions(fixture.authorId, entryId, 'pending')).toEqual([]);

    await expect(
      svc.decideSuggestions(fixture.authorId, entryId, {
        ids: [suggestion.id],
        action: 'accept'
      })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('他人条目 / 不存在 id → 404', async () => {
    const svc = buildServiceWithProvider(suggestionFixture('北境', 'theme', 0.9), entries);
    const entryId = await createEntry('越权采纳条目');
    await expect(
      svc.suggestForEntry(fixture.otherAuthorId, entryId)
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      svc.decideSuggestions(fixture.otherAuthorId, entryId, {
        ids: [randomUUID()],
        action: 'accept'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
