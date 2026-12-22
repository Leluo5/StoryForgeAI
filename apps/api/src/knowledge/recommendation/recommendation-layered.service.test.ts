// 推荐候选池切换分层软召回 A–E 的集成测试（KNOWLEDGE_RECALL_LAYERED）。
// 覆盖：五档候选全部进入推荐池、80 池 work/global 56:24 配额、无标签回落 updated_at、
// 开关关闭走原路径、跨作者/跨作品隔离、空结果、单条 SQL（无 N+1）、召回异常 fail-open。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { RecommendContext } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../../database/knowledge-entry.entity';
import { WorkService } from '../../writing/work.service';
import { KnowledgeRecallService } from '../knowledge-recall.service';
import { RecommendationService } from './recommendation.service';
import { ScoringService, clearCache } from './scoring.service';
import type { OneHopRecallService } from './one-hop-recall.service';
import type { RecommendationEventsService } from './recommendation-events.service';
import type { RecommendationFeedbackService } from './recommendation-feedback.service';
import type { RuntimeFlagsService } from '../../runtime-flags/runtime-flags.service';

let fixture: WritingFixture;
let recall: KnowledgeRecallService;

const CTX: RecommendContext = {
  chapter_id: undefined,
  text_window: '',
  scene_character_ids: [],
  scene_character_names: [],
  work_tags: ['玄幻'],
  chapter_tags: [],
  recent_ref_ids: [],
  exclude_ids: [],
  surface: 'editor',
  limit: 8,
  req_id: 'req-layered'
};

function mockOneHop(): OneHopRecallService {
  return {
    recallOneHop: vi.fn().mockResolvedValue({ candidates: [], degraded: false, reasons: [] })
  } as unknown as OneHopRecallService;
}

function mockEvents(): RecommendationEventsService {
  return {
    loadSignals: vi.fn().mockResolvedValue({ recent_positive_ids: [], blocked_ids: [], degraded: false })
  } as unknown as RecommendationEventsService;
}

function mockFeedback(): RecommendationFeedbackService {
  return {
    loadAdjustments: vi.fn().mockResolvedValue({
      weights: new Map<string, number>(),
      cooldownTypes: new Set<string>(),
      cooldownUntil: new Map<string, Date>()
    })
  } as unknown as RecommendationFeedbackService;
}

function mockFlags(enabled: boolean): RuntimeFlagsService {
  return { isEnabled: vi.fn().mockResolvedValue(enabled) } as unknown as RuntimeFlagsService;
}

function buildService(enabled: boolean): RecommendationService {
  return new RecommendationService(
    fixture.dataSource,
    mockOneHop(),
    new ScoringService(),
    mockEvents(),
    mockFeedback(),
    recall,
    mockFlags(enabled)
  );
}

async function seedEntry(options: {
  title: string;
  scope?: 'work' | 'global';
  workId?: string;
  authorId?: string;
  entryType?: string;
  tags?: string[];
  ageDays?: number;
}): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const title = options.title;
  const entry = await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: options.authorId ?? fixture.authorId,
      library_scope: options.scope ?? 'work',
      work_id: options.scope === 'global' ? null : (options.workId ?? fixture.workId),
      visibility: (options.scope ?? 'work') === 'global' ? 'global' : 'work',
      entry_type: options.entryType ?? 'setting',
      title,
      title_key: title,
      original_text: `${title} 正文`,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      search_text: `${title} 摘要`
    })
  );
  if (options.ageDays !== undefined) {
    await fixture.dataSource.query(
      `UPDATE knowledge_entries SET updated_at = now() - ($2 || ' days')::interval WHERE id = $1`,
      [entry.id, String(options.ageDays)]
    );
  }
  for (const name of options.tags ?? []) {
    await fixture.dataSource.query(
      `INSERT INTO knowledge_tags (id, owner_id, scope, slug, name, category)
       VALUES ($1, $2, 'author', $3, $3, 'theme') ON CONFLICT DO NOTHING`,
      [randomUUID(), options.authorId ?? fixture.authorId, name]
    );
    const rows = (await fixture.dataSource.query(
      `SELECT id FROM knowledge_tags WHERE owner_id = $1 AND scope = 'author' AND slug = $2`,
      [options.authorId ?? fixture.authorId, name]
    )) as { id: string }[];
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entry_tags (entry_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [entry.id, rows[0]!.id]
    );
  }
  return entry.id;
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  recall = new KnowledgeRecallService(fixture.dataSource);
  clearCache();
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearCache();
  await destroyWritingFixture(fixture);
});

