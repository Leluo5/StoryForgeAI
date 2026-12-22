// 分层软召回 A–E 服务单测（卷 F §3.2）：真实 PostgreSQL 夹具。
// 覆盖：五档命中与原因/分数、阈值边界（30/14 天）、空结果、作者隔离与作品边界、
// 置顶/带入排除、workTagLimit 与 maxCandidates 裁剪、单条 SQL（避免 N+1）、并发一致性。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { In } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkService } from '../writing/work.service';
import { KnowledgeRecallService } from './knowledge-recall.service';

let fixture: WritingFixture;
let service: KnowledgeRecallService;

const DAY = 86_400_000;

interface SeedOptions {
  authorId?: string;
  scope: 'work' | 'global';
  workId?: string | null;
  entryType?: string;
  title: string;
  text?: string;
  tags?: string[];
  ageDays?: number;
  visibility?: string;
}

async function seedEntry(options: SeedOptions): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const title = options.title;
  const entry = await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: options.authorId ?? fixture.authorId,
      library_scope: options.scope,
      work_id: options.scope === 'work' ? (options.workId ?? fixture.workId) : null,
      visibility: options.visibility ?? (options.scope === 'work' ? 'work' : 'global'),
      entry_type: options.entryType ?? 'setting',
      title,
      title_key: title,
      original_text: options.text ?? `${title} 正文`,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      search_text: title
    })
  );
  if (options.ageDays !== undefined) {
    await fixture.dataSource.query(
      `UPDATE knowledge_entries SET updated_at = now() - ($2 || ' days')::interval WHERE id = $1`,
      [entry.id, String(options.ageDays)]
    );
  }
  for (const tag of options.tags ?? []) {
    await attachTag(entry.id, tag, options.authorId ?? fixture.authorId);
  }
  return entry.id;
}

async function attachTag(entryId: string, name: string, authorId: string): Promise<void> {
  const tagRepo = fixture.dataSource.getRepository(KnowledgeTagEntity);
  const existing = await tagRepo.findOneBy({ owner_id: authorId, slug: name, scope: 'author' });
  const tag = existing ?? (await tagRepo.save(tagRepo.create({
    id: randomUUID(),
    owner_id: authorId,
    scope: 'author',
    work_id: null,
    slug: name,
    name,
    category: name === '可引用' || name === '核心设定' ? 'usage' : 'theme',
    status: 'active'
  })));
  const linkRepo = fixture.dataSource.getRepository(KnowledgeEntryTagEntity);
  await linkRepo.save(linkRepo.create({ entry_id: entryId, tag_id: tag.id }));
}

async function addWorkRef(entryId: string, workId = fixture.workId): Promise<void> {
  const repo = fixture.dataSource.getRepository(KnowledgeWorkRefEntity);
  await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      work_id: workId,
      entry_id: entryId,
      snapshot_title: '引用快照',
      snapshot_type: 'setting',
      snapshot_tags: [],
      snapshot_excerpt: '',
      added_by: fixture.authorId
    })
  );
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new KnowledgeRecallService(fixture.dataSource);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await destroyWritingFixture(fixture);
});

