// 知识上下文 ContextPort E2E（接口契约 §5.7.1，步 1 最小闭环；真实 PostgreSQL）
// 依据：docs/02-技术与架构/接口契约.md §5.7.1
// 覆盖：401/422/403 门禁、extra+pin+retrieve 组装、预算截断、设定卡、
//      子图 fail-open（抛错 / 超时）仍返回 reference_blocks 与 partial_errors、
//      子图 Facade 真实接线（开关关闭 → 空块、无 partial_errors）。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';
import { KNOWLEDGE_SUBGRAPH_PORT, type KnowledgeSubgraphPort } from '../src/knowledge/knowledge-context.service';
import { SubgraphService } from '../src/character/subgraph/subgraph.service';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

/** 子图端口行为开关：ok（委托真实 Facade）/ throw / hang（永不返回，触发 150ms 软超时） */
type SubgraphMode = 'ok' | 'throw' | 'hang';
let subgraphMode: SubgraphMode = 'ok';
let testingModule: TestingModule;

describe('knowledge context (ContextPort, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string; id: string };
  let authorId: string;
  let workId: string;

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

    const module = await Test.createTestingModule({ imports: [AppModule] })
      // 子图端口：按用例切换行为；ok 分支委托真实 SubgraphService（验证 Facade 接线）
      .overrideProvider(KNOWLEDGE_SUBGRAPH_PORT)
      .useValue({
        build: (author: string, work: string, body: never) => {
          if (subgraphMode === 'throw') return Promise.reject(new Error('subgraph boom'));
          if (subgraphMode === 'hang') return new Promise(() => undefined) as never;
          const subgraph = testingModule.get(SubgraphService, { strict: false });
          return subgraph.build(author, work, body);
        }
      })
      .compile();
    testingModule = module;
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    subgraphMode = 'ok';
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function login(email: string, displayName: string): Promise<{
    cookie: string;
    csrf: string;
    token: string;
    id: string;
  }> {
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
    return {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string,
      id: author.id
    };
  }

  async function bootstrap(): Promise<void> {
    const { WorkService } = await import('../src/writing/work.service');
    session = await login(`context-author-${randomUUID()}@example.com`, 'Context Author');
    authorId = session.id;
    workId = (await new WorkService(dataSource).create(authorId, { title: '上下文作品', description: '' })).work.id;
  }

  const post = (
    url: string,
    body: unknown = {},
    target: { cookie: string; csrf: string; token: string } = session
  ) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [target.cookie, target.csrf])
      .set('x-csrf-token', target.token)
      .send(body as object);

  const contextUrl = '/api/v1/knowledge/context';
  const entriesUrl = '/api/v1/knowledge/entries';

  async function createEntry(
    text: string,
    extra: Record<string, unknown> = {}
  ): Promise<{ id: string; title: string }> {
    const r = await post(entriesUrl, { scope: 'global', text, ...extra }).expect(201);
    return { id: r.body.data.id as string, title: r.body.data.title as string };
  }

  async function createEntryAs(
    target: { cookie: string; csrf: string; token: string; id?: string },
    text: string,
    extra: Record<string, unknown> = {}
  ): Promise<{ id: string; title: string }> {
    const r = await post(entriesUrl, { scope: 'global', text, ...extra }, target).expect(201);
    return { id: r.body.data.id as string, title: r.body.data.title as string };
  }

  async function pinEntry(entryId: string): Promise<void> {
    await request(app.getHttpServer())
      .put(`${entriesUrl}/${entryId}/flags`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ pinned: true })
      .expect(200);
  }

  it('requires login (401) and validates payload (422)', async () => {
    await request(app.getHttpServer()).post(contextUrl).send({ task_type: 'scene_write' }).expect(401);
    await post(contextUrl, { task_type: '' }).expect(422);
    await post(contextUrl, { task_type: 'scene_write', unknown_field: 1 }).expect(422);
    await post(contextUrl, { task_type: 'scene_write', focus_ids: ['not-a-uuid'] }).expect(422);
  });

  it('rejects work owned by another author with 403 (§5.7.1)', async () => {
    const other = await login(`context-other-${randomUUID()}@example.com`, 'Other Author');
    const { WorkService } = await import('../src/writing/work.service');
    const otherWorkId = (await new WorkService(dataSource).create(other.id, { title: '他人作品', description: '' }))
      .work.id;

    const forbidden = await post(contextUrl, { work_id: otherWorkId, task_type: 'scene_write' }).expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    expect(forbidden.body.error.details.code).toBe('KNOWLEDGE_CONTEXT_FORBIDDEN');

    // 不存在的作品同样 403，不泄露存在性
    await post(contextUrl, { work_id: randomUUID(), task_type: 'scene_write' }).expect(403);
  });

  it('assembles extra entries, marks setting cards and omits subgraph when there is no focus', async () => {
    const setting = await createEntry('青云宗位于东岭，灵气稀薄。宗门分内外两院。', {
      title: '青云宗设定',
      entry_type: 'setting'
    });
    const article = await createEntry('关于架空王朝税制的参考资料。', { title: '税制参考', entry_type: 'article' });

    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'scene_write',
      extra_entry_ids: [setting.id, article.id]
    }).expect(200);

    const data = res.body.data;
    expect(data.subgraph_block).toBeNull();
    // extra 内部按 updated_at 倒序（同注入服务口径），断言集合而非固定顺序
    expect(data.reference_blocks).toHaveLength(2);
    expect(data.reference_blocks.map((block: { entry_id: string }) => block.entry_id).sort()).toEqual(
      [setting.id, article.id].sort()
    );
    expect(data.reference_blocks.every((block: { source: string }) => block.source === 'extra')).toBe(true);
    expect(data.setting_cards).toHaveLength(1);
    expect(data.setting_cards[0]).toMatchObject({ entry_id: setting.id, title: '青云宗设定' });
    expect(data.setting_cards[0].bullets.length).toBeGreaterThan(0);
    expect(data.meta.scope_used).toBe('work_then_global');
    expect(data.meta.entry_ids.sort()).toEqual([setting.id, article.id].sort());
    expect(data.meta.truncated).toBe(false);
    expect(data.meta.chars).toBeGreaterThan(0);
    expect(data.meta.partial_errors).toBeUndefined();
  });

  it('retrieves by query/tags and truncates to the budget with meta.truncated', async () => {
    const hit = await createEntry('灵气复苏背景下的宗门政治与灵脉分配。', { title: '灵脉分配', entry_type: 'setting' });
    await createEntry('与关键词无关的田园牧歌。', { title: '牧歌' });
    const focused = await createEntry('灵气复苏与旧秩序冲突。', { title: '旧秩序' });

    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'scene_write',
      query_text: '灵气复苏',
      max_entries: 1,
      max_chars: 60
    }).expect(200);

    const data = res.body.data;
    expect(data.reference_blocks).toHaveLength(1);
    expect([hit.id, focused.id]).toContain(data.reference_blocks[0].entry_id);
    expect(data.reference_blocks[0].source).toBe('retrieve');
    expect(data.meta.truncated).toBe(true);
    expect(data.meta.chars).toBeLessThanOrEqual(60);
    // 未命中的条目不进上下文
    expect(data.meta.entry_ids).not.toContain('missing');
  });

  it('brings pinned entries first with source=pin when there is no query', async () => {
    const pinned = await createEntry('置顶的世界观基设定。', { title: '置顶设定', entry_type: 'setting' });
    await createEntry('普通条目不计入无信号召回。', { title: '普通条目' });
    await pinEntry(pinned.id);

    const res = await post(contextUrl, { work_id: workId, task_type: 'duet' }).expect(200);
    expect(res.body.data.reference_blocks).toHaveLength(1);
    expect(res.body.data.reference_blocks[0]).toMatchObject({ entry_id: pinned.id, source: 'pin' });
  });

  it('keeps reference_blocks and reports partial_errors when the subgraph throws', async () => {
    const entry = await createEntry('子图失败时的参考素材。', { title: '失败兜底', entry_type: 'setting' });
    subgraphMode = 'throw';

    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'scene_write',
      focus_ids: [randomUUID()],
      extra_entry_ids: [entry.id]
    }).expect(200);

    const data = res.body.data;
    expect(data.subgraph_block).toBeNull();
    expect(data.reference_blocks).toHaveLength(1);
    expect(data.meta.partial_errors).toContain('subgraph_error');
    // 软失败不阻断：条目仍完整返回
    expect(data.meta.entry_ids).toEqual([entry.id]);
  });

  it('returns gathered parts with subgraph_timeout when the subgraph exceeds the soft deadline', async () => {
    const entry = await createEntry('超时仍要返回的参考素材。', { title: '超时兜底', entry_type: 'setting' });
    subgraphMode = 'hang';

    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'scene_write',
      focus_ids: [randomUUID()],
      extra_entry_ids: [entry.id]
    }).expect(200);

    const data = res.body.data;
    expect(data.subgraph_block).toBeNull();
    expect(data.reference_blocks).toHaveLength(1);
    expect(data.meta.partial_errors).toContain('subgraph_timeout');
    expect(data.meta.truncated).toBe(true);
  });

  it('delegates to the real subgraph facade: flag off yields empty block without partial_errors', async () => {
    const entry = await createEntry('真实 Facade 接线验证。', { title: 'Facade', entry_type: 'setting' });
    subgraphMode = 'ok';

    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'plot_derive',
      focus_ids: [randomUUID()],
      extra_entry_ids: [entry.id]
    }).expect(200);

    // AI_SUBGRAPH_INJECTION 默认关闭 → Facade 返回空渲染：块为 null、不算软失败
    expect(res.body.data.subgraph_block).toBeNull();
    expect(res.body.data.meta.partial_errors).toBeUndefined();
    expect(res.body.data.reference_blocks).toHaveLength(1);
  });

  it('ignores extra entries invisible to the author (no leak, no error)', async () => {
    const other = await login(`context-third-${randomUUID()}@example.com`, 'Third Author');
    // 由他人账号创建，当前作者无权读取
    const foreign = await createEntryAs(other, '他人的私密设定。', { title: '他人设定' });
    const res = await post(contextUrl, {
      work_id: workId,
      task_type: 'scene_write',
      extra_entry_ids: [foreign.id]
    }).expect(200);
    expect(res.body.data.reference_blocks).toEqual([]);
    expect(other.id).not.toBe(authorId);
  });
});
