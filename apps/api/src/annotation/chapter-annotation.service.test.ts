// M-Ed-6 T03 本章批注聚合（真实 PostgreSQL + 纯单元）
// 覆盖：四适配器聚合（评论/角色/知识引用/剧情占位空）、默认 state 口径、kinds/state 过滤、
//   includeResolved、detached 显式请求、chapter_version、跨作品 404；
//   单类失败 → partial + warnings；超 1000 条 → truncated。
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterAnnotationService } from './chapter-annotation.service';
import { CommentAnnotationAdapter } from './comment-annotation.adapter';
import { CharacterAnnotationAdapter } from './character-annotation.adapter';
import { KnowledgeCitationAdapter } from './knowledge-citation.adapter';
import { PlotAnchorAdapter } from './plot-anchor.adapter';
import type { AnnotationAdapter } from './annotation.types';
import type { AnnotationRef } from '@storyforge/contracts';

function serviceOf(dataSource: DataSource): ChapterAnnotationService {
  return new ChapterAnnotationService(
    dataSource,
    new CommentAnnotationAdapter(dataSource),
    new CharacterAnnotationAdapter(dataSource),
    new KnowledgeCitationAdapter(dataSource),
    new PlotAnchorAdapter()
  );
}

describe('ChapterAnnotationService（真实 PostgreSQL）', () => {
  let fixture: WritingFixture;
  let service: ChapterAnnotationService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    service = serviceOf(fixture.dataSource);
    await seed();
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  async function seed(): Promise<string> {
    const character = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO characters (id, work_id, name, name_key, status)
       VALUES ($1, $2, '林远', '林远', 'active')`,
      [character, fixture.workId]
    );
    const scan = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO character_archive_scans (id, work_id, character_id, requested_by, status)
       VALUES ($1, $2, $3, $4, 'succeeded')`,
      [scan, fixture.workId, character, fixture.authorId]
    );

    const anchor = (start: number, end: number) => ({
      start,
      end,
      original_text: '第一段原文',
      before_text: '',
      after_text: '',
      version: 1
    });
    // 评论：open / resolved / orphaned
    for (const [status, anchorStatus] of [
      ['open', 'attached'],
      ['resolved', 'attached'],
      ['open', 'orphaned']
    ] as const) {
      await fixture.dataSource.query(
        `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [randomUUID(), fixture.chapterId, JSON.stringify(anchor(1, 5)), '这里需要展开', fixture.authorId, status, anchorStatus]
      );
    }

    // 角色锚点：active / invalid
    for (const status of ['active', 'invalid'] as const) {
      await fixture.dataSource.query(
        `INSERT INTO character_text_anchors
           (id, work_id, character_id, chapter_id, scan_id, paragraph_pid, matched_name, excerpt, excerpt_hash, status, invalid_reason)
         VALUES ($1, $2, $3, $4, $5, $6, '林远', '林远推门而入', $7, $8, $9)`,
        [
          randomUUID(),
          fixture.workId,
          character,
          fixture.chapterId,
          scan,
          status === 'active' ? randomUUID() : randomUUID(),
          'a'.repeat(64),
          status,
          status === 'invalid' ? 'text_changed' : null
        ]
      );
    }

    // 知识条目 + 引用：active / source_deleted / detached
    const entry = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, entry_type, type_source, title, title_key,
          original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, 'work', $3, 'character', 'manual', '林远人物设定', '林远人物设定',
               '林远人物设定', $4, '林远人物设定', 'ready')`,
      [entry, fixture.authorId, fixture.workId, randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)]
    );
    const insertCitation = async (options: { entryId: string | null; detached?: boolean }) => {
      await fixture.dataSource.query(
        `INSERT INTO knowledge_text_citations
           (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id,
            paragraph_pid, excerpt, created_by, detached_at)
         VALUES ($1, $2, $3, '林远人物设定', 'character', $4, $5, '雪落满肩', $6, $7)`,
        [
          randomUUID(),
          fixture.workId,
          options.entryId,
          fixture.chapterId,
          randomUUID(),
          fixture.authorId,
          options.detached ? new Date().toISOString() : null
        ]
      );
    };
    await insertCitation({ entryId: entry });
    await insertCitation({ entryId: null }); // 条目彻底删 → invalid → source_missing
    await insertCitation({ entryId: entry, detached: true });

    return character;
  }

  it('默认聚合：评论（open/orphaned）+ 角色 active + 引用 active/source_missing；排除 resolved/invalid/detached', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {});
    expect(result.chapter_id).toBe(fixture.chapterId);
    expect(result.chapter_version).toBe(0);
    expect(result.partial).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.warnings).toBeUndefined();

    const kinds = result.annotations.map((annotation) => annotation.kind);
    expect(kinds.filter((kind) => kind === 'comment')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'character_mark')).toHaveLength(1);
    // active + entry_id 为空的 source_missing（D14：失效引用仍显示标题快照）
    expect(kinds.filter((kind) => kind === 'knowledge_citation')).toHaveLength(2);
    expect(kinds).not.toContain('plot_anchor');

    // 排序：P1（评论）在 P2 之前
    expect(result.annotations[0]!.priority).toBe('P1');
    const orphaned = result.annotations.find((annotation) => annotation.state === 'orphaned');
    expect(orphaned?.source.type).toBe('comment_thread');
    expect(orphaned?.anchor).toMatchObject({ type: 'range', offsetBase: 'doc', start: 1, end: 5, quote: '第一段原文' });
  });

  it('kinds 过滤：只返回请求的类型', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      kinds: 'knowledge_citation'
    });
    expect(result.annotations.every((annotation) => annotation.kind === 'knowledge_citation')).toBe(true);
    expect(result.annotations).toHaveLength(2); // active + source_missing（默认包含失效引用）
  });

  it('state=invalid 显式请求时返回失效角色锚点（stale=true，原因进 source.status）', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      state: 'invalid'
    });
    expect(result.annotations).toHaveLength(1);
    expect(result.annotations[0]).toMatchObject({
      kind: 'character_mark',
      state: 'invalid',
      stale: true,
      source: { type: 'character', status: 'text_changed' }
    });
  });

  it('includeResolved=true 时返回已解决评论（state=hidden）', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      includeResolved: 'true'
    });
    const resolved = result.annotations.find((annotation) => annotation.state === 'hidden');
    expect(resolved?.source).toMatchObject({ type: 'comment_thread', status: 'resolved' });
  });

  it('state=detached 显式请求返回已解除引用', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      state: 'detached'
    });
    expect(result.annotations).toHaveLength(1);
    expect(result.annotations[0]).toMatchObject({
      kind: 'knowledge_citation',
      state: 'detached',
      source: { status: 'detached' }
    });
  });

  it('失效引用映射：entry_id 为空 → source_missing，source.id 取 citation id', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      kinds: 'knowledge_citation',
      state: 'source_missing'
    });
    expect(result.annotations).toHaveLength(1);
    expect(result.annotations[0]!.source.status).toBe('invalid');
    expect(result.annotations[0]!.source.jump.surface).toBe('knowledge');
    expect(result.annotations[0]!.source.id).not.toBe('');
  });

  it('跨作者/跨作品章节返回 404', async () => {
    await expect(
      service.annotations(fixture.otherAuthorId, fixture.workId, fixture.chapterId, {})
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.annotations(fixture.authorId, randomUUID(), fixture.chapterId, {})
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ChapterAnnotationService（partial / truncated，纯单元）', () => {
  const fakeDataSource = {
    query: async () => [{ id: 'chapter-1', version: 3 }]
  } as unknown as DataSource;

  const makeAnnotation = (index: number): AnnotationRef => ({
    id: `annotation-${index}`,
    kind: 'author_note',
    chapter_id: 'chapter-1',
    anchor: { type: 'chapter' },
    source: { type: 'note', id: randomUUID(), label: '备注', status: 'active', jump: { surface: 'note', id: randomUUID() } },
    state: 'active',
    stale: false,
    priority: 'P3',
    form: 'rail',
    updated_at: '2026-12-02T10:00:00.000Z'
  });

  const empty = (name: string): AnnotationAdapter => ({ name, kinds: [], load: async () => [] });

  it('单类失败不影响其他类：partial=true + warnings', async () => {
    const failing: AnnotationAdapter = {
      name: 'comment',
      kinds: ['comment'],
      load: async () => {
        throw new Error('db down');
      }
    };
    const ok: AnnotationAdapter = {
      name: 'character',
      kinds: ['character_mark'],
      load: async () => [
        { ...makeAnnotation(0), kind: 'character_mark', source: { ...makeAnnotation(0).source, type: 'character' } }
      ]
    };
    const service = new ChapterAnnotationService(
      fakeDataSource,
      failing as never,
      ok as never,
      empty('knowledge_citation') as never,
      empty('plot_anchor') as never
    );
    const result = await service.annotations('author', 'work', 'chapter-1', {});
    expect(result.partial).toBe(true);
    expect(result.warnings).toEqual(['comment 适配器读取失败']);
    expect(result.annotations).toHaveLength(1);
  });

  it('超过 1000 条截断并标 truncated=true', async () => {
    const many: AnnotationAdapter = {
      name: 'author_note',
      kinds: ['author_note'],
      load: async () => Array.from({ length: 1001 }, (_, index) => makeAnnotation(index))
    };
    const service = new ChapterAnnotationService(
      fakeDataSource,
      empty('comment') as never,
      empty('character') as never,
      empty('knowledge_citation') as never,
      many as never
    );
    const result = await service.annotations('author', 'work', 'chapter-1', { kinds: 'author_note' });
    expect(result.truncated).toBe(true);
    expect(result.annotations).toHaveLength(1000);
  });
});
