import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-4 T07 章节 cast 投影 e2e（真实 PostgreSQL）
// 真源：技术方案 §3.3/§3.4、任务规划 T07、门禁 G3
// 覆盖：未登录 401；跨作品 404；空 cast；按 confidence 倒序 + 姓名稳定排序；
// 软失效（章节删除前调用 invalidateChapterAppearances）后 cast 不再出现该角色。
describe('chapter cast projection (RA-4 T07, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let otherWorkId: string;
  let otherChapterId: string;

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
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `cast-${randomUUID()}@example.com`,
      display_name: 'Cast Author',
      password_hash: passwordHash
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

    const workService = new WorkService(dataSource);
    const created = await workService.create(authorId, { title: '卡司作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    const second = await workService.create(authorId, { title: '另一作品', description: '' });
    otherWorkId = second.work.id;
    otherChapterId = second.first_chapter_id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  const castUrl = (targetWorkId: string, targetChapterId: string) =>
    `/api/v1/works/${targetWorkId}/chapters/${targetChapterId}/cast`;

  async function createCharacter(name: string, targetWorkId = workId): Promise<string> {
    const { CharacterEntity } = await import('../src/database/character.entity');
    const repo = dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: targetWorkId,
        name,
        name_key: name,
        personality: '',
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );
    return saved.id;
  }

  async function recordAppearance(
    targetWorkId: string,
    targetChapterId: string,
    characterId: string,
    source: 'manual' | 'roleMark' | 'anchor',
    confidence: number
  ): Promise<void> {
    const { CharacterAppearanceService } = await import(
      '../src/character/character-appearance.service'
    );
    await new CharacterAppearanceService(dataSource).recordAppearance(
      authorId,
      targetWorkId,
      targetChapterId,
      { character_id: characterId, source, confidence }
    );
  }

  it('rejects unauthenticated cast requests with 401', async () => {
    await request(app.getHttpServer()).get(castUrl(workId, chapterId)).expect(401);
  });

  it('returns an empty cast for a chapter without appearances', async () => {
    const response = await get(castUrl(workId, chapterId)).expect(200);
    expect(response.body.data.chapter_id).toBe(chapterId);
    expect(response.body.data.entries).toEqual([]);
  });

  it('projects cast ordered by confidence desc then name asc', async () => {
    const lowA = await createCharacter('阿乙');
    const lowB = await createCharacter('阿甲');
    const high = await createCharacter('丙');

    await recordAppearance(workId, chapterId, lowA, 'roleMark', 0.5);
    await recordAppearance(workId, chapterId, lowB, 'roleMark', 0.5);
    await recordAppearance(workId, chapterId, high, 'anchor', 0.9);

    const response = await get(castUrl(workId, chapterId)).expect(200);
    const entries = response.body.data.entries as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.name)).toEqual(['丙', '阿甲', '阿乙']);
    expect(entries.map((entry) => entry.source)).toEqual(['anchor', 'roleMark', 'roleMark']);
    expect(entries[0]!.confidence).toBe(0.9);
  });

  it('hides invalidated appearances after chapter deletion', async () => {
    const characterId = await createCharacter('林砚');
    await recordAppearance(workId, chapterId, characterId, 'manual', 1);

    const before = await get(castUrl(workId, chapterId)).expect(200);
    expect(before.body.data.entries).toHaveLength(1);

    // 章节删除前软失效（当前无章节删除端点，由删除流程调用该服务方法）
    const { CharacterAppearanceService } = await import(
      '../src/character/character-appearance.service'
    );
    const affected = await new CharacterAppearanceService(dataSource).invalidateChapterAppearances(
      workId,
      chapterId
    );
    expect(affected).toBe(1);

    const after = await get(castUrl(workId, chapterId)).expect(200);
    expect(after.body.data.entries).toEqual([]);
  });

  it('returns 404 for chapters of another work', async () => {
    await get(castUrl(workId, otherChapterId)).expect(404);
    await get(castUrl(otherWorkId, chapterId)).expect(404);
  });
});
