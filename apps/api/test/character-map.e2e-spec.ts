import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { vi } from 'vitest';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M4-T8 AI 建图 e2e（真实 PostgreSQL）：发起建图 → 入队 scope=character_map → 查询任务状态
describe('character map (real PostgreSQL)', () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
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

    const testModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    module = testModule;
    app = testModule.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = testModule.get(DataSource);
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
      email: `cmap-author-${randomUUID()}@example.com`,
      display_name: 'Map Author',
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
    workId = (await workService.create(authorId, { title: '建图作品', description: '' })).work.id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function createCharacter(name: string): Promise<string> {
    const { CharacterEntity } = await import('../src/database/character.entity');
    const repo = dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: name.toLowerCase(),
        identity: null,
        age: 20,
        gender: '男',
        personality: '',
        experience: '',
        country_region: null,
        faith: null,
        faction: null,
        race: null,
        occupation: null,
        age_band: 'young',
        attributes: [],
        avatar_asset_id: null,
        status: 'active',
        merged_into_id: null,
        archived_at: null,
        archived_by: null,
        origin: 'manual',
        version: 1
      })
    );
    return saved.id;
  }

  it('requires session for generate (401)', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/character-map/generate`)
      .expect(401);
  });

  it('发起建图：202 返回 scope=character_map 任务，查询可见', async () => {
    await createCharacter('甲');
    await createCharacter('乙');

    const accepted = await post(`/api/v1/works/${workId}/character-map/generate`).expect(202);
    const aiTaskId = accepted.body.data.aiTaskId as string;
    expect(aiTaskId).toBeTruthy();

    const fetched = await get(`/api/v1/works/${workId}/character-map/tasks/${aiTaskId}`).expect(200);
    expect(fetched.body.data.id).toBe(aiTaskId);
    expect(fetched.body.data.scope).toBe('character_map');
  });

  it('作品不存在 → 404', async () => {
    await post(`/api/v1/works/${randomUUID()}/character-map/generate`).expect(404);
  });

  it('重复发起同作品：返回同一任务（幂等）', async () => {
    await createCharacter('甲');
    await createCharacter('乙');
    const first = await post(`/api/v1/works/${workId}/character-map/generate`).expect(202);
    const second = await post(`/api/v1/works/${workId}/character-map/generate`).expect(202);
    expect(second.body.data.aiTaskId).toBe(first.body.data.aiTaskId);
  });

  it('P3 建图链路：cURL 条目解析写入 model_resolution=curl_openai_chat 快照', async () => {
    // 构造 cURL 模型条目（模板密文为非法值 → handler 解密 fail-open，不真实发请求）
    const { ModelEntity } = await import('../src/database/model.entity');
    const { ModelConnectionEntity } = await import('../src/database/model-connection.entity');
    const modelRepo = dataSource.getRepository(ModelEntity);
    const curlModel = await modelRepo.save(
      modelRepo.create({
        id: randomUUID(),
        author_id: authorId,
        name: 'cURL 建图模型',
        provider: 'openai',
        model_id: 'curl-map-model',
        status: 'active'
      })
    );
    const connRepo = dataSource.getRepository(ModelConnectionEntity);
    await connRepo.save(
      connRepo.create({
        id: randomUUID(),
        model_catalog_id: curlModel.id,
        connection_type: 'curl_openai_chat',
        template_ciphertext: 'invalid-ciphertext', // 解密失败 → fail-open 回落 env Provider
        key_version: 1,
        summary: {
          method: 'POST',
          host: 'api.example.com',
          path: '/chat/completions',
          headers: ['authorization', 'content-type'],
          body_fields: ['model', 'messages'],
          model: 'curl-map-model',
          auth: 'bearer',
          has_credential: true
        }
      })
    );
    // 绑定 cURL 条目到作品（work 级）
    await request(app.getHttpServer())
      .put('/api/v1/ai-model-bindings')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ scope: 'work', work_id: workId, model_catalog_id: curlModel.id })
      .expect(200);

    // 直调解析验证修复：cURL 条目应返回 connection_type=curl_openai_chat
    const { ModelResolutionService } = await import('../src/model/model-resolution.service');
    const resolution = module.get(ModelResolutionService);
    const direct = await resolution.resolveBuiltIn(authorId, workId, 'character_map');
    expect(direct.connection_type).toBe('curl_openai_chat');
    expect(direct.model_catalog_id).toBe(curlModel.id);

    await createCharacter('甲');
    await createCharacter('乙');
    const accepted = await post(`/api/v1/works/${workId}/character-map/generate`).expect(202);
    const aiTaskId = accepted.body.data.aiTaskId as string;
    expect(aiTaskId).toBeTruthy();

    // 手动驱动真实处理器执行（e2e 不启 BullMQ Worker），拦截 env Provider 避免真实请求
    const { AiTaskProcessor } = await import('../src/ai/ai-task.processor');
    const { CHARACTER_MAP_MODEL_PROVIDER } = await import('../src/character/character-map.model');
    const processor = module.get(AiTaskProcessor);
    const model = module.get<{ generateCharacterMap: (ctx: unknown) => Promise<unknown> }>(CHARACTER_MAP_MODEL_PROVIDER);
    const generateSpy = vi.spyOn(model, 'generateCharacterMap').mockResolvedValue({ relations: [] });
    // 防回归：resolver 构造器需显式 @Inject(ModelResolutionService)——esbuild 转译不生成
    // design:paramtypes，缺 @Inject 时 Nest 不解析依赖，resolution 为 undefined 导致解析静默空转。
    const { ModelExecutionResolver } = await import('../src/model/model-execution.resolver');
    const resolver = module.get(ModelExecutionResolver);
    expect(resolver.isEnabled()).toBe(true);
    expect((resolver as unknown as { resolution: unknown }).resolution).toBeTruthy();

    await processor.process({ data: { taskId: aiTaskId }, attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job<{
      taskId: string;
    }>);

    // 断言：P3 解析把 cURL 类型写入 input_summary.model_resolution 快照（早于 handler 解密）
    const stored = await dataSource.query(
      `SELECT status, work_id, scope, input_summary FROM ai_tasks WHERE id = $1`,
      [aiTaskId]
    );
    const taskRow = stored[0];
    const snapshot = (taskRow.input_summary as {
      model_resolution?: { connection_type?: string; model_catalog_id?: string };
    })?.model_resolution;
    expect(snapshot?.connection_type).toBe('curl_openai_chat');
    expect(snapshot?.model_catalog_id).toBe(curlModel.id);
    expect(generateSpy).toHaveBeenCalled(); // fail-open 回落 env Provider 被调用
    generateSpy.mockRestore();
  });
});
