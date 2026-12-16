// W19 工作台六项灰度矩阵（真实 PostgreSQL）
// 口径（工作台强化设计 §四 §七）：CHAPTER_STAGE_PIPELINE / WORKBENCH_IMPORT 默认全关；
// 关闭态端点统一 404（details.code 为开关错误码），任一开启不影响另一个；既有章节树与重命名不变。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const SWITCHES = ['CHAPTER_STAGE_PIPELINE', 'WORKBENCH_IMPORT'] as const;
type SwitchKey = (typeof SWITCHES)[number];

describe('workbench switches (W19, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    for (const key of SWITCHES) env[key] = false;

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
    for (const key of SWITCHES) env[key] = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    for (const key of SWITCHES) env[key] = false;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `workbench-${randomUUID()}@example.com`,
      display_name: 'Workbench Author',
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

    const work = await post('/api/v1/works', { title: '工作台作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const patch = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const importBody = {
    dry_run: false,
    volumes: [{ title: '第一卷', chapters: [{ title: '导入章', markdown: '# 标题\n\n正文。' }] }]
  };

  const endpoints: Array<{ key: SwitchKey; code: string; call: () => request.Test }> = [
    {
      key: 'CHAPTER_STAGE_PIPELINE',
      code: 'CHAPTER_STAGE_PIPELINE_DISABLED',
      call: () => patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' })
    },
    {
      key: 'WORKBENCH_IMPORT',
      code: 'WORKBENCH_IMPORT_DISABLED',
      call: () => post(`/api/v1/works/${workId}/import/markdown`, importBody)
    }
  ];

  it('两开关全关：端点 404 且给出开关错误码，既有章节树与重命名正常', async () => {
    for (const endpoint of endpoints) {
      const response = await endpoint.call().expect(404);
      expect(response.body.error.details?.code).toBe(endpoint.code);
    }
    await get(`/api/v1/works/${workId}/tree`).expect(200);
    const renamed = await patch(`/api/v1/works/${workId}/chapters/${chapterId}`, { title: '改名' }).expect(200);
    expect(renamed.body.data.title).toBe('改名');
  });

  it('逐个开启：仅该开关端点可用，另一个保持 404', async () => {
    const { env } = await import('../src/config/env');
    for (const target of SWITCHES) {
      env[target] = true;
      try {
        for (const endpoint of endpoints) {
          const response = await endpoint.call();
          if (endpoint.key === target) expect(response.status).toBe(200);
          else {
            expect(response.status).toBe(404);
            expect(response.body.error.details?.code).toBe(endpoint.code);
          }
        }
      } finally {
        env[target] = false;
      }
    }
  });

  it('阶段流水线开启：合法流转通过、非法流转 409、元信息写入同受约束', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_STAGE_PIPELINE = true;
    const revised = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' }).expect(200);
    expect(revised.body.data).toMatchObject({ stage: 'revising', previous_stage: 'draft', reverted: false });

    const illegal = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'published' }).expect(409);
    expect(illegal.body.error.details?.code).toBe('ILLEGAL_STAGE_TRANSITION');

    // 元信息端点（W21，导航聚合开关另开）在流水线开启时同样拒绝跳级
    env.CHAPTER_NAV_AGGREGATE = true;
    try {
      const metaIllegal = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/meta`, { stage: 'published' }).expect(409);
      expect(metaIllegal.body.error.details?.code).toBe('ILLEGAL_STAGE_TRANSITION');
      const metaOk = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/meta`, { word_target: 1000 }).expect(200);
      expect(metaOk.body.data.stage_updated_at).not.toBeNull();
    } finally {
      env.CHAPTER_NAV_AGGREGATE = false;
    }
  });

  it('导入开关开启：先预览后导入，卷章落库且可被章节树读取', async () => {
    const { env } = await import('../src/config/env');
    env.WORKBENCH_IMPORT = true;
    const preview = await post(`/api/v1/works/${workId}/import/markdown`, { ...importBody, dry_run: true }).expect(200);
    expect(preview.body.data.preview).toMatchObject({ volume_count: 1, chapter_count: 1 });
    expect(preview.body.data.created_chapter_ids).toEqual([]);

    const imported = await post(`/api/v1/works/${workId}/import/markdown`, importBody).expect(200);
    expect(imported.body.data.created_chapters).toHaveLength(1);
    const tree = await get(`/api/v1/works/${workId}/tree`).expect(200);
    expect(tree.body.data.chapters.map((chapter: { title: string }) => chapter.title)).toContain('导入章');
  });
});
