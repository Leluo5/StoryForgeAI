import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { WorkImportService } from './work-import.service';
import { KnowledgeRefsService } from '../knowledge/refs.service';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { listParagraphs } from './chapter-text';

let fixture: WritingFixture;
let importer: WorkImportService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  importer = new WorkImportService(fixture.dataSource, new KnowledgeRefsService(fixture.dataSource));
});
afterEach(() => destroyWritingFixture(fixture));

const request = {
  dry_run: false,
  volumes: [
    {
      title: '导入卷',
      chapters: [
        { title: '导入第一章', markdown: '# 开场\n\n雨夜，主角遇见线人。' },
        { title: '导入第二章', markdown: '## 转折\n\n线人离开。' }
      ]
    }
  ]
};

describe('WorkImportService (W19 T08, real PostgreSQL)', () => {
  it('computes the preview on dry_run without writing anything', async () => {
    const before = await fixture.dataSource.getRepository(ChapterEntity).count({ where: { work_id: fixture.workId } });
    const result = await importer.import(fixture.authorId, fixture.workId, { ...request, dry_run: true });
    expect(result.dry_run).toBe(true);
    expect(result.preview.volume_count).toBe(1);
    expect(result.preview.chapter_count).toBe(2);
    expect(result.preview.characters).toBeGreaterThan(0);
    expect(result.preview.volumes[0]?.chapters.map((chapter) => chapter.title))
      .toEqual(['导入第一章', '导入第二章']);
    expect(result.created_chapter_ids).toEqual([]);
    const after = await fixture.dataSource.getRepository(ChapterEntity).count({ where: { work_id: fixture.workId } });
    expect(after).toBe(before);
  });

  it('creates volumes after existing ones and chapters in order, with search text and stage defaults', async () => {
    const existingVolumes = await fixture.dataSource.getRepository(VolumeEntity)
      .find({ where: { work_id: fixture.workId }, order: { position: 'ASC' } });
    const result = await importer.import(fixture.authorId, fixture.workId, request);
    expect(result.dry_run).toBe(false);
    expect(result.created_volume_ids).toHaveLength(1);
    expect(result.created_chapter_ids).toHaveLength(2);
    expect(result.created_chapters.map((chapter) => chapter.title)).toEqual(['导入第一章', '导入第二章']);

    const createdVolume = await fixture.dataSource.getRepository(VolumeEntity)
      .findOneByOrFail({ id: result.created_volume_ids[0]! });
    expect(createdVolume.position).toBe(existingVolumes[0]!.position + 1);

    const chapters = await fixture.dataSource.getRepository(ChapterEntity)
      .find({ where: { volume_id: createdVolume.id }, order: { position: 'ASC' } });
    expect(chapters.map((chapter) => [chapter.title, chapter.position])).toEqual([
      ['导入第一章', 0],
      ['导入第二章', 1]
    ]);
    expect(chapters[0]?.stage).toBe('draft');
    expect(chapters[0]?.search_text).toContain('主角遇见线人');
    expect(chapters[0]?.stage_updated_at).not.toBeNull();
  });

  it('rejects foreign authors', async () => {
    await expect(importer.import(fixture.otherAuthorId, fixture.workId, request))
      .rejects.toMatchObject({ status: 404 });
  });

  // ── A-5：Markdown 导入的知识引用块 ──────────────────────────────
  async function insertEntry(title: string, scope: 'work' | 'global' = 'work'): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(
      // 同一参数复用在不同类型的列上会让 PostgreSQL 无法推断类型（inconsistent types deduced
      // for parameter $5），此处按列类型显式转型：title / title_key 为 varchar(200)，正文类为 text
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, entry_type, type_source, title, title_key,
          original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, $3, $4, 'character', 'manual',
               $5::varchar(200), $5::varchar(200), $5::text, $6, $5::text, 'ready')`,
      [
        id,
        fixture.authorId,
        scope,
        scope === 'work' ? fixture.workId : null,
        title,
        randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)
      ]
    );
    return id;
  }

  function citationRequest(markdown: string) {
    return {
      dry_run: false,
      volumes: [{ title: '引用卷', chapters: [{ title: '引用章', markdown }] }]
    };
  }

  async function refsOfWork(): Promise<Array<{ entry_id: string; origin: string; snapshot_title: string }>> {
    return fixture.dataSource.query(
      `SELECT entry_id, origin, snapshot_title FROM knowledge_work_refs WHERE work_id = $1`,
      [fixture.workId]
    );
  }

  it('命中标题时落 knowledge_text_citations 并从正文移除标记', async () => {
    const entryId = await insertEntry('林远人物设定');
    const result = await importer.import(fixture.authorId, fixture.workId, citationRequest(
      '雨夜，林远推门而入。[[kb:林远人物设定]]\n\n他抖落肩上的雪。'
    ));
    expect(result.citation_count).toBe(1);
    expect(result.unresolved_citations).toEqual([]);

    const chapter = await fixture.dataSource.getRepository(ChapterEntity)
      .findOneByOrFail({ id: result.created_chapter_ids[0]! });
    expect(JSON.stringify(chapter.document)).not.toContain('[[kb:');
    expect(JSON.stringify(chapter.document)).not.toContain('\uE000');
    expect(chapter.search_text).toContain('林远推门而入');

    const paragraphs = listParagraphs(chapter.document);
    const anchor = paragraphs.find((item) => item.text.includes('林远推门而入'));
    expect(anchor).toBeTruthy();
    const citations = await fixture.dataSource.query(
      `SELECT entry_id, paragraph_pid, excerpt, citation_type, detached_at
         FROM knowledge_text_citations WHERE chapter_id = $1`,
      [chapter.id]
    );
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      entry_id: entryId,
      paragraph_pid: anchor!.pid,
      citation_type: 'reference',
      detached_at: null
    });
    expect(citations[0].excerpt).toContain('林远推门而入');
    // 本作品库条目已在书架，按 M-Ed-6 §5.1 不重复建作品库引用
    expect(await refsOfWork()).toHaveLength(0);
  });

  it('全局条目命中时同步收录进作品库（origin=citation，复用 M-Ed-6 §5.1 快照）', async () => {
    const entryId = await insertEntry('林远人物设定', 'global');
    const result = await importer.import(fixture.authorId, fixture.workId, citationRequest(
      '雨夜，林远推门而入。[[kb:林远人物设定]]'
    ));
    expect(result.citation_count).toBe(1);

    const refs = await refsOfWork();
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      entry_id: entryId,
      origin: 'citation'
    });
    expect(refs[0]!.snapshot_title).toBe('林远人物设定');
  });

  it('未命中的标记不收录进作品库', async () => {
    await insertEntry('重名设定');
    await insertEntry('重名设定');
    const result = await importer.import(fixture.authorId, fixture.workId, citationRequest(
      '第一段[[kb:重名设定]]\n\n第二段[[kb:没有这条]]'
    ));
    expect(result.citation_count).toBe(0);
    expect(result.unresolved_citations).toEqual(['重名设定', '没有这条']);
    expect(await refsOfWork()).toHaveLength(0);
  });

  it('重复导入同一引用只收录一次，不重复建作品库引用', async () => {
    const entryId = await insertEntry('林远人物设定', 'global');
    const payload = citationRequest('雨夜，林远推门而入。[[kb:林远人物设定]]');
    const first = await importer.import(fixture.authorId, fixture.workId, payload);
    const second = await importer.import(fixture.authorId, fixture.workId, payload);
    expect(first.citation_count).toBe(1);
    expect(second.citation_count).toBe(1);

    const refs = await refsOfWork();
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ entry_id: entryId, origin: 'citation' });
    const citations = await fixture.dataSource.query(
      `SELECT count(*)::int AS total FROM knowledge_text_citations WHERE work_id = $1 AND entry_id = $2`,
      [fixture.workId, entryId]
    );
    // 两次导入产生两章，引用按章节各一行
    expect(citations[0]?.total).toBe(2);
  });

  it('同名多条或缺失的标记保留原文并回报标题，不建引用', async () => {
    await insertEntry('重名设定');
    await insertEntry('重名设定');
    const result = await importer.import(fixture.authorId, fixture.workId, citationRequest(
      '第一段[[kb:重名设定]]\n\n第二段[[kb:没有这条]]'
    ));
    expect(result.citation_count).toBe(0);
    expect(result.unresolved_citations).toEqual(['重名设定', '没有这条']);

    const chapter = await fixture.dataSource.getRepository(ChapterEntity)
      .findOneByOrFail({ id: result.created_chapter_ids[0]! });
    expect(JSON.stringify(chapter.document)).toContain('[[kb:重名设定]]');
    expect(JSON.stringify(chapter.document)).toContain('[[kb:没有这条]]');
    const rows = await fixture.dataSource.query(
      `SELECT 1 FROM knowledge_text_citations WHERE chapter_id = $1`,
      [chapter.id]
    );
    expect(rows).toHaveLength(0);
  });

  it('dry_run 解析引用但不写章节与引用行', async () => {
    await insertEntry('世界观设定');
    const before = await fixture.dataSource.getRepository(ChapterEntity)
      .count({ where: { work_id: fixture.workId } });
    const result = await importer.import(fixture.authorId, fixture.workId, {
      ...citationRequest('开场[[kb:世界观设定]]'),
      dry_run: true
    });
    expect(result.dry_run).toBe(true);
    expect(result.preview.citation_count).toBe(1);
    expect(result.citation_count).toBe(0);
    expect(result.created_chapter_ids).toEqual([]);
    const after = await fixture.dataSource.getRepository(ChapterEntity)
      .count({ where: { work_id: fixture.workId } });
    expect(after).toBe(before);
    const rows = await fixture.dataSource.query(`SELECT count(*)::int AS total FROM knowledge_text_citations`);
    expect(rows[0]?.total).toBe(0);
  });
});
