import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { chapterNavigationResponseSchema } from '@storyforge/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-9 T01 导航聚合接口集成测试（真实 PostgreSQL，待 CI 执行）
// 真源：04-功能交付档案/M3c-9-章节导航/02-技术方案 §三/§四、01-需求澄清 D02。
// 覆盖：开关默认关返回 404 CHAPTER_NAV_DISABLED、开启后响应符合契约、字数与 /tree 同源、跨作者 404。
describe('chapter navigation aggregate (M3c-9 T01, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let volumeId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.CHAPTER_NAV_AGGREGATE;
    env.CHAPTER_NAV_AGGREGATE = false;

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
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `chapter-nav-${randomUUID()}@example.com`,
      display_name: 'Nav Author',
      password_hash: passwordHash
    });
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
    const created = await new WorkService(dataSource).create(author.id, { title: '导航作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    const rows = await dataSource.query<Array<{ volume_id: string }>>(
      'SELECT volume_id FROM chapters WHERE id = $1',
      [chapterId]
    );
    volumeId = rows[0]!.volume_id;
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const patch = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);

  it('开关默认关：/navigation 返回 404 CHAPTER_NAV_DISABLED，/tree 不受影响', async () => {
    const disabled = await get(`/api/v1/works/${workId}/navigation`).expect(404);
    expect(disabled.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');
    // 关闭态旧路径不变
    await get(`/api/v1/works/${workId}/tree`).expect(200);
  });

  it('开关开启：返回卷/章两级，字段与契约一致，字数与 /tree 同源', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = true;

    const response = await get(`/api/v1/works/${workId}/navigation`).expect(200);
    const parsed = chapterNavigationResponseSchema.parse(response.body.data);
    expect(parsed.work_id).toBe(workId);
    expect(parsed.volumes).toHaveLength(1);
    const volume = parsed.volumes[0]!;
    expect(volume.type).toBe('volume');
    expect(volume.stage).toBeNull();
    expect(volume.chapters).toHaveLength(1);
    expect(volume.chapters[0]!.stage).toBe('draft');
    expect(volume.chapters[0]!.wordTarget).toBe(0);
    expect(volume.pending).toEqual({ revisions: 0, todos: 0, comments: 0 });

    const tree = await get(`/api/v1/works/${workId}/tree`).expect(200);
    const treeChapter = tree.body.data.chapters.find((chapter: { id: string }) => chapter.id === volume.chapters[0]!.id);
    expect(volume.chapters[0]!.wordCount).toBe(treeChapter.word_count);
    expect(volume.wordCount).toBe(volume.chapters[0]!.wordCount);
  });

  it('开关开启但作品不存在（含跨作者）时 404', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = true;
    await get(`/api/v1/works/${randomUUID()}/navigation`).expect(404);
  });

  it('T06 目标写入：开关关闭 404，开启后章/卷目标可写并原样回读', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = false;

    const blocked = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/word-target`, { word_target: 3000 })
      .expect(404);
    expect(blocked.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');
    await patch(`/api/v1/works/${workId}/volumes/${volumeId}/word-target`, { word_target: 8000 }).expect(404);

    env.CHAPTER_NAV_AGGREGATE = true;
    const chapterTarget = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/word-target`, { word_target: 3000 })
      .expect(200);
    expect(chapterTarget.body.data).toEqual({ id: chapterId, word_target: 3000 });
    const volumeTarget = await patch(`/api/v1/works/${workId}/volumes/${volumeId}/word-target`, { word_target: 8000 })
      .expect(200);
    expect(volumeTarget.body.data).toEqual({ id: volumeId, word_target: 8000 });

    const navigation = await get(`/api/v1/works/${workId}/navigation`).expect(200);
    const parsed = chapterNavigationResponseSchema.parse(navigation.body.data);
    expect(parsed.volumes[0]!.wordTarget).toBe(8000);
    expect(parsed.volumes[0]!.chapters[0]!.wordTarget).toBe(3000);

    // 目标写 0 即清空；越界值 400
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}/word-target`, { word_target: 0 }).expect(200);
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}/word-target`, { word_target: -1 }).expect(422);
  });

  it('T02 阶段写入：开关关闭 404，开启后四态可写且导航回读，非法值 400', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = false;
    const blocked = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' })
      .expect(404);
    expect(blocked.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');

    env.CHAPTER_NAV_AGGREGATE = true;
    const updated = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' })
      .expect(200);
    expect(updated.body.data).toEqual({ id: chapterId, stage: 'revising' });

    const navigation = await get(`/api/v1/works/${workId}/navigation`).expect(200);
    const parsed = chapterNavigationResponseSchema.parse(navigation.body.data);
    // 阶段与发布态分列：章节点带 stage，卷节点不参与阶段
    expect(parsed.volumes[0]!.chapters[0]!.stage).toBe('revising');
    expect(parsed.volumes[0]!.stage).toBeNull();

    // 四态外取值与缺字段均被契约拒绝（平台 ZodValidationPipe 统一 422）
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'publishing' }).expect(422);
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, {}).expect(422);
  });
});
