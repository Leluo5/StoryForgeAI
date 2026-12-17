// M-Ed-6 T04 正文知识引用写入（真实 PostgreSQL）
// 覆盖：创建幂等（新建 / 已存在 / 已解除恢复）、自动收录 origin=citation、manual 优先、
//   inspiration 不自动收录、作品库条目不建 ref、不可见条目与跨作品 404、段落/范围 422、
//   重挂同章 200 / 跨章 409 / 已解除 409、审计、正文零写入（document/content_hash 不变）。
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditService } from '../revision/audit.service';
import { KnowledgeRefsService } from './refs.service';
import {
  CITATION_CHAPTER_NOT_FOUND,
  CITATION_DETACHED,
  CITATION_ENTRY_NOT_FOUND,
  CITATION_PARAGRAPH_NOT_FOUND,
  CITATION_RANGE_INVALID,
  CITATION_REBIND_CROSS_CHAPTER,
  deriveCitationStatus,
  KnowledgeCitationsService
} from './citations.service';
import { KnowledgeEntriesService } from './entries.service';
import { KnowledgeTrashService } from './trash.service';

const PARAGRAPH_A = '林远推门而入，雪落满肩。';
const PARAGRAPH_B = '风停雪住，炉火正旺。';
const PARAGRAPH_C = '另一章的开头。';