describe('KnowledgeRecallService 五档命中（A–E）', () => {
  it('A：work 条目标签与上下文标签有交 → tier A，带原因与分数', async () => {
    const id = await seedEntry({ scope: 'work', title: 'A 层条目', tags: ['玄幻'], ageDays: 20 });
    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });

    const hit = hits.find((item) => item.id === id);
    expect(hit).toMatchObject({
      tier: 'A',
      reason: 'work_tag_overlap',
      reason_label: '作品库标签命中',
      pool: 'work',
      tag_hits: 1
    });
    // 0.80 基础 + 0.05×1 标签（20 天前无新鲜度加分）
    expect(hit!.score).toBeCloseTo(0.85, 4);
    expect(meta.tiers.A).toBe(1);
    expect(meta.pool_sizes).toEqual({ work: 1, global: 0 });
  });

  it('B：work 条目 29 天前更新命中，31 天前不命中（30 天边界）', async () => {
    const inside = await seedEntry({ scope: 'work', title: '29 天前', ageDays: 29 });
    const outside = await seedEntry({ scope: 'work', title: '31 天前', ageDays: 31 });

    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: []
    });
    const ids = hits.map((hit) => hit.id);
    expect(ids).toContain(inside);
    expect(ids).not.toContain(outside);
    expect(hits.find((hit) => hit.id === inside)).toMatchObject({ tier: 'B', reason: 'work_recent_update' });
  });

  it('C：work 条目带「可引用」/「核心设定」→ tier C', async () => {
    const citable = await seedEntry({ scope: 'work', title: '可引用设定', tags: ['可引用'], ageDays: 60 });
    const core = await seedEntry({ scope: 'work', title: '核心设定', tags: ['核心设定'], ageDays: 60 });

    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: []
    });
    expect(meta.tiers.C).toBe(2);
    expect(hits.map((hit) => hit.id).sort()).toEqual([citable, core].sort());
    expect(hits.every((hit) => hit.tier === 'C' && hit.reason === 'work_citable')).toBe(true);
  });

  it('D：global 条目标签有交 → tier D；E：global 近 14 天 → tier E，15 天不命中', async () => {
    const tagged = await seedEntry({ scope: 'global', title: '全局标签', tags: ['玄幻'], ageDays: 40 });
    const recent = await seedEntry({ scope: 'global', title: '全局近更', ageDays: 5 });
    const stale = await seedEntry({ scope: 'global', title: '全局旧更', ageDays: 15 });

    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });
    expect(hits.find((hit) => hit.id === tagged)).toMatchObject({ tier: 'D', pool: 'global' });
    expect(hits.find((hit) => hit.id === recent)).toMatchObject({ tier: 'E', pool: 'global' });
    expect(hits.map((hit) => hit.id)).not.toContain(stale);
    expect(meta.tiers).toMatchObject({ D: 1, E: 1 });
  });

  it('同一 id 多层命中只保留一次，主档位取最小字母（A 胜 B/C）', async () => {
    const id = await seedEntry({ scope: 'work', title: '多层命中', tags: ['玄幻', '可引用'], ageDays: 2 });
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(hits.filter((hit) => hit.id === id)).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id, tier: 'A', tiers: ['A', 'B', 'C'] });
  });

  it('空库 → 空结果且五档全 0', async () => {
    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });
    expect(hits).toEqual([]);
    expect(meta).toMatchObject({
      tiers: { A: 0, B: 0, C: 0, D: 0, E: 0 },
      pool_sizes: { work: 0, global: 0 },
      truncated: false
    });
  });
});

describe('KnowledgeRecallService 边界：作者隔离 / 作品边界 / scope / 排除', () => {
  it('其他作者的 work、global 条目都不进池', async () => {
    const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他人作品',
      description: ''
    });
    await seedEntry({ authorId: fixture.otherAuthorId, scope: 'work', workId: otherWork.work.id, title: '他人作品域', tags: ['玄幻'], ageDays: 1 });
    await seedEntry({ authorId: fixture.otherAuthorId, scope: 'global', title: '他人全局', tags: ['玄幻'], ageDays: 1 });

    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });
    expect(hits).toEqual([]);
  });

  it('同作者其他作品的私有条目不串到本作品（作品边界）', async () => {
    const another = await new WorkService(fixture.dataSource).create(fixture.authorId, {
      title: '同作者另一作品',
      description: ''
    });
    const otherWorkEntry = await seedEntry({
      scope: 'work',
      workId: another.work.id,
      title: '另一作品私有',
      tags: ['玄幻'],
      ageDays: 1
    });

    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });
    expect(hits.map((hit) => hit.id)).not.toContain(otherWorkEntry);
  });

  it('本作品已引用的全局条目计入 work pool（refs 并集）', async () => {
    const refEntry = await seedEntry({ scope: 'global', title: '被本作品引用', tags: ['玄幻'], ageDays: 40 });
    await addWorkRef(refEntry);

    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(hits.find((hit) => hit.id === refEntry)).toMatchObject({ tier: 'A', pool: 'work' });
  });

  it('scope=global 不取 work 层；scope=work 不取 global 层', async () => {
    const workEntry = await seedEntry({ scope: 'work', title: '作品域', tags: ['玄幻'], ageDays: 1 });
    const globalEntry = await seedEntry({ scope: 'global', title: '全局域', tags: ['玄幻'], ageDays: 1 });

    const globalOnly = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'global',
      tags: ['玄幻']
    });
    expect(globalOnly.hits.map((hit) => hit.id)).toEqual([globalEntry]);

    const workOnly = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(workOnly.hits.map((hit) => hit.id)).toEqual([workEntry]);
  });

  it('excluded 中的条目（已带入 / 已置顶）不再召回', async () => {
    const id = await seedEntry({ scope: 'work', title: '已带入', tags: ['玄幻'], ageDays: 1 });
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻'],
      excluded: [id]
    });
    expect(hits).toEqual([]);
  });

  it('角色类条目不进参考素材（与 subgraph_block 去重）', async () => {
    const id = await seedEntry({ scope: 'work', entryType: 'character', title: '角色条目', tags: ['玄幻'], ageDays: 1 });
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(hits.map((hit) => hit.id)).not.toContain(id);
  });
});

