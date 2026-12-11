import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-2 T06 API 四端点与权限 e2e（真实 PostgreSQL）
// 覆盖：401 未登录、POST 追加、GET 检索、DELETE 软删除、POST 重建摘要、
// 跨作品 404、同章同角色同摘要 409、参数 400、开关关闭写接口 404（技术方案 §七）。
describe('character memory API (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let otherAuthorId: string;
  let workId: string;
  let otherWorkId: string;
  let chapterId: string;
  let characterId: string;
  // env 必须在 DATABASE_URL 赋值后再解析（延迟 import 避免 ESM 提升提前解析成 5433）
  let memorySwitch: { CHARACTER_MEMORY: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, envModule] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    memorySwitch = envModule.env;
    memorySwitch.CHARACTER_MEMORY = true;
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 180_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function loginAuthor(email: string, displayName: string): Promise<string> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: displayName,
      password_hash: passwordHash
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    session = {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };
    return author.id;
  }

  async function bootstrap(): Promise<void> {
    const [{ WorkService }, { ChapterEntity }, { CharacterEntity }] = await Promise.all([
      import('../src/writing/work.service'),
      import('../src/database/chapter.entity'),
      import('../src/database/character.entity')
    ]);

    authorId = await loginAuthor(`memory-author-${randomUUID()}@example.com`, 'Memory Author');
    // session 归属 authorId（loginAuthor 只应被调用一次，避免 session 被覆盖）
    otherAuthorId = authorId;

    const workService = new WorkService(dataSource);
    workId = (await workService.create(authorId, { title: '记忆作品', description: '' })).work.id;
    // 跨作品：同作者的另一作品，角色不属该作品 → service 层 404
    otherWorkId = (await workService.create(authorId, { title: '同作者另一作品', description: '' })).work.id;
    const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ work_id: workId });
    chapterId = chapter.id;

    const character = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: workId,
        name: '林昭',
        name_key: '林昭',
        personality: '',
        experience: '',
        age: 20,
        gender: '男',
        age_band: 'young',
        attributes: [],
        origin: 'manual',
        version: 1
      })
    );
    characterId = character.id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  const base = () => `/api/v1/works/${workId}/characters/${characterId}/memories`;
  const otherBase = () => `/api/v1/works/${otherWorkId}/characters/${characterId}/memories`;

  it('requires session (401)', async () => {
    await request(app.getHttpServer()).get(base()).expect(401);
  });

  it('appends a memory event (POST 200)', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    const response = await post(base(), {
      chapter_id: chapterId,
      event_type: 'experience',
      summary: '在宗门历练三年',
      source: 'author_confirmed'
    }).expect(200);
    const data = response.body.data;
    expect(data).toMatchObject({
      work_id: workId,
      character_id: characterId,
      chapter_id: chapterId,
      event_type: 'experience',
      summary: '在宗门历练三年',
      source: 'author_confirmed',
      deleted_at: null
    });
    expect(data.id).toBeTruthy();
    expect(data.created_at).toBeTruthy();
  });

  it('rejects duplicate same-chapter same-character same-summary (409)', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    await post(base(), {
      chapter_id: chapterId,
      event_type: 'told',
      summary: '师尊告知宗门密事'
    }).expect(200);
    await post(base(), {
      chapter_id: chapterId,
      event_type: 'told',
      summary: '师尊告知宗门密事'
    }).expect(409);
  });

  it('rejects invalid payload (400)', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    await post(base(), {
      chapter_id: chapterId,
      event_type: 'unknown_type',
      summary: '非法类型'
    }).expect(400);
    await post(base(), {
      chapter_id: chapterId,
      event_type: 'experience',
      summary: 'x'.repeat(201)
    }).expect(400);
  });

  it('searches with filters (GET 200)', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    await post(base(), { chapter_id: chapterId, event_type: 'experience', summary: '历练' }).expect(200);
    await post(base(), { chapter_id: chapterId, event_type: 'decision', summary: '决定下山' }).expect(200);

    const all = await get(base()).expect(200);
    expect(all.body.data).toHaveLength(2);

    const byType = await get(`${base()}?event_type=decision`).expect(200);
    expect(byType.body.data).toHaveLength(1);
    expect(byType.body.data[0].event_type).toBe('decision');

    // simple 分词器对连续中文按整串分词（'决定下山' 为一个 token），q 需为完整词
    //（英文可用空格分词）。中文部分匹配需 zhparser 扩展，属 T03 检索服务既定语义，
    // 未接入中文分词器，超出 T06（API 层）范围。
    const byQ = await get(`${base()}?q=决定下山`).expect(200);
    expect(byQ.body.data).toHaveLength(1);
    expect(byQ.body.data[0].event_type).toBe('decision');
  });

  it('soft deletes an event (DELETE 200) and hides it from search', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    const created = await post(base(), { chapter_id: chapterId, event_type: 'experience', summary: '将删事件' }).expect(200);
    const eventId = created.body.data.id;

    const deleted = await del(`${base()}/${eventId}`).expect(200);
    expect(deleted.body.data.deleted_at).toBeTruthy();

    const all = await get(base()).expect(200);
    expect(all.body.data).toHaveLength(0);
  });

  it('rebuilds summary (POST 200)', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    await post(base(), { chapter_id: chapterId, event_type: 'experience', summary: '首章事件' }).expect(200);
    await post(base(), { event_type: 'told', summary: '作品级事件' }).expect(200);

    const response = await post(`${base()}/summary/rebuild`, {}).expect(200);
    const data = response.body.data;
    expect(data).toMatchObject({ work_id: workId, character_id: characterId });
    expect(data.summary).toContain('首章事件');
    expect(data.covered_count).toBe(2);
    expect(data.version).toBe(1);
  });

  it('returns 404 for cross-work access on all four endpoints', async () => {
    memorySwitch.CHARACTER_MEMORY = true;
    const created = await post(base(), { chapter_id: chapterId, event_type: 'experience', summary: '本作事件' }).expect(200);
    const eventId = created.body.data.id;

    await post(otherBase(), { chapter_id: chapterId, event_type: 'experience', summary: '跨作品' }).expect(404);
    await get(otherBase()).expect(404);
    await del(`${otherBase()}/${eventId}`).expect(404);
    await post(`${otherBase()}/summary/rebuild`, {}).expect(404);
  });

  it('returns 404 for write endpoints when switch is off', async () => {
    memorySwitch.CHARACTER_MEMORY = false;
    await post(base(), { chapter_id: chapterId, event_type: 'experience', summary: '开关关闭' }).expect(404);
    await post(`${base()}/summary/rebuild`, {}).expect(404);
  });
});