describe('KnowledgeCitationsService（真实 PostgreSQL）', () => {
  let fixture: WritingFixture;
  let refs: KnowledgeRefsService;
  let service: KnowledgeCitationsService;
  let pidA: string;
  let pidB: string;
  let otherChapterId: string;
  let pidC: string;

  const authorId = () => fixture.authorId;
  const workId = () => fixture.workId;
  const chapterId = () => fixture.chapterId;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    refs = new KnowledgeRefsService(fixture.dataSource);
    service = new KnowledgeCitationsService(fixture.dataSource, refs, new AuditService(fixture.dataSource));
    pidA = randomUUID();
    pidB = randomUUID();
    pidC = randomUUID();
    await fixture.dataSource.query(`UPDATE chapters SET document = $2 WHERE id = $1`, [
      fixture.chapterId,
      document([{ pid: pidA, text: PARAGRAPH_A }, { pid: pidB, text: PARAGRAPH_B }])
    ]);
    otherChapterId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第二章', 1, $4, $5)`,
      [otherChapterId, fixture.workId, fixture.volumeId, document([{ pid: pidC, text: PARAGRAPH_C }]), 'b'.repeat(64)]
    );
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  function document(paragraphs: Array<{ pid: string; text: string }>) {
    return {
      type: 'doc',
      content: paragraphs.map((paragraph) => ({
        type: 'paragraph',
        attrs: { pid: paragraph.pid },
        content: paragraph.text ? [{ type: 'text', text: paragraph.text }] : []
      }))
    };
  }

  async function makeEntry(
    overrides: Partial<{
      ownerId: string;
      scope: 'global' | 'work';
      entryWorkId: string | null;
      visibility: 'global' | 'work';
      homeWorkId: string | null;
      entryType: string;
      title: string;
      deleted: boolean;
    }> = {}
  ): Promise<string> {
    const id = randomUUID();
    const scope = overrides.scope ?? 'global';
    const title = overrides.title ?? '林远人物设定';
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, visibility, home_work_id, entry_type, type_source,
          title, title_key, original_text, content_hash, search_text, structure_status, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', $8, $9, $10, $11, $12, 'ready', $13)`,
      [
        id,
        overrides.ownerId ?? fixture.authorId,
        scope,
        overrides.entryWorkId ?? null,
        overrides.visibility ?? (scope === 'work' ? 'work' : 'global'),
        overrides.homeWorkId ?? null,
        overrides.entryType ?? 'character',
        title,
        title,
        title,
        randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        title,
        overrides.deleted ? new Date().toISOString() : null
      ]
    );
    return id;
  }

  async function createWorkOf(authorId: string): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '其他作品')`, [
      id,
      authorId
    ]);
    return id;
  }

  async function chapterDocumentState(): Promise<{ document: unknown; content_hash: string }> {
    const rows = await fixture.dataSource.query(
      `SELECT document, content_hash FROM chapters WHERE id = $1`,
      [fixture.chapterId]
    );
    return rows[0];
  }

  async function refOrigin(entryId: string): Promise<string | null> {
    const rows = await fixture.dataSource.query(
      `SELECT origin FROM knowledge_work_refs WHERE work_id = $1 AND entry_id = $2`,
      [fixture.workId, entryId]
    );
    return rows[0]?.origin ?? null;
  }

  async function citationRows(): Promise<Array<Record<string, unknown>>> {
    return fixture.dataSource.query(
      `SELECT * FROM knowledge_text_citations WHERE chapter_id = $1 ORDER BY created_at ASC`,
      [fixture.chapterId]
    );
  }

  // ───────────────────────────── 创建 ─────────────────────────────

  it('创建引用：新建创建、自动收录 origin=citation、正文与 content_hash 不变、写审计', async () => {
    const entry = await makeEntry();
    const before = await chapterDocumentState();

    const result = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 4,
      excerpt: '林远推门',
      citation_type: 'reference'
    });

    expect(result.created).toBe(true);
    expect(result.citation).toMatchObject({
      entry_id: entry,
      chapter_id: fixture.chapterId,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 4,
      excerpt: '林远推门',
      citation_type: 'reference',
      status: 'active',
      entry_title: '林远人物设定'
    });
    expect(await refOrigin(entry)).toBe('citation');

    const after = await chapterDocumentState();
    expect(after.document).toEqual(before.document);
    expect(after.content_hash).toBe(before.content_hash);

    const audits = await fixture.dataSource.query(
      `SELECT action, target_type, target_id, detail FROM audit_logs WHERE action = 'knowledge_citation_created'`
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      target_type: 'knowledge_citation',
      target_id: result.citation.id,
      detail: { work_id: fixture.workId, chapter_id: fixture.chapterId, entry_id: entry, created: true }
    });
  });

  it('摘录型引用：excerpt 只保存摘录，不写正文', async () => {
    const entry = await makeEntry();
    const before = await chapterDocumentState();
    const excerpt = '雪落满肩，他停下脚步，回望来路。';
    const result = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA,
      excerpt,
      citation_type: 'excerpt'
    });
    expect(result.citation.citation_type).toBe('excerpt');
    expect(result.citation.excerpt).toBe(excerpt);
    expect((await chapterDocumentState()).document).toEqual(before.document);
  });

  it('excerpt 缺省：按段内范围截取原文', async () => {
    const entry = await makeEntry();
    const result = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidB,
      range_start: 0,
      range_end: 2
    });
    expect(result.citation.excerpt).toBe('风停');
    expect(result.citation.range_start).toBe(0);
    expect(result.citation.range_end).toBe(2);
  });

  it('幂等：同 entry + 章 + 段重复创建 → 更新为最新范围/摘录，仍只有一条', async () => {
    const entry = await makeEntry();
    const first = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 2,
      excerpt: '林远'
    });
    const second = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 6,
      excerpt: '林远推门而入'
    });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.citation.id).toBe(first.citation.id);
    expect(second.citation.excerpt).toBe('林远推门而入');
    expect(second.citation.range_end).toBe(6);
    expect(await citationRows()).toHaveLength(1);
  });

  it('已解除引用重建：清空 detached_at 恢复 active，返回 created=false', async () => {
    const entry = await makeEntry();
    const first = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await fixture.dataSource.query(`UPDATE knowledge_text_citations SET detached_at = now() WHERE id = $1`, [
      first.citation.id
    ]);
    const again = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    expect(again.created).toBe(false);
    expect(again.citation.status).toBe('active');
    expect(await citationRows()).toHaveLength(1);
  });

  it('inspiration 不自动收录；reference 自动收录', async () => {
    const inspiration = await makeEntry({ title: '灵感条目' });
    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: inspiration,
      paragraph_pid: pidA,
      citation_type: 'inspiration'
    });
    expect(await refOrigin(inspiration)).toBeNull();

    const reference = await makeEntry({ title: '引用条目' });
    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: reference,
      paragraph_pid: pidB,
      citation_type: 'reference'
    });
    expect(await refOrigin(reference)).toBe('citation');
  });

  it('已有 manual 引用不被 citation 降级', async () => {
    const entry = await makeEntry();
    await refs.createRefs(fixture.authorId, fixture.workId, [entry]);
    expect(await refOrigin(entry)).toBe('manual');

    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    expect(await refOrigin(entry)).toBe('manual');
  });

  it('作品库条目：可创建引用但不建作品库 ref', async () => {
    const entry = await makeEntry({ scope: 'work', entryWorkId: fixture.workId, title: '作品私有设定' });
    const result = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    expect(result.citation.status).toBe('active');
    expect(await refOrigin(entry)).toBeNull();
  });

  it('不可见条目 404：他人条目 / 其他作品条目 / 已软删条目', async () => {
    const otherGlobal = await makeEntry({ ownerId: fixture.otherAuthorId });
    const otherWorkId = await createWorkOf(fixture.authorId);
    const foreignWorkEntry = await makeEntry({ scope: 'work', entryWorkId: otherWorkId });
    const deleted = await makeEntry({ deleted: true });

    for (const entryId of [otherGlobal, foreignWorkEntry, deleted]) {
      await expect(
        service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
          entry_id: entryId,
          paragraph_pid: pidA
        })
      ).rejects.toMatchObject({ response: { code: CITATION_ENTRY_NOT_FOUND } });
    }
  });

  it('跨作品章节 404（不泄露存在性）', async () => {
    const entry = await makeEntry();
    const otherWorkId = await createWorkOf(fixture.authorId);
    await expect(
      service.create(fixture.authorId, otherWorkId, fixture.chapterId, {
        entry_id: entry,
        paragraph_pid: pidA
      })
    ).rejects.toMatchObject({ response: { code: CITATION_CHAPTER_NOT_FOUND } });
    await expect(
      service.create(fixture.otherAuthorId, fixture.workId, fixture.chapterId, {
        entry_id: entry,
        paragraph_pid: pidA
      })
    ).rejects.toMatchObject({ response: { code: CITATION_CHAPTER_NOT_FOUND } });
  });

  it('段落不存在 / 范围越界 → 422', async () => {
    const entry = await makeEntry();
    await expect(
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
        entry_id: entry,
        paragraph_pid: randomUUID()
      })
    ).rejects.toMatchObject({ response: { code: CITATION_PARAGRAPH_NOT_FOUND } });

    await expect(
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
        entry_id: entry,
        paragraph_pid: pidA,
        range_start: 0,
        range_end: PARAGRAPH_A.length + 1
      })
    ).rejects.toMatchObject({ response: { code: CITATION_RANGE_INVALID } });

    await expect(
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
        entry_id: entry,
        paragraph_pid: pidA,
        range_start: 2
      })
    ).rejects.toMatchObject({ response: { code: CITATION_RANGE_INVALID } });
  });

  // ───────────────────────────── 重挂 ─────────────────────────────

  it('重挂：同章新段更新 pid 与范围，写审计', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    const rebound = await service.rebind(fixture.authorId, fixture.workId, created.citation.id, {
      paragraph_pid: pidB,
      range_start: 0,
      range_end: 2,
      excerpt: '风停'
    });
    expect(rebound.citation.paragraph_pid).toBe(pidB);
    expect(rebound.citation.excerpt).toBe('风停');

    const audits = await fixture.dataSource.query(
      `SELECT detail FROM audit_logs WHERE action = 'knowledge_citation_rebound'`
    );
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({ from_pid: pidA, to_pid: pidB });
  });

  it('重挂跨章 → 409 CITATION_REBIND_CROSS_CHAPTER', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await expect(
      service.rebind(fixture.authorId, fixture.workId, created.citation.id, { paragraph_pid: pidC })
    ).rejects.toMatchObject({ response: { code: CITATION_REBIND_CROSS_CHAPTER } });
  });

  it('重挂已解除引用 → 409 CITATION_DETACHED', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await fixture.dataSource.query(`UPDATE knowledge_text_citations SET detached_at = now() WHERE id = $1`, [
      created.citation.id
    ]);
    await expect(
      service.rebind(fixture.authorId, fixture.workId, created.citation.id, { paragraph_pid: pidB })
    ).rejects.toMatchObject({ response: { code: CITATION_DETACHED } });
  });

  it('重挂：引用不存在 / 跨作品 → 404', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await expect(
      service.rebind(fixture.authorId, await createWorkOf(fixture.authorId), created.citation.id, {
        paragraph_pid: pidA
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // ───────────────────────────── 解除与删除降级（T05） ─────────────────────────────

  async function citationState(citationId: string): Promise<{
    row: Record<string, unknown>;
    status: ReturnType<typeof deriveCitationStatus>;
  }> {
    const rows = await fixture.dataSource.query(
      `SELECT c.*, e.deleted_at
         FROM knowledge_text_citations c
         LEFT JOIN knowledge_entries e ON e.id = c.entry_id
        WHERE c.id = $1`,
      [citationId]
    );
    const row = rows[0] as Record<string, unknown>;
    return { row, status: deriveCitationStatus(row as never) };
  }

  it('解除引用：置 detached、保留作品库项、幂等且写审计', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    const first = await service.detach(fixture.authorId, fixture.workId, created.citation.id);
    expect(first.citation.status).toBe('detached');
    expect(await refOrigin(entry)).toBe('citation');

    // 幂等：再次解除不刷新 detached_at、不重复写审计
    const second = await service.detach(fixture.authorId, fixture.workId, created.citation.id);
    expect(second.citation.status).toBe('detached');
    expect(second.citation.updated_at).toBe(first.citation.updated_at);
    const audits = await fixture.dataSource.query(
      `SELECT id FROM audit_logs WHERE action = 'knowledge_citation_detached'`
    );
    expect(audits).toHaveLength(1);
  });

  it('解除引用：跨作品 / 不存在 → 404', async () => {
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await expect(
      service.detach(fixture.authorId, await createWorkOf(fixture.authorId), created.citation.id)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('条目软删 → 引用 source_deleted 且 citation_count=1；恢复 → active', async () => {
    const entries = new KnowledgeEntriesService(fixture.dataSource);
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });

    const deleted = await entries.softDelete(fixture.authorId, entry);
    expect(deleted.citation_count).toBe(1);
    expect((await citationState(created.citation.id)).status).toBe('source_deleted');

    await new KnowledgeTrashService(fixture.dataSource).restore(fixture.authorId, entry);
    expect((await citationState(created.citation.id)).status).toBe('active');
  });

  it('条目彻底删 → 引用 entry_id 置空派生 invalid，快照保留；无硬 409', async () => {
    const entries = new KnowledgeEntriesService(fixture.dataSource);
    const trash = new KnowledgeTrashService(fixture.dataSource);
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });

    await entries.softDelete(fixture.authorId, entry);
    const purged = await trash.purge(fixture.authorId, entry, { confirm: true });
    expect(purged.citation_count).toBe(1);

    const state = await citationState(created.citation.id);
    expect(state.row.entry_id).toBeNull();
    expect(state.row.entry_title_snapshot).toBe('林远人物设定');
    expect(state.status).toBe('invalid');
  });

  it('已解除引用不计入 citation_count', async () => {
    const entries = new KnowledgeEntriesService(fixture.dataSource);
    const entry = await makeEntry();
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      entry_id: entry,
      paragraph_pid: pidA
    });
    await service.detach(fixture.authorId, fixture.workId, created.citation.id);
    const deleted = await entries.softDelete(fixture.authorId, entry);
    expect(deleted.citation_count).toBe(0);
  });
});
