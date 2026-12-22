// P1-12 评论锚点自动 orphan 的 HTTP E2E（真实 Nest + 真实 PostgreSQL）。
// 覆盖触发面：章节保存（含全书替换的逐章保存）、接受 AI 候选、章节合并删除来源章；
// 断言：原文仍在 → 保留/迁移锚点；原文缺失 → orphaned 且保留内容与作者、记录原因/时间。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { replaceDocumentOperations } from '@storyforge/editor-schema';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const AUTHOR_PASSWORD = 'correct horse';

function paragraph(text: string): Record<string, unknown> {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...texts: string[]): Record<string, unknown> {
  return { type: 'doc', content: texts.map(paragraph) };
}

interface CommentRow {
  anchor: { start: number; end: number; version: number; original_text: string };
  content: string;
  author_id: string;
  anchor_status: string;
  anchor_orphaned_reason: string | null;
  anchor_orphaned_at: Date | null;
}

describe('comment anchor auto-orphan (P1-12, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let volumeId: string;
  let authorId: string;
  let authorPasswordHash: string;
  let originalBatchFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalBatchFlag = env.CHAPTER_NAV_BATCH;
    env.CHAPTER_NAV_BATCH = true;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const { PasswordService } = await import('../src/auth/password.service');
    authorPasswordHash = await new PasswordService().hash(AUTHOR_PASSWORD);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_BATCH = originalBatchFlag;
    await app?.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const { AuthorEntity } = await import('../src/database/author.entity');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `comment-anchor-${randomUUID()}@example.com`,
      display_name: 'Comment Anchor Author',
      password_hash: authorPasswordHash
    });
    authorId = author.id;
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: AUTHOR_PASSWORD })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    session = {
      cookie: cookies.find((value) => value.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((value) => value.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };

    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '评论锚点作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;

    const tree = await request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/tree`)
      .set('Cookie', [session.cookie, session.csrf])
      .expect(200);
    volumeId = tree.body.data.volumes[0].id as string;
  }

  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer()).post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const patch = (url: string, body: unknown = {}) =>
    request(app.getHttpServer()).patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function setChapterDocument(targetChapterId: string, document: Record<string, unknown>): Promise<void> {
    await dataSource.query(
      'UPDATE chapters SET document = $2, version = 0 WHERE id = $1',
      [targetChapterId, JSON.stringify(document)]
    );
  }

  async function insertComment(targetChapterId: string, input: {
    start: number;
    end: number;
    text: string;
    content: string;
    anchorStatus?: string;
  }): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
       VALUES ($1, $2, $3, $4, $5, 'open', $6)`,
      [
        id,
        targetChapterId,
        JSON.stringify({
          start: input.start,
          end: input.end,
          original_text: input.text,
          before_text: '',
          after_text: '',
          version: 0
        }),
        input.content,
        authorId,
        input.anchorStatus ?? 'attached'
      ]
    );
    return id;
  }

  async function readComment(id: string): Promise<CommentRow> {
    const [row] = await dataSource.query(
      `SELECT anchor, content, author_id, anchor_status, anchor_orphaned_reason, anchor_orphaned_at
         FROM comment_threads WHERE id = $1`,
      [id]
    );
    return row as CommentRow;
  }

  async function waitForComment(id: string, predicate: (row: CommentRow) => boolean): Promise<CommentRow> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const row = await readComment(id);
      if (predicate(row)) return row;
      if (Date.now() > deadline) throw new Error(`comment ${id} did not reach expected state: ${JSON.stringify(row)}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async function saveChapter(targetChapterId: string, previous: Record<string, unknown>, next: Record<string, unknown>): Promise<void> {
    await post(`/api/v1/works/${workId}/chapters/${targetChapterId}/changes`, {
      change_id: randomUUID(),
      client_id: randomUUID(),
      sequence: 1,
      base_version: 0,
      operations: replaceDocumentOperations(previous, next)
    }).expect(200);
  }

  async function createChapter(title: string): Promise<string> {
    const created = await post(`/api/v1/works/${workId}/volumes/${volumeId}/chapters`, { title }).expect(201);
    return created.body.data.id as string;
  }

  it('relocates the anchor after a chapter save inserts a paragraph before the quote', async () => {
    const previous = doc('第一段', '第二段');
    await setChapterDocument(chapterId, previous);
    const commentId = await insertComment(chapterId, { start: 6, end: 9, text: '第二段', content: '保留这条评论' });

    await saveChapter(chapterId, previous, doc('新增', '第一段', '第二段'));

    const row = await waitForComment(commentId, (value) => value.anchor.version === 1);
    expect(row.anchor_status).toBe('attached');
    expect(row.anchor.start).toBe(10);
    expect(row.anchor.end).toBe(13);
    expect(row.content).toBe('保留这条评论');
    expect(row.author_id).toBe(authorId);
  });

  it('marks the anchor orphaned when a chapter save deletes the quoted text', async () => {
    const previous = doc('第一段', '第二段');
    await setChapterDocument(chapterId, previous);
    const commentId = await insertComment(chapterId, { start: 6, end: 9, text: '第二段', content: '删了就失联' });

    await saveChapter(chapterId, previous, doc('第一段'));

    const row = await waitForComment(commentId, (value) => value.anchor_status === 'orphaned');
    expect(row.anchor_orphaned_reason).toBe('quote_missing');
    expect(row.anchor_orphaned_at).not.toBeNull();
    expect(row.content).toBe('删了就失联');
    expect(row.author_id).toBe(authorId);
    expect(row.anchor.original_text).toBe('第二段');
  });

  it('reconciles each chapter touched by a work-level batch replace (per-chapter saves)', async () => {
    const secondChapter = await createChapter('第二章');
    const firstDoc = doc('第一段', '第二段');
    const secondDoc = doc('第三段', '第四段');
    await setChapterDocument(chapterId, firstDoc);
    await setChapterDocument(secondChapter, secondDoc);
    const firstComment = await insertComment(chapterId, { start: 6, end: 9, text: '第二段', content: '第一章评论' });
    const secondComment = await insertComment(secondChapter, { start: 6, end: 9, text: '第四段', content: '第二章评论' });

    await saveChapter(chapterId, firstDoc, doc('新增', '第一段', '第二段'));
    await saveChapter(secondChapter, secondDoc, doc('新增', '第三段', '第四段'));

    const [firstRow, secondRow] = await Promise.all([
      waitForComment(firstComment, (value) => value.anchor.version === 1),
      waitForComment(secondComment, (value) => value.anchor.version === 1)
    ]);
    expect(firstRow.anchor.start).toBe(10);
    expect(secondRow.anchor.start).toBe(10);
    expect(firstRow.anchor_status).toBe('attached');
    expect(secondRow.anchor_status).toBe('attached');
  });

  it('reconciles anchors after accepting an AI candidate', async () => {
    await setChapterDocument(chapterId, doc('AAAABBBB'));
    const replacedComment = await insertComment(chapterId, { start: 1, end: 5, text: 'AAAA', content: '将被改写' });
    const shiftedComment = await insertComment(chapterId, { start: 5, end: 9, text: 'BBBB', content: '位置后移' });

    const task = await post('/api/v1/editor/selection-tasks', {
      work_id: workId,
      chapter_id: chapterId,
      mode: 'rewrite',
      from: 1,
      to: 5,
      selection_text: 'AAAA',
      base_version: 0,
      candidates: 1,
      client_request_id: randomUUID()
    }).expect(201);
    const taskId = task.body.data.task_id as string;

    const candidateId = randomUUID();
    const [taskRow] = await dataSource.query('SELECT event_seq FROM ai_tasks WHERE id = $1', [taskId]);
    await dataSource.query(
      `INSERT INTO ai_task_events (id, task_id, event_seq, type, payload, candidate_id)
       VALUES ($1, $2, $3, 'candidate', $4, $5)`,
      [
        randomUUID(),
        taskId,
        taskRow.event_seq + 1,
        JSON.stringify({
          candidate: {
            candidate_id: candidateId,
            index: 0,
            kind: 'replace',
            text: 'XX',
            from: 1,
            to: 5,
            finish_reason: 'stop'
          },
          task_id: taskId
        }),
        candidateId
      ]
    );
    await dataSource.query('UPDATE ai_tasks SET event_seq = $2 WHERE id = $1', [taskId, taskRow.event_seq + 1]);

    await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`, {
      base_version: 0,
      idempotency_key: randomUUID()
    }).expect(200);

    const orphan = await waitForComment(replacedComment, (value) => value.anchor_status === 'orphaned');
    expect(orphan.anchor_orphaned_reason).toBe('quote_missing');
    const shifted = await waitForComment(shiftedComment, (value) => value.anchor.version === 1);
    expect(shifted.anchor_status).toBe('attached');
    expect(shifted.anchor.start).toBe(3);
    expect(shifted.anchor.end).toBe(7);
    expect(shifted.content).toBe('位置后移');
  });

  it('keeps comments when merge deletes a source chapter and re-evaluates them on the merged body', async () => {
    const sourceChapter = await createChapter('待合并章');
    await setChapterDocument(chapterId, doc('目标段'));
    await setChapterDocument(sourceChapter, doc('来源段'));
    const targetComment = await insertComment(chapterId, { start: 1, end: 4, text: '目标段', content: '目标章评论' });
    const sourceComment = await insertComment(sourceChapter, { start: 1, end: 4, text: '来源段', content: '来源章评论' });
    const invalidComment = await insertComment(sourceChapter, { start: 1, end: 2, text: '', content: '历史脏锚点' });
    await dataSource.query('UPDATE comment_threads SET anchor = $2 WHERE id = $1', [invalidComment, '{}']);

    const merged = await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'merge_chapters',
      ids: [chapterId, sourceChapter],
      dry_run: false,
      payload: {}
    }).expect(200);
    expect(merged.body.data.deleted_ids).toEqual([sourceChapter]);

    const [remaining] = await dataSource.query(
      'SELECT count(*)::int AS total FROM comment_threads WHERE chapter_id = $1',
      [chapterId]
    );
    expect(remaining.total).toBe(3);

    const target = await readComment(targetComment);
    expect(target.anchor_status).toBe('attached');
    expect(target.anchor.start).toBe(1);
    expect(target.content).toBe('目标章评论');

    const source = await readComment(sourceComment);
    expect(source.anchor_status).toBe('attached');
    expect(source.anchor.start).toBe(6);
    expect(source.anchor.end).toBe(9);
    expect(source.content).toBe('来源章评论');
    expect(source.author_id).toBe(authorId);

    const invalid = await readComment(invalidComment);
    expect(invalid.anchor_status).toBe('orphaned');
    expect(invalid.anchor_orphaned_reason).toBe('invalid_anchor');
    expect(invalid.content).toBe('历史脏锚点');
    expect(invalid.author_id).toBe(authorId);
  });
});
