import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';
import type { CollabWritebackPort, WritebackRecord, WritebackRecordInput } from '../src/collab/collab-writeback.port';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-0 T07 · F11 写回/撤销 e2e（真实 PostgreSQL）
// 补齐任务规划 T07 风险项「F11 缺 e2e」（T05 只有 service 单测），覆盖技术方案 §9.2 验收：
//   a) detached 写回 → applied_mode='detached' 改现有列；HTTP 撤销按列兜底恢复 before_value（R0-9 撤销路径）
//   b) linked（CHARACTER_PROFILE_LINKING=true）写回 → applied_mode='overrides' 只写 profile_overrides
//      不动现有列（R0-3 单写入方）；撤销后覆盖键移除、读取回落全局
//   c) 模式切换：同角色先 detached 写回、后链接为 linked 再写回，两张写回单 applied_mode 各自正确；
//      applied_mode=null 的历史行撤销按 detached 兜底（1762200000000 前存量行不回填）
//   d) GET writebacks 列表返回写回单与字段状态
// 造数说明：写回走 CollabWritebackPort.applyWriteback（与 handler 同一服务层，
// 事务内执行；不走 FastGPT/channel 外部依赖），撤销走 HTTP 端点（cookie + x-csrf-token）。
// 运行（需先 pnpm --filter @storyforge/api test:prepare；CI 占用测试库 storyforge_test 时禁止运行）：
//   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test'
//   $env:REDIS_URL='redis://127.0.0.1:6380'; $env:NODE_ENV='test'
//   pnpm --filter @storyforge/api exec vitest run test/collab-writeback.e2e-spec.ts
describe('collab writeback & revert (RA-0 T07 F11, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalFlag: boolean;
  let envModule: (typeof import('../src/config/env'))['env'];
  let writebackPort: CollabWritebackPort;

  beforeAll(async () => {
    const { env } = await import('../src/config/env');
    envModule = env;
    // 单进程共享 env 模块：记录原值，afterEach 恢复，避免泄漏到其他测试文件
    originalFlag = env.CHARACTER_PROFILE_LINKING;

    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/app.setup');
    const { createDataSource } = await import('../src/database/data-source');
    const { COLLAB_WRITEBACK_PORT } = await import('../src/collab/collab-writeback.port');

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
    writebackPort = app.get<CollabWritebackPort>(COLLAB_WRITEBACK_PORT);
  }, 120_000); // 冷启动 + 高负载下 compile/init 可能超过默认 30s hook 超时

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterEach(() => {
    // 开关切换必须恢复原值（照抄 character-profile-linking e2e 的做法）
    envModule.CHARACTER_PROFILE_LINKING = originalFlag;
  });

  afterAll(async () => {
    await app?.close();
    if (migrationDataSource) await destroyTestDatabase(migrationDataSource);
  }, 120_000);

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `collab-writeback-${randomUUID()}@example.com`,
      display_name: 'Writeback Author',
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
    workId = (await workService.create(authorId, { title: 'F11 写回作品', description: '' })).work.id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const workUrl = () => `/api/v1/works/${workId}`;
  const charactersUrl = () => `${workUrl()}/characters`;
  const writebacksUrl = () => `${workUrl()}/role-profile/writebacks`;
  const revertUrl = (writebackId: string, fieldKey: string) =>
    `${writebacksUrl()}/${writebackId}/fields/${fieldKey}/revert`;

  async function createCharacter(name: string, body: Record<string, unknown> = {}): Promise<string> {
    const response = await post(charactersUrl(), { name, ...body }).expect(201);
    return response.body.data.id as string;
  }

  async function createGlobalEntry(structured: Record<string, unknown>, title: string): Promise<string> {
    const repo = dataSource.getRepository(
      (await import('../src/database/knowledge-entry.entity')).KnowledgeEntryEntity
    );
    const entry = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        title,
        title_key: randomUUID(),
        original_text: '原始素材',
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        search_text: '',
        structured,
        structure_status: 'ready',
        deleted_at: null,
        origin: 'manual',
        version: 1
      })
    );
    return entry.id;
  }

  async function linkCharacter(characterId: string, sourceEntryId: string): Promise<void> {
    const repo = dataSource.getRepository(
      (await import('../src/database/character.entity')).CharacterEntity
    );
    // QueryDeepPartialEntity 不接受 Record<string, unknown> 列值：改用读取-赋值-save
    const character = await repo.findOneByOrFail({ id: characterId });
    character.profile_mode = 'linked';
    character.source_character_id = sourceEntryId;
    character.profile_overrides = {};
    character.profile_linked_at = new Date();
    await repo.save(character);
  }

  async function getRow(characterId: string) {
    const repo = dataSource.getRepository(
      (await import('../src/database/character.entity')).CharacterEntity
    );
    return repo.findOneByOrFail({ id: characterId });
  }

  async function getWriteback(writebackId: string) {
    const repo = dataSource.getRepository(
      (await import('../src/database/role-profile-writeback.entity')).RoleProfileWritebackEntity
    );
    return repo.findOneByOrFail({ id: writebackId });
  }

  async function getWritebackField(writebackId: string, fieldKey: string) {
    const repo = dataSource.getRepository(
      (await import('../src/database/role-profile-writeback-field.entity')).RoleProfileWritebackFieldEntity
    );
    return repo.findOneByOrFail({ writeback_id: writebackId, field_key: fieldKey });
  }

  /** 启用写回：ai_agents + collab_settings（PK=work_id，test_character_id 指向目标角色） */
  async function seedCollab(characterId: string): Promise<void> {
    const [{ AgentEntity }, { CollabSettingEntity }] = await Promise.all([
      import('../src/database/agent.entity'),
      import('../src/database/collab-setting.entity')
    ]);
    const agentRepo = dataSource.getRepository(AgentEntity);
    const agent = await agentRepo.save(
      agentRepo.create({
        // ai_agents.id 无 DB 默认值（M3b 迁移 id uuid PRIMARY KEY），直插必须显式生成
        id: randomUUID(),
        author_id: authorId,
        name: '写回测试 Agent',
        platform: 'flowise',
        model_id: 'mock-model'
      })
    );
    const settingRepo = dataSource.getRepository(CollabSettingEntity);
    await settingRepo.save(
      settingRepo.create({
        work_id: workId,
        test_character_id: characterId,
        agent_id: agent.id,
        enabled: true,
        whitelist_fields: ['identity', 'personality', 'experience']
      })
    );
  }

  /** 每张写回单对应一条 ai_tasks 行（task_id 幂等键） */
  async function seedTask(): Promise<string> {
    const repo = dataSource.getRepository((await import('../src/database/ai-task.entity')).AiTaskEntity);
    const task = await repo.save(
      repo.create({
        // ai_tasks.id 同样无 DB 默认值，直插必须显式生成
        id: randomUUID(),
        idempotency_key: randomUUID(),
        work_id: workId,
        chapter_id: null,
        scope: 'role_profile',
        channel: 'flowise',
        tool: 'role_profile',
        agent_id: null,
        input_summary: {},
        base_version: 0,
        status: 'succeeded',
        created_by: authorId
      })
    );
    return task.id;
  }

  /** 服务级造写回单：与 handler 同一 applyWriteback（事务内），跳过 FastGPT/channel 外部依赖 */
  async function applyWritebackDirect(
    taskId: string,
    characterId: string,
    fields: WritebackRecordInput['fields']
  ): Promise<WritebackRecord> {
    const input: WritebackRecordInput = {
      taskId,
      workId,
      characterId,
      channel: 'flowise',
      appliedBy: authorId,
      fields,
      citations: [],
      resultText: 'AI 生成的角色资料草稿'
    };
    return dataSource.transaction((manager) => writebackPort.applyWriteback(manager, input));
  }

  describe('a) detached 写回与 HTTP 撤销（R0-9 撤销路径）', () => {
    it('detached 写回改现有列 applied_mode=detached；撤销恢复 before_value 并置 reverted', async () => {
      const charId = await createCharacter('边城少年', { identity: '边城少年' });
      await seedCollab(charId);
      const taskId = await seedTask();

      const result = await applyWritebackDirect(taskId, charId, { identity: 'AI身份' });

      const row = await getRow(charId);
      expect(row.identity).toBe('AI身份'); // detached → 写 characters 现有列
      expect(row.version).toBe(2);

      const writeback = await getWriteback(result.writebackId);
      expect(writeback.status).toBe('applied');
      expect(writeback.applied_mode).toBe('detached');
      expect(writeback.applied_version).toBe(2);
      expect(writeback.character_id).toBe(charId);
      expect(writeback.work_id).toBe(workId);

      const field = await getWritebackField(result.writebackId, 'identity');
      expect(field.before_value).toBe('边城少年');
      expect(field.after_value).toBe('AI身份');
      expect(field.status).toBe('applied');

      // HTTP 撤销（cookie + x-csrf-token）
      const revert = await post(revertUrl(result.writebackId, 'identity')).expect(201);
      expect(revert.body.data.writebackStatus).toBe('reverted');
      expect(revert.body.data.fieldStatus).toBe('reverted');
      expect(revert.body.data.restoredValue).toBe('边城少年');
      expect(revert.body.data.version).toBe(3);

      const afterRow = await getRow(charId);
      expect(afterRow.identity).toBe('边城少年'); // 按 before_value 恢复现有列
      expect(afterRow.version).toBe(3);

      const afterWriteback = await getWriteback(result.writebackId);
      expect(afterWriteback.status).toBe('reverted');
      expect(afterWriteback.applied_mode).toBe('detached');

      const afterField = await getWritebackField(result.writebackId, 'identity');
      expect(afterField.status).toBe('reverted');
      expect(afterField.reverted_at).not.toBeNull();
      expect(afterField.reverted_by).toBe(authorId);
    });
  });

  describe('b) linked 写回只写覆盖层（R0-3 单写入方）', () => {
    it('linked 写回 applied_mode=overrides 不动现有列；撤销后键移除、读取回落全局', async () => {
      envModule.CHARACTER_PROFILE_LINKING = true;
      const entryId = await createGlobalEntry(
        {
          identity: '全局身份（来自知识库）',
          personality: ['冷静', '谨慎', '记仇'],
          background: '全局背景设定。'.repeat(4),
          speech_style: '慢条斯理'
        },
        '写回测试档案'
      );
      await post(charactersUrl(), { name: '写回林砚', source_character_id: entryId }).expect(201);
      const repo = dataSource.getRepository(
        (await import('../src/database/character.entity')).CharacterEntity
      );
      const created = await repo.findOneByOrFail({ work_id: workId, source_character_id: entryId });
      const charId = created.id;
      expect(created.profile_mode).toBe('linked');
      expect(created.profile_overrides ?? {}).toEqual({});
      // 创建时合并快照写入现有列（§6.1），此后列不再被写回改动
      expect(created.identity).toBe('全局身份（来自知识库）');

      await seedCollab(charId);
      const taskId = await seedTask();
      const result = await applyWritebackDirect(taskId, charId, { identity: 'AI覆盖身份' });

      const row = await getRow(charId);
      expect(row.profile_overrides).toEqual({ identity: 'AI覆盖身份' }); // 只写覆盖层
      expect(row.identity).toBe('全局身份（来自知识库）'); // 现有列不动（禁止双写）
      expect(row.version).toBe(2);

      const writeback = await getWriteback(result.writebackId);
      expect(writeback.applied_mode).toBe('overrides');
      expect(writeback.status).toBe('applied');
      const field = await getWritebackField(result.writebackId, 'identity');
      expect(field.before_value).toBe('全局身份（来自知识库）'); // before 取合并有效值
      expect(field.after_value).toBe('AI覆盖身份');

      // 写回后读取：覆盖层生效
      const detail1 = await get(`${charactersUrl()}/${charId}`).expect(200);
      expect(detail1.body.data.character.identity).toBe('AI覆盖身份');
      expect(detail1.body.data.character.profile_source.has_overrides).toBe(true);

      // HTTP 撤销：移除覆盖键，不写现有列
      const revert = await post(revertUrl(result.writebackId, 'identity')).expect(201);
      expect(revert.body.data.writebackStatus).toBe('reverted');
      expect(revert.body.data.fieldStatus).toBe('reverted');
      expect(revert.body.data.restoredValue).toBe('全局身份（来自知识库）');
      expect(revert.body.data.version).toBe(3);

      const afterRow = await getRow(charId);
      expect(afterRow.profile_overrides ?? {}).toEqual({}); // 键被移除
      expect(afterRow.identity).toBe('全局身份（来自知识库）'); // 列始终未动
      expect(afterRow.version).toBe(3);

      // 读取回落全局（覆盖层已移除）
      const detail2 = await get(`${charactersUrl()}/${charId}`).expect(200);
      expect(detail2.body.data.character.identity).toBe('全局身份（来自知识库）');
      expect(detail2.body.data.character.profile_source.has_overrides).toBe(false);
    });
  });

  describe('c) 模式切换与 applied_mode=null 兜底', () => {
    it('先 detached 后 linked 两单 applied_mode 各自正确；null 行撤销按 detached 兜底恢复列', async () => {
      envModule.CHARACTER_PROFILE_LINKING = true;
      const charId = await createCharacter('切换角色', { identity: '初始身份' });
      await seedCollab(charId);

      // 阶段一：detached 写回
      const task1 = await seedTask();
      const first = await applyWritebackDirect(task1, charId, { identity: 'AI身份一' });
      const firstWriteback = await getWriteback(first.writebackId);
      expect(firstWriteback.applied_mode).toBe('detached');
      expect((await getRow(charId)).identity).toBe('AI身份一');

      // 历史行：applied_mode=NULL（1762200000000 前存量行，不回填），当前列值 = after_value
      const task2 = await seedTask();
      const nullWritebackId = randomUUID();
      const writebackRepo = dataSource.getRepository(
        (await import('../src/database/role-profile-writeback.entity')).RoleProfileWritebackEntity
      );
      await writebackRepo.save(
        writebackRepo.create({
          id: nullWritebackId,
          task_id: task2,
          work_id: workId,
          character_id: charId,
          channel: 'flowise',
          status: 'applied',
          applied_version: 2,
          applied_by: authorId
          // applied_mode 故意不写 → NULL
        })
      );
      const fieldRepo = dataSource.getRepository(
        (await import('../src/database/role-profile-writeback-field.entity')).RoleProfileWritebackFieldEntity
      );
      await fieldRepo.save(
        fieldRepo.create({
          id: randomUUID(),
          writeback_id: nullWritebackId,
          field_key: 'identity',
          before_value: '初始身份',
          after_value: 'AI身份一',
          status: 'applied'
        })
      );

      const nullRevert = await post(revertUrl(nullWritebackId, 'identity')).expect(201);
      expect(nullRevert.body.data.writebackStatus).toBe('reverted');
      expect(nullRevert.body.data.restoredValue).toBe('初始身份');
      expect(nullRevert.body.data.version).toBe(3);
      const afterNullRevert = await getRow(charId);
      expect(afterNullRevert.identity).toBe('初始身份'); // applied_mode=null → 按 detached 兜底恢复列
      expect(afterNullRevert.profile_overrides ?? {}).toEqual({});
      const nullWriteback = await getWriteback(nullWritebackId);
      expect(nullWriteback.status).toBe('reverted');
      expect(nullWriteback.applied_mode).toBeNull(); // 兜底不改写历史行语义

      // 阶段二：同一角色链接为 linked 后再写回
      const entryId = await createGlobalEntry(
        { identity: '全局身份（来自知识库）', background: '全局背景设定。'.repeat(4) },
        '切换后档案'
      );
      await linkCharacter(charId, entryId);
      const task3 = await seedTask();
      const second = await applyWritebackDirect(task3, charId, { identity: 'AI身份二' });
      const secondWriteback = await getWriteback(second.writebackId);
      expect(secondWriteback.applied_mode).toBe('overrides');

      // 两张写回单 applied_mode 各自正确
      expect((await getWriteback(first.writebackId)).applied_mode).toBe('detached');
      const secondRow = await getRow(charId);
      expect(secondRow.identity).toBe('初始身份'); // linked 写回不再动现有列
      expect(secondRow.profile_overrides).toEqual({ identity: 'AI身份二' });
      expect(secondRow.version).toBe(4);
      const secondField = await getWritebackField(second.writebackId, 'identity');
      expect(secondField.before_value).toBe('全局身份（来自知识库）');
      expect(secondField.after_value).toBe('AI身份二');
      expect(secondField.status).toBe('applied');
    });
  });

  describe('d) GET writebacks 列表', () => {
    it('返回写回单与字段状态；撤销后列表状态更新为 reverted', async () => {
      const charId = await createCharacter('列表角色', { identity: '列表原身份' });
      await seedCollab(charId);
      const taskId = await seedTask();
      const result = await applyWritebackDirect(taskId, charId, { identity: 'AI列表身份' });

      const before = await get(writebacksUrl()).expect(200);
      expect(before.body.data.items).toHaveLength(1);
      const item = before.body.data.items[0] as Record<string, any>;
      expect(item.id).toBe(result.writebackId);
      expect(item.task_id).toBe(taskId);
      expect(item.character_id).toBe(charId);
      expect(item.channel).toBe('flowise');
      expect(item.status).toBe('applied');
      expect(item.applied_version).toBe(2);
      expect(item.applied_at).toEqual(expect.any(String));
      expect(item.fields).toHaveLength(1);
      expect(item.fields[0]).toMatchObject({
        field_key: 'identity',
        before_value: '列表原身份',
        after_value: 'AI列表身份',
        status: 'applied',
        reverted_at: null
      });

      // 按角色过滤
      const filtered = await get(`${writebacksUrl()}?character_id=${charId}`).expect(200);
      expect(filtered.body.data.items).toHaveLength(1);
      const other = await get(`${writebacksUrl()}?character_id=${randomUUID()}`).expect(200);
      expect(other.body.data.items).toHaveLength(0);

      const revert = await post(revertUrl(result.writebackId, 'identity')).expect(201);
      expect(revert.body.data.writebackStatus).toBe('reverted');

      const after = await get(writebacksUrl()).expect(200);
      const afterItem = after.body.data.items[0] as Record<string, any>;
      expect(afterItem.status).toBe('reverted');
      expect(afterItem.fields[0].status).toBe('reverted');
      expect(afterItem.fields[0].reverted_at).toEqual(expect.any(String));
      expect(afterItem.fields[0].reverted_by).toBe(authorId);
    });
  });
});
