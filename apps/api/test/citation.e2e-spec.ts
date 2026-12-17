// M-Ed-6 T04 正文知识引用写入端点（真实 PostgreSQL）
// 覆盖：创建 201 / 幂等 200、重挂同章 200 / 跨章 409、作品库 origin 筛选、
//   跨作者 404（不泄露存在性）、未登录 401、非法 origin 422。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const PARAGRAPH_A = '林远推门而入，雪落满肩。';
const PARAGRAPH_B = '风停雪住，炉火正旺。';

describe('knowledge citations endpoints (M-Ed-6 T04, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let volumeId: string;
  let entryId: string;
  let pidA: string;
  let pidB: string;
  let otherChapterId: string;
  let pidC: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source')
    ]);
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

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
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `citation-${randomUUID()}@example.com`,
      display_name: 'Citation Author',
      password_hash: await new PasswordService().hash('correct horse')
    });
    authorId = author.id;
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    session = {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };

    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '正文引用作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
    volumeId = (await dataSource.query(`SELECT volume_id FROM chapters WHERE id = $1`, [chapterId]))[0]
      .volume_id as string;

    pidA = randomUUID();
    pidB = randomUUID();
    pidC = randomUUID();
    await dataSource.query(`UPDATE chapters SET document = $2 WHERE id = $1`, [
      chapterId,
      document([
        { pid: pidA, text: PARAGRAPH_A },
        { pid: pidB, text: PARAGRAPH_B }
      ])
    ]);
    otherChapterId = randomUUID();
    await dataSource.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第二章', 1, $4, $5)`,
      [otherChapterId, workId, volumeId, document([{ pid: pidC, text: '另一章的开头。' }]), 'b'.repeat(64)]
    );

    // 全局条目：走真实创建接口（不入队结构化，避免依赖外部队列）
    const entry = await request(app.getHttpServer())
      .post('/api/v1/knowledge/entries')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ scope: 'global', title: '林远人物设定', text: '林远人物设定正文。', allow_structure: false })
      .expect(201);
    entryId = entry.body.data.id as string;
  }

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

  const post = (url: string, body: object) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  it('POST 创建引用 → 201；重复创建幂等 → 200', async () => {
    const first = await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 4,
      excerpt: '林远推门'
    }).expect(201);
    expect(first.body.data.created).toBe(true);
    expect(first.body.data.citation).toMatchObject({
      entry_id: entryId,
      paragraph_pid: pidA,
      excerpt: '林远推门',
      citation_type: 'reference',
      status: 'active'
    });

    const second = await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA,
      range_start: 0,
      range_end: 2,
      excerpt: '林远'
    }).expect(200);
    expect(second.body.data.created).toBe(false);
    expect(second.body.data.citation.id).toBe(first.body.data.citation.id);
    expect(second.body.data.citation.excerpt).toBe('林远');
  });

  it('作品库 origin 筛选：自动收录为 citation，manual 过滤为空；非法 origin 422', async () => {
    await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA
    }).expect(201);

    const citationRefs = await get(`/api/v1/works/${workId}/knowledge/refs?origin=citation`).expect(200);
    expect(citationRefs.body.data).toHaveLength(1);
    expect(citationRefs.body.data[0]).toMatchObject({ origin: 'citation', title: '林远人物设定' });

    const manualRefs = await get(`/api/v1/works/${workId}/knowledge/refs?origin=manual`).expect(200);
    expect(manualRefs.body.data).toEqual([]);

    await get(`/api/v1/works/${workId}/knowledge/refs?origin=bogus`).expect(422);
  });

  it('重挂同章 → 200；跨章 → 409；未登录 401', async () => {
    const created = await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA
    }).expect(201);
    const citationId = created.body.data.citation.id as string;

    const rebound = await post(`/api/v1/works/${workId}/knowledge-citations/${citationId}/rebind`, {
      paragraph_pid: pidB,
      range_start: 0,
      range_end: 2,
      excerpt: '风停'
    }).expect(200);
    expect(rebound.body.data.citation.paragraph_pid).toBe(pidB);

    const cross = await post(`/api/v1/works/${workId}/knowledge-citations/${citationId}/rebind`, {
      paragraph_pid: pidC
    }).expect(409);
    expect(cross.body.error.details.code).toBe('KNOWLEDGE_CITATION_REBIND_CROSS_CHAPTER');

    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`)
      .send({ entry_id: entryId, paragraph_pid: pidA })
      .expect(401);
  });

  it('DELETE 解除引用 → 200 detached 且幂等；作品库项保留', async () => {
    const created = await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA
    }).expect(201);
    const citationId = created.body.data.citation.id as string;

    const detach = (url: string) =>
      request(app.getHttpServer())
        .delete(url)
        .set('Cookie', [session.cookie, session.csrf])
        .set('x-csrf-token', session.token);

    const first = await detach(`/api/v1/works/${workId}/knowledge-citations/${citationId}`).expect(200);
    expect(first.body.data.citation.status).toBe('detached');
    const second = await detach(`/api/v1/works/${workId}/knowledge-citations/${citationId}`).expect(200);
    expect(second.body.data.citation.status).toBe('detached');
    expect(second.body.data.citation.updated_at).toBe(first.body.data.citation.updated_at);

    // 解除引用不删作品库项
    const refs = await get(`/api/v1/works/${workId}/knowledge/refs?origin=citation`).expect(200);
    expect(refs.body.data).toHaveLength(1);
  });

  it('条目软删 / 彻底删响应带 citation_count（无硬 409）', async () => {
    await post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`, {
      entry_id: entryId,
      paragraph_pid: pidA
    }).expect(201);

    const del = (url: string, body?: object) => {
      const req = request(app.getHttpServer())
        .delete(url)
        .set('Cookie', [session.cookie, session.csrf])
        .set('x-csrf-token', session.token);
      return body ? req.send(body) : req;
    };

    const soft = await del(`/api/v1/knowledge/entries/${entryId}`).expect(200);
    expect(soft.body.data.citation_count).toBe(1);

    const purged = await del(`/api/v1/knowledge/entries/${entryId}/permanent`, { confirm: true }).expect(200);
    expect(purged.body.data.citation_count).toBe(1);
  });

  it('跨作者 404 且不泄露存在性', async () => {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const other = await dataSource.getRepository(AuthorEntity).save({
      email: `citation-other-${randomUUID()}@example.com`,
      display_name: 'Other',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const otherCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const otherCsrf = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;

    const res = await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`)
      .set('Cookie', [otherCookie, otherCsrf])
      .set('x-csrf-token', login.body.data.csrf_token as string)
      .send({ entry_id: entryId, paragraph_pid: pidA })
      .expect(404);
    expect(res.body.error.details.code).toBe('KNOWLEDGE_CITATION_CHAPTER_NOT_FOUND');
  });
});