describe('KnowledgeRecallService 配额与性能', () => {
  it('workTagLimit 限制 A 层取数（只回 limit 条；超 30 天的条目不会从 B 层补回）', async () => {
    for (let index = 0; index < 3; index += 1) {
      await seedEntry({ scope: 'work', title: `A-${index}`, tags: ['玄幻'], ageDays: 40 });
    }
    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻'],
      options: { workTagLimit: 2 }
    });
    expect(hits).toHaveLength(2);
    expect(meta.options.workTagLimit).toBe(2);
  });

  it('maxCandidates 裁剪 + truncated 标记', async () => {
    for (let index = 0; index < 6; index += 1) {
      await seedEntry({ scope: 'work', title: `批量-${index}`, tags: ['玄幻'], ageDays: 1 });
    }
    const { hits, meta } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻'],
      options: { maxCandidates: 3 }
    });
    expect(hits).toHaveLength(3);
    expect(meta.truncated).toBe(true);
  });

  it('单次调用只发一条 SQL（不按行回查，避免 N+1）', async () => {
    for (let index = 0; index < 5; index += 1) {
      await seedEntry({ scope: 'work', title: `N+1-${index}`, tags: ['玄幻'], ageDays: 1 });
    }
    const spy = vi.spyOn(fixture.dataSource, 'query');
    await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work_then_global',
      tags: ['玄幻']
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('并发 5 次调用结果一致（无共享可变状态 / 无串号）', async () => {
    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push(await seedEntry({ scope: 'work', title: `并发-${index}`, tags: ['玄幻'], ageDays: 1 }));
    }
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.recall({
          authorId: fixture.authorId,
          workId: fixture.workId,
          scope: 'work_then_global',
          tags: ['玄幻']
        })
      )
    );
    const expected = [...ids].sort();
    for (const result of results) {
      expect(result.hits.map((hit) => hit.id).sort()).toEqual(expected);
    }
  });

  it('无 workId 且 scope=global：只走 global 层，不报错', async () => {
    const id = await seedEntry({ scope: 'global', title: '无作品全局', tags: ['玄幻'], ageDays: 0 });
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: null,
      scope: 'global',
      tags: ['玄幻']
    });
    expect(hits.map((hit) => hit.id)).toEqual([id]);
  });

  it('条目被软删后不再召回', async () => {
    const id = await seedEntry({ scope: 'work', title: '软删', tags: ['玄幻'], ageDays: 1 });
    await fixture.dataSource.query(`UPDATE knowledge_entries SET deleted_at = now() WHERE id = $1`, [id]);
    const rows = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findBy({ id: In([id]) });
    expect(rows[0]!.deleted_at).toBeTruthy();

    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(hits).toEqual([]);
  });

  it('include_meta=true：同一条 SQL 返回 tags 与 search_text（供推荐候选池复用）', async () => {
    const id = await seedEntry({ scope: 'work', title: '元信息', tags: ['玄幻', '修真'], ageDays: 1 });
    const spy = vi.spyOn(fixture.dataSource, 'query');
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻'],
      include_meta: true
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const hit = hits.find((item) => item.id === id)!;
    expect([...(hit.tags ?? [])].sort()).toEqual(['修真', '玄幻']);
    expect(hit.search_text).toContain('元信息');
  });

  it('默认不带元信息（ContextPort 路径不多查 tags / search_text）', async () => {
    const id = await seedEntry({ scope: 'work', title: '无元信息', tags: ['玄幻'], ageDays: 1 });
    const { hits } = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    const hit = hits.find((item) => item.id === id)!;
    expect(hit.tags).toBeUndefined();
    expect(hit.search_text).toBeUndefined();
  });

  it('include_character_entries=true：角色条目进池；默认排除', async () => {
    const characterId = await seedEntry({
      scope: 'work',
      entryType: 'character',
      title: '角色候选',
      tags: ['玄幻'],
      ageDays: 1
    });

    const excluded = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻']
    });
    expect(excluded.hits.map((hit) => hit.id)).not.toContain(characterId);

    const included = await service.recall({
      authorId: fixture.authorId,
      workId: fixture.workId,
      scope: 'work',
      tags: ['玄幻'],
      include_character_entries: true
    });
    expect(included.hits.map((hit) => hit.id)).toContain(characterId);
  });
});