describe('RecommendationService 候选池 A–E（开关开）', () => {
  it('A–E 五档候选全部进入推荐池', async () => {
    const a = await seedEntry({ title: 'A 标签命中', entryType: 'setting', tags: ['玄幻'], ageDays: 40 });
    const b = await seedEntry({ title: 'B 近更', entryType: 'article', ageDays: 2 });
    const c = await seedEntry({ title: 'C 可引用', entryType: 'paper', tags: ['可引用'], ageDays: 40 });
    const d = await seedEntry({ title: 'D 全局标签', scope: 'global', entryType: 'novel', tags: ['玄幻'], ageDays: 40 });
    const e = await seedEntry({ title: 'E 全局近更', scope: 'global', entryType: 'inspiration', ageDays: 3 });

    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);

    expect(result.pool_size).toBe(5);
    expect(result.items.map((item) => item.id).sort()).toEqual([a, b, c, d, e].sort());
  });

  it('候选池 80 条按 work 保底 56 / global 24 分配', async () => {
    // A 层上限 40 + B 层 20 → work 60；D 层 20 + E 层 10 → global 30；总 90 候选按 80 池裁剪
    for (let index = 0; index < 40; index += 1) {
      await seedEntry({ title: `work-a-${index}`, tags: ['玄幻'], ageDays: 40 });
    }
    for (let index = 0; index < 20; index += 1) {
      await seedEntry({ title: `work-b-${index}`, ageDays: 2 });
    }
    for (let index = 0; index < 20; index += 1) {
      await seedEntry({ title: `global-d-${index}`, scope: 'global', tags: ['玄幻'], ageDays: 40 });
    }
    for (let index = 0; index < 10; index += 1) {
      await seedEntry({ title: `global-e-${index}`, scope: 'global', ageDays: 3 });
    }

    const spy = vi.spyOn(recall, 'recall');
    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);

    expect(spy).toHaveBeenCalledTimes(1);
    const recallResult = (await spy.mock.results[0]!.value) as Awaited<
      ReturnType<KnowledgeRecallService['recall']>
    >;
    expect(recallResult.hits).toHaveLength(80);
    expect(recallResult.hits.filter((hit) => hit.pool === 'work')).toHaveLength(56);
    expect(recallResult.hits.filter((hit) => hit.pool === 'global')).toHaveLength(24);
    expect(result.pool_size).toBe(80);
  });

  it('复用召回参数：include_meta / 角色入口 / 80 池 / 0.7 比例', async () => {
    await seedEntry({ title: 'A', tags: ['玄幻'], ageDays: 40 });
    const spy = vi.spyOn(recall, 'recall');
    await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);

    expect(spy.mock.calls[0]![0]).toMatchObject({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻'],
      include_meta: true,
      include_character_entries: true,
      options: { maxCandidates: 80, workTagLimit: 40, preferWorkRatio: 0.7, includeGlobal: true }
    });
  });

  it('单次推荐只发一条候选池 SQL（无 N+1）', async () => {
    for (let index = 0; index < 5; index += 1) {
      await seedEntry({ title: `批量-${index}`, tags: ['玄幻'], ageDays: 1 });
    }
    const spy = vi.spyOn(fixture.dataSource, 'query');
    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.pool_size).toBe(5);
  });

  it('角色条目仍参与推荐池（沿用改造前口径）', async () => {
    const character = await seedEntry({ title: '角色档案', entryType: 'character', tags: ['玄幻'], ageDays: 1 });
    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(result.items.map((item) => item.id)).toContain(character);
  });

  it('跨作者 / 同作者其他作品条目不进池', async () => {
    const mine = await seedEntry({ title: '本作品', tags: ['玄幻'], ageDays: 1 });
    const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他人作品',
      description: ''
    });
    await seedEntry({
      authorId: fixture.otherAuthorId,
      workId: otherWork.work.id,
      title: '他人作品条目',
      tags: ['玄幻'],
      ageDays: 1
    });
    const mySecondWork = await new WorkService(fixture.dataSource).create(fixture.authorId, {
      title: '同作者另一作品',
      description: ''
    });
    await seedEntry({
      workId: mySecondWork.work.id,
      title: '另一作品私有',
      tags: ['玄幻'],
      ageDays: 1
    });

    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(result.pool_size).toBe(1);
    expect(result.items.map((item) => item.id)).toEqual([mine]);
  });

  it('软删条目不进池', async () => {
    const deleted = await seedEntry({ title: '软删', tags: ['玄幻'], ageDays: 1 });
    await fixture.dataSource.query(`UPDATE knowledge_entries SET deleted_at = now() WHERE id = $1`, [deleted]);
    const kept = await seedEntry({ title: '保留', tags: ['玄幻'], ageDays: 1 });

    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(result.items.map((item) => item.id)).toEqual([kept]);
  });

  it('空库 → 空列表与冷启动原因', async () => {
    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(result.items).toEqual([]);
    expect(result.pool_size).toBe(0);
    expect(result.empty_reason).toBe('cold_start');
  });

  it('召回异常 fail-open：回落 updated_at 取满，推荐仍返回', async () => {
    const id = await seedEntry({ title: '兜底条目', tags: ['玄幻'], ageDays: 1 });
    vi.spyOn(recall, 'recall').mockRejectedValueOnce(new Error('boom'));

    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, CTX);
    expect(result.items.map((item) => item.id)).toEqual([id]);
    expect(result.pool_size).toBe(1);
  });
});

describe('RecommendationService 候选池（开关关 / 无标签）', () => {
  it('开关关：即使有标签也走原路径（召回不被调用）', async () => {
    for (let index = 0; index < 3; index += 1) {
      await seedEntry({ title: `原路径-${index}`, tags: ['玄幻'], ageDays: 1 });
    }
    const recallSpy = vi.spyOn(recall, 'recall');
    const querySpy = vi.spyOn(fixture.dataSource, 'query');

    const result = await buildService(false).recommend(fixture.authorId, fixture.workId, CTX);
    expect(recallSpy).not.toHaveBeenCalled();
    expect(querySpy).toHaveBeenCalledTimes(2);
    expect(result.pool_size).toBe(3);
  });

  it('开关开但无标签：回落 updated_at 兜底，不把近更全库带进推荐', async () => {
    const workEntry = await seedEntry({ title: '无标签条目', ageDays: 1 });
    const globalEntry = await seedEntry({ title: '无标签全局', scope: 'global', ageDays: 1 });
    const recallSpy = vi.spyOn(recall, 'recall');

    const result = await buildService(true).recommend(fixture.authorId, fixture.workId, {
      ...CTX,
      work_tags: [],
      chapter_tags: []
    });
    expect(recallSpy).not.toHaveBeenCalled();
    expect(result.items.map((item) => item.id).sort()).toEqual([workEntry, globalEntry].sort());
  });
});
