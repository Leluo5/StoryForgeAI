// 接口契约 §5.7.5 库务 Job 消费（apply / dismiss）单测（真实 PostgreSQL）
// 覆盖：apply 写 L0（type / structured / tags / links）、tag_mode、fields 子集、
//      幂等回放、已 dismiss 再 apply 409、已 accept 再 dismiss 409、未成功 422、
//      一致性检查不可应用 422、非本人 404、审计落库。
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { AuditLogEntity } from '../database/audit-log.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryLinkEntity } from '../database/knowledge-entry-link.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeJobEntity } from '../database/knowledge-job.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { AuditService } from '../revision/audit.service';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeJobService } from './jobs.processor';
import { KnowledgeAgentJobConsumeService } from './knowledge-agent-job.consume.service';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';

let fixture: WritingFixture;
let consume: KnowledgeAgentJobConsumeService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  const fakeQueue = { async add(): Promise<void> {}, async close(): Promise<void> {} };
  const jobs = new KnowledgeJobService(fixture.dataSource, fakeQueue);
  consume = new KnowledgeAgentJobConsumeService(
    fixture.dataSource,
    new KnowledgeTagSuggestionService(fixture.dataSource, jobs),
    new KnowledgeEntriesService(fixture.dataSource),
    new AuditService(fixture.dataSource)
  );
});

afterEach(() => destroyWritingFixture(fixture));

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
    entry_type: 'inspiration',
    type_source: 'manual',
    type_confidence: null,
    title,
    title_key: title,
    original_text: `${title} 的正文。`,
    content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
    search_text: `${title} 的正文。`,
    structured: null,
    outline_status: null,
    outline: null,
    ...overrides
  }));
}

async function createSucceededJob(
  kind: string,
  entryId: string,
  result: Record<string, unknown>,
  opts: { ownerId?: string; status?: string } = {}
): Promise<KnowledgeJobEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeJobEntity);
  return repo.save(repo.create({
    id: randomUUID(),
    owner_id: opts.ownerId ?? fixture.authorId,
    library_scope: 'global',
    work_id: null,
    entry_id: entryId,
    agent_id: null,
    kind,
    status: opts.status ?? 'succeeded',
    progress: { stage: kind, processed: 1, total: 1, percent: 100 },
    input: { entry_ids: [entryId] },
    result,
    error: null,
    staging_path: null,
    idempotency_key: null,
    event_seq: 0,
    created_by: opts.ownerId ?? fixture.authorId,
    started_at: new Date(),
    finished_at: new Date(),
    consumed_at: null,
    consume_action: null
  }));
}

