import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const hex32 = /^[0-9a-f]{32}$/;

// RA-1 T04 人设压缩卡 API e2e（真实 PostgreSQL）
// 真源：docs/02-技术与架构/角色人设压缩卡技术方案.md §4.1/§4.4、任务规划 T04（G3）
describe('character profile card API (RA-1 T04, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let otherWorkId: string;
  let characterId: string;
  let secondCharacterId: string;
  let foreignCharacterId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlag = env.CHARACTER_PROFILE_CARD;
    env.CHARACTER_PROFILE_CARD = true;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);

    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_PROFILE_CARD = originalFlag;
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
      email: `profile-card-${randomUUID()}@example.com`,
      display_name: 'Profile Card Author',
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

    const workService = new WorkService(dataSource);
    workId = (await workService.create(author.id, { title: '角色卡作品', description: '' })).work.id;
    otherWorkId = (await workService.create(author.id, { title: '另一部作品', description: '' })).work.id;

    characterId = await createCharacter(workId, { name: '林砚', identity: '剑修' });
    secondCharacterId = await createCharacter(workId, { name: '陈母', identity: '' });
    foreignCharacterId = await createCharacter(otherWorkId, { name: '外来者', identity: '过客' });
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  async function createCharacter(work: string, body: Record<string, unknown>): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/works/${work}/characters`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body)
      .expect(201);
    return response.body.data.id as string;
  }

  const cardUrl = (character: string) => `/api/v1/works/${workId}/characters/${character}/profile-card`;

  it('GET single card builds and caches the same version', async () => {
    const first = await get(cardUrl(characterId)).expect(200);
    const card = first.body.data;
    expect(card.character_id).toBe(characterId);
    expect(card.variant).toBe('normal');
    expect(card.card_version).toMatch(hex32);
    expect(card.content).toContain('林砚');
    expect(card.content).toContain('剑修');
    expect(card.length).toBeLessThanOrEqual(120);
    expect(card.fallback).toBe(false);
    expect(card.meta.template_version).toBe('ra1-v1');
    expect(card.profile_source.mode).toBeTruthy();
    expect(typeof card.generated_at).toBe('string');

    // 第二次读取命中同一行（懒生成已写表）
    const second = await get(`${cardUrl(characterId)}?variant=normal`).expect(200);
    expect(second.body.data.card_version).toBe(card.card_version);
    expect(second.body.data.id).toBe(card.id);
  });

  it('GET single card returns 404 for cross-work character', async () => {
    await get(cardUrl(foreignCharacterId)).expect(404);
    await get(`/api/v1/works/${otherWorkId}/characters/${characterId}/profile-card`).expect(404);
  });

  it('GET batch returns cards keyed by character_id with missing marked', async () => {
    const res = await get(
      `/api/v1/works/${workId}/character-cards?ids=${characterId},${secondCharacterId},${foreignCharacterId}`
    ).expect(200);
    const { cards, missing } = res.body.data;
    expect(Object.keys(cards)).toHaveLength(2);
    expect(cards[characterId].content).toContain('林砚');
    expect(cards[secondCharacterId].content).toContain('陈母');
    expect(cards[secondCharacterId].content.length).toBeLessThanOrEqual(120);
    expect(missing).toContain(foreignCharacterId);
    expect(missing).not.toContain(characterId);
  });

  it('GET batch rejects more than 50 ids', async () => {
    const ids = Array.from({ length: 51 }, () => characterId).join(',');
    await get(`/api/v1/works/${workId}/character-cards?ids=${ids}`).expect(422);
  });

  it('rejects unknown variant', async () => {
    await get(`${cardUrl(characterId)}?variant=boss`).expect(422);
    await get(`/api/v1/works/${workId}/character-cards?ids=${characterId}&variant=boss`).expect(422);
  });

  it('POST rebuild is idempotent for same input', async () => {
    const before = await get(cardUrl(characterId)).expect(200);
    const rebuilt = await post(`${cardUrl(characterId)}/rebuild`).expect(200);
    expect(rebuilt.body.data.card_version).toBe(before.body.data.card_version);
    expect(rebuilt.body.data.id).toBe(before.body.data.id);
    expect(rebuilt.body.data.fallback).toBe(false);
  });

  it('GET preview returns card with field sources', async () => {
    const res = await get(`${cardUrl(characterId)}/preview?variant=focus`).expect(200);
    expect(res.body.data.preview).toBe(true);
    expect(res.body.data.card.variant).toBe('focus');
    expect(res.body.data.card.content).toContain('林砚');
    expect(res.body.data.card.meta.fields_used.length).toBeGreaterThan(0);
  });

  it('returns 503 when CHARACTER_PROFILE_CARD is disabled', async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_PROFILE_CARD = false;
    try {
      await get(cardUrl(characterId)).expect(503);
      await get(`/api/v1/works/${workId}/character-cards?ids=${characterId}`).expect(503);
      await post(`${cardUrl(characterId)}/rebuild`).expect(503);
      await get(`${cardUrl(characterId)}/preview`).expect(503);
    } finally {
      env.CHARACTER_PROFILE_CARD = true;
    }
  });
});
