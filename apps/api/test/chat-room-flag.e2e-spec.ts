import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// 剧情 T1.3 聊天室服务端门禁（真实 PostgreSQL）
// 口径（剧情规格闭环规划方案 T1.3 / F-06，D-1=A 开关成对）：PLOT_CHAT_ROOM 默认关，关闭时 chat-rooms 七端点
// （房间 CRUD 4 + step + continue + SSE）一律 404 CHAT_ROOM_DISABLED 且零房间行；开启后房间 CRUD / step / continue 可用；
// 运行态行（RUNTIME_FLAGS_ENABLED）可按作品覆盖 env；既有剧情树与 sync-room 读写不受门禁影响。
// SSE 开启态是长连接，不用 supertest 挂起等待，只验证关闭态 404。

describe('chat-room server gate (剧情 T1.3, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string; authorId: string };
  let workId: string;
  let originalFlag: boolean;
  let originalEnabled: boolean;
  let originalOwners: string[];

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_CHAT_ROOM;
    originalEnabled = env.RUNTIME_FLAGS_ENABLED;
    originalOwners = [...env.RUNTIME_FLAGS_OWNER_IDS];
    env.PLOT_CHAT_ROOM = false;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CHAT_ROOM = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CHAT_ROOM = originalFlag;
    env.RUNTIME_FLAGS_ENABLED = originalEnabled;
    env.RUNTIME_FLAGS_OWNER_IDS = originalOwners;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `chat-room-gate-e2e-${randomUUID()}@example.com`,
      display_name: 'Chat Room Gate Author',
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
      token: login.body.data.csrf_token as string,
      authorId: author.id as string
    };

    const work = await post('/api/v1/works', { title: '聊天室门禁作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const put = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const del = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const roomUrl = (targetWorkId: string = workId) => `/api/v1/works/${targetWorkId}/chat-rooms`;
  const treeUrl = () => `/api/v1/works/${workId}/plot-tree`;
  const roomBody = () => ({ name: '门禁房', room_key: `gate-${randomUUID()}`, roles: [], random_seed: 42 });

  const roomCount = async (targetWorkId: string = workId): Promise<number> => {
    const rows = (await dataSource.query('SELECT count(*)::int AS n FROM chat_rooms WHERE work_id = $1', [
      targetWorkId
    ])) as Array<{ n: number | string }>;
    return Number(rows[0]?.n ?? 0);
  };

  /** 门禁关闭口径：HTTP 404 + 业务码 CHAT_ROOM_DISABLED（与资源不存在同状态码，不泄露存在性） */
  async function expectDisabled(call: request.Test): Promise<void> {
    const res = await call;
    expect(res.status).toBe(404);
    expect(res.body.error.details.code).toBe('CHAT_ROOM_DISABLED');
  }

  it('关闭态：七端点一律 404 CHAT_ROOM_DISABLED，零房间行，剧情树读写不受影响', async () => {
    const roomId = randomUUID();
    await expectDisabled(post(roomUrl(), roomBody()));
    await expectDisabled(get(roomUrl()));
    await expectDisabled(get(`${roomUrl()}/${roomId}`));
    await expectDisabled(del(`${roomUrl()}/${roomId}`));
    await expectDisabled(post(`${roomUrl()}/${roomId}/step`, { context_node_ids: [] }));
    await expectDisabled(post(`${roomUrl()}/${roomId}/continue`, {}));
    await expectDisabled(get(`${roomUrl()}/${roomId}/events`));
    expect(await roomCount()).toBe(0);

    // 门禁只挡 chat-rooms：既有剧情树读写口径不变
    await post(treeUrl(), { title: '主线' }).expect(201);
    const node = await post(`${treeUrl()}/nodes`, {
      title: '初遇',
      content: '主角在旅馆初遇线人',
      position: { x: 0, y: 0 }
    }).expect(201);
    const tree = await get(treeUrl()).expect(200);
    expect(tree.body.data.nodes.map((n: { id: string }) => n.id)).toEqual([node.body.data.node.id]);
  });

  it('开启态：房间 CRUD / step / continue 可用；再次关闭后回落 404，数据保留且 sync-room 不受门禁影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CHAT_ROOM = true;

    const created = await post(roomUrl(), roomBody()).expect(200);
    const roomId = created.body.data.room.id as string;
    const listed = await get(roomUrl()).expect(200);
    expect(listed.body.data.total).toBe(1);
    expect(listed.body.data.rooms.map((r: { id: string }) => r.id)).toEqual([roomId]);
    await get(`${roomUrl()}/${roomId}`).expect(200);

    // 测试环境固定 Mock Provider：一步一断，step 后 paused，continue 续跑
    await post(`${roomUrl()}/${roomId}/step`, { prompt: '开始推衍' }).expect(200);
    expect((await get(`${roomUrl()}/${roomId}`).expect(200)).body.data.room.status).toBe('paused');
    await post(`${roomUrl()}/${roomId}/continue`, { prompt: '继续推衍' }).expect(200);
    expect(await roomCount()).toBe(1);

    // 再次关闭：入口 404，但房间数据保留；既有 sync-room pull 不受门禁影响（回写条数 = 房间 history 步数）
    env.PLOT_CHAT_ROOM = false;
    await expectDisabled(get(`${roomUrl()}/${roomId}`));
    await post(treeUrl(), { title: '主线' }).expect(201);
    const [{ ChatRoomEntity }] = await Promise.all([import('../src/database/chat-room.entity')]);
    const stored = await dataSource.getRepository(ChatRoomEntity).findOneByOrFail({ id: roomId });
    const historyLength = (stored.history as unknown[]).length;
    expect(historyLength).toBeGreaterThan(0);
    const pulled = await post(`${treeUrl()}/sync-room/${roomId}`, { action: 'pull' }).expect(200);
    expect(pulled.body.data.added).toBe(historyLength);
    expect((await get(treeUrl()).expect(200)).body.data.nodes).toHaveLength(historyLength);
  });

  it('运行态覆盖：RUNTIME_FLAGS_ENABLED 下按作品 PUT 开启行不重启生效，吊销后回落 404', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CHAT_ROOM = false;
    env.RUNTIME_FLAGS_ENABLED = true;
    env.RUNTIME_FLAGS_OWNER_IDS = [session.authorId];
    try {
      await expectDisabled(post(roomUrl(), roomBody()));

      const created = await put('/api/v1/runtime-flags', {
        flag_key: 'PLOT_CHAT_ROOM',
        scope_type: 'work',
        scope_id: workId,
        enabled: true,
        reason: '剧情 T1.3 试点开启聊天室'
      }).expect(200);
      const row = created.body.data.row;
      expect(row).toMatchObject({
        flag_key: 'PLOT_CHAT_ROOM',
        scope_type: 'work',
        scope_id: workId,
        enabled: true,
        status: 'active'
      });

      const room = await post(roomUrl(), roomBody()).expect(200);
      expect(room.body.data.room.id).toBeTruthy();

      // 按作品灰度：另一部作品不受该行影响，仍按 env 关闭
      const other = await post('/api/v1/works', { title: '另一部作品', description: '' }).expect(201);
      const otherWorkId = other.body.data.work.id as string;
      await expectDisabled(post(roomUrl(otherWorkId), roomBody()));
      expect(await roomCount(otherWorkId)).toBe(0);

      const revoked = await del(`/api/v1/runtime-flags/${row.id}`, { reason: '剧情 T1.3 回滚' }).expect(200);
      expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });
      await expectDisabled(get(`${roomUrl()}/${room.body.data.room.id}`));
    } finally {
      env.RUNTIME_FLAGS_ENABLED = originalEnabled;
      env.RUNTIME_FLAGS_OWNER_IDS = originalOwners;
    }
  });
});