describe('KnowledgeAgentJobConsumeService · apply', () => {
  it('写 type/structured 并记消费态与审计；重复 apply 200 回放不改库', async () => {
    const entry = await createEntry({ entry_type: 'inspiration' });
    const job = await createSucceededJob('kb.structure', entry.id, {
      type: 'setting',
      structured: { summary: '结构化摘要' }
    });

    const res = await consume.apply(fixture.authorId, job.id, {});
    expect(res.consume_action).toBe('accept');
    expect(res.applied).toEqual([{ entry_id: entry.id, fields: ['type', 'structured'] }]);

    const saved = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(saved.entry_type).toBe('setting');
    expect(saved.type_source).toBe('auto');
    expect(saved.structured).toEqual({ summary: '结构化摘要' });
    expect(saved.structure_status).toBe('ready');

    const refreshed = await fixture.dataSource.getRepository(KnowledgeJobEntity).findOneByOrFail({ id: job.id });
    expect(refreshed.consume_action).toBe('accept');
    expect(refreshed.consumed_at).not.toBeNull();

    const replay = await consume.apply(fixture.authorId, job.id, {});
    expect(replay.consume_action).toBe('accept');
    expect(replay.consumed_at).toBe(res.consumed_at);

    const audits = await fixture.dataSource.getRepository(AuditLogEntity).find({ where: { action: 'knowledge_job_apply' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.target_id).toBe(job.id);
  });

  it('fields 子集：只应用 structured，不改 entry_type', async () => {
    const entry = await createEntry({ entry_type: 'inspiration' });
    const job = await createSucceededJob('kb.structure', entry.id, {
      type: 'setting',
      structured: { summary: '只落结构化' }
    });

    const res = await consume.apply(fixture.authorId, job.id, { fields: ['structured'] });
    expect(res.applied[0]!.fields).toEqual(['structured']);

    const saved = await fixture.dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: entry.id });
    expect(saved.entry_type).toBe('inspiration');
    expect(saved.structured).toEqual({ summary: '只落结构化' });
  });

  it('tags：merge_empty_only 不覆盖已有标签，merge_add 补缺', async () => {
    const entry = await createEntry();
    // 预置一个作者域标签并关联
    const tagRepo = fixture.dataSource.getRepository(KnowledgeTagEntity);
    const existing = await tagRepo.save(tagRepo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      scope: 'author',
      work_id: null,
      slug: 'existing',
      name: '已有标签',
      category: 'custom',
      description: null,
      is_system: false,
      is_pinned: false,
      status: 'active'
    }));
    const linkRepo = fixture.dataSource.getRepository(KnowledgeEntryTagEntity);
    await linkRepo.insert({ entry_id: entry.id, tag_id: existing.id });

    const job = await createSucceededJob('kb.auto_tag', entry.id, {
      suggestions: [{ name: '世界观', slug: 'worldview', category: 'theme', confidence: 0.9 }],
      new_tag_candidates: [],
      llm_dropped: true
    });

    await consume.apply(fixture.authorId, job.id, { fields: ['tags'] });
    const linksAfterEmptyOnly = await linkRepo.find({ where: { entry_id: entry.id } });
    expect(linksAfterEmptyOnly).toHaveLength(1);

    const second = await createSucceededJob('kb.auto_tag', entry.id, {
      suggestions: [{ name: '世界观', slug: 'worldview', category: 'theme', confidence: 0.9 }],
      new_tag_candidates: [],
      llm_dropped: true
    });
    await consume.apply(fixture.authorId, second.id, { fields: ['tags'], tag_mode: 'merge_add' });
    const linksAfterMergeAdd = await linkRepo.find({ where: { entry_id: entry.id } });
    expect(linksAfterMergeAdd).toHaveLength(2);
    const names = await fixture.dataSource.query<{ name: string }[]>(
      `SELECT t.name FROM knowledge_entry_tags et JOIN knowledge_tags t ON t.id = et.tag_id WHERE et.entry_id = $1 ORDER BY t.name`,
      [entry.id]
    );
    expect(names.map((row) => row.name).sort()).toEqual(['世界观', '已有标签'].sort());
  });

  it('links：apply 才建边（manual），重复 apply 不重复建边', async () => {
    const source = await createEntry({ title: '甲' });
    const target = await createEntry({ title: '乙' });
    const job = await createSucceededJob('kb.link_suggest', source.id, {
      links: [{ target_entry_id: target.id, relation: 'related', score: 0.6, reason: '文本相似度 0.6' }]
    });

    const before = await fixture.dataSource.getRepository(KnowledgeEntryLinkEntity).find();
    expect(before).toHaveLength(0);

    await consume.apply(fixture.authorId, job.id, {});
    const links = await fixture.dataSource.getRepository(KnowledgeEntryLinkEntity).find();
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      source_entry_id: source.id,
      target_entry_id: target.id,
      kind: 'manual',
      owner_id: fixture.authorId
    });

    // 回放不重复写
    await consume.apply(fixture.authorId, job.id, {});
    const after = await fixture.dataSource.getRepository(KnowledgeEntryLinkEntity).find();
    expect(after).toHaveLength(1);
  });

  it('一致性检查不可应用（422），未成功作业不可应用（422），字段非法 400', async () => {
    const entry = await createEntry();
    const consistency = await createSucceededJob('kb.consistency_check', entry.id, { findings: [] });
    await expect(consume.apply(fixture.authorId, consistency.id, {})).rejects.toThrow(UnprocessableEntityException);

    const failed = await createSucceededJob('kb.type_detect', entry.id, {}, { status: 'failed' });
    await expect(consume.apply(fixture.authorId, failed.id, {})).rejects.toThrow(UnprocessableEntityException);

    const detect = await createSucceededJob('kb.type_detect', entry.id, { type: 'setting' });
    await expect(consume.apply(fixture.authorId, detect.id, { fields: ['tags'] })).rejects.toThrow(BadRequestException);
  });

  it('非本人作业 404', async () => {
    const entry = await createEntry();
    const job = await createSucceededJob('kb.type_detect', entry.id, { type: 'setting' });
    await expect(consume.apply(randomUUID(), job.id, {})).rejects.toThrow(NotFoundException);
  });
});

describe('KnowledgeAgentJobConsumeService · dismiss', () => {
  it('dismiss 后 apply → 409，重复 dismiss 200 回放', async () => {
    const entry = await createEntry();
    const job = await createSucceededJob('kb.auto_tag', entry.id, {
      suggestions: [{ name: '世界观' }],
      new_tag_candidates: []
    });

    const first = await consume.dismiss(fixture.authorId, job.id);
    expect(first.consume_action).toBe('dismiss');
    expect(first.applied).toEqual([]);

    await expect(consume.apply(fixture.authorId, job.id, {})).rejects.toThrow(ConflictException);
    const replay = await consume.dismiss(fixture.authorId, job.id);
    expect(replay.consume_action).toBe('dismiss');
    expect(replay.consumed_at).toBe(first.consumed_at);

    const links = await fixture.dataSource.getRepository(KnowledgeEntryTagEntity).find({ where: { entry_id: entry.id } });
    expect(links).toHaveLength(0);
  });

  it('已 accept 再 dismiss → 409', async () => {
    const entry = await createEntry();
    const job = await createSucceededJob('kb.type_detect', entry.id, { type: 'setting' });
    await consume.apply(fixture.authorId, job.id, {});
    await expect(consume.dismiss(fixture.authorId, job.id)).rejects.toThrow(ConflictException);
  });
});
