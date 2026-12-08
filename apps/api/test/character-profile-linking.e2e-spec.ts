import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-0 T03 角色档案读取层 e2e（真实 PostgreSQL）
// 真源：docs/02-技术与架构/角色档案双层模型与身份映射技术方案.md §4.4/§5、
// 架构决策记录/0004-角色档案双层模型与身份映射决策.md 决策 7/8
// T04 写入分流未实现，linked 行与 knowledge 条目直接用 repo 造数。
describe('character profile linking (RA-0 T03, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;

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
    const { env } = await import('../src/config/env');
    env.CHARACTER_PROFILE_LINKING = originalFlag;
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
      email: `profile-linking-${randomUUID()}@example.com`,
      display_name: 'Profile Author',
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
    workId = (await workService.create(authorId, { title: '档案链接作品', description: '' })).work.id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const charactersUrl = () => `/api/v1/works/${workId}/characters`;
  const workUrl = () => `/api/v1/works/${workId}`;

  async function createCharacter(name: string, body: Record<string, unknown> = {}): Promise<string> {
    const response = await post(charactersUrl(), { name, ...body }).expect(201);
    return response.body.data.id as string;
  }

  async function createGlobalEntry(
    structured: Record<string, unknown>,
    overrides?: { title?: string; deleted_at?: Date | null }
  ): Promise<string> {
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
        title: overrides?.title ?? '林砚全局档案',
        title_key: randomUUID(),
        original_text: '原始素材',
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        search_text: '',
        structured,
        structure_status: 'ready',
        deleted_at: overrides?.deleted_at ?? null,
        origin: 'manual',
        version: 1
      })
    );
    return entry.id;
  }

  async function createRef(entryId: string, snapshot: Record<string, unknown>): Promise<void> {
    const repo = dataSource.getRepository(
      (await import('../src/database/knowledge-work-ref.entity')).KnowledgeWorkRefEntity
    );
    await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: authorId,
        work_id: workId,
        entry_id: entryId,
        snapshot_title: '林砚全局档案',
        snapshot_type: 'character',
        snapshot_structured: snapshot,
        added_by: authorId
      })
    );
  }

  /** T04 未实现：直接改库把角色置为 linked / 写覆盖层 */
  async function linkCharacter(
    characterId: string,
    sourceEntryId: string | null,
    overrides: Record<string, unknown> = {}
  ): Promise<void> {
    const repo = dataSource.getRepository(
      (await import('../src/database/character.entity')).CharacterEntity
    );
    // QueryDeepPartialEntity 不接受 Record<string, unknown> 列值：改用读取-赋值-save
    const character = await repo.findOneByOrFail({ id: characterId });
    character.profile_mode = sourceEntryId ? 'linked' : 'detached';
    character.source_character_id = sourceEntryId;
    character.profile_overrides = overrides;
    character.profile_linked_at = sourceEntryId ? new Date() : null;
    await repo.save(character);
  }

  const GLOBAL_STRUCTURED: Record<string, unknown> = {
    identity: '全局身份（来自知识库）',
    personality: ['冷静', '谨慎', '记仇'],
    background: '全局背景设定，用于覆盖作品列的经历字段。'.repeat(4),
    speech_style: '慢条斯理',
    abilities: ['心算', '摹印']
  };

  describe('开关关闭（R0-1 响应无新字段）', () => {
    it('linked 行的列表与详情都不出现 profile_source / 扩展字段', async () => {
      const { env } = await import('../src/config/env');
      env.CHARACTER_PROFILE_LINKING = false;
      try {
        const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
        const charId = await createCharacter('林砚', { personality: '作品列性格' });
        await linkCharacter(charId, entryId);

        const list = await get(charactersUrl()).expect(200);
        const item = (list.body.data.items as Array<Record<string, unknown>>).find(
          (c) => c.id === charId
        )!;
        expect(item.profile_source).toBeUndefined();
        expect(item.background).toBeUndefined();

        const detail = await get(`${charactersUrl()}/${charId}`).expect(200);
        expect(detail.body.data.character.profile_source).toBeUndefined();
        expect(detail.body.data.character.background).toBeUndefined();
        expect(detail.body.data.character.personality).toBe('作品列性格');
      } finally {
        env.CHARACTER_PROFILE_LINKING = true;
      }
    });
  });

  describe('开关开启', () => {
    it('linked 行列表与详情按优先级合并并返回 profile_source', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED, { title: '林砚全局档案' });
      const charId = await createCharacter('林砚', {
        personality: '作品列性格',
        country_region: '北境',
        occupation: '账房'
      });
      await linkCharacter(charId, entryId, { faction: '覆灭的旧帮' });

      const list = await get(charactersUrl()).expect(200);
      const item = (list.body.data.items as Array<Record<string, unknown>>).find(
        (c) => c.id === charId
      )!;
      // name 永远取 characters.name，不参与合并
      expect(item.name).toBe('林砚');
      // 全局层：personality 数组拼接、experience ← background、扩展字段
      expect(item.personality).toBe('冷静、谨慎、记仇');
      expect(item.experience).toBe(GLOBAL_STRUCTURED.background);
      expect(item.background).toBe(GLOBAL_STRUCTURED.background);
      expect(item.speech_style).toBe('慢条斯理');
      expect(item.abilities).toEqual(['心算', '摹印']);
      // 覆盖层 > 现有列
      expect(item.faction).toBe('覆灭的旧帮');
      expect(item.country_region).toBe('北境');

      const source = item.profile_source as Record<string, unknown>;
      expect(source.mode).toBe('linked');
      expect(source.source_character_id).toBe(entryId);
      expect(source.source_title).toBe('林砚全局档案');
      expect(source.stale).toBe(false);
      expect(source.has_overrides).toBe(true);
      expect(source.truncated_fields).toEqual([]);
      expect(source.source_version).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const detail = await get(`${charactersUrl()}/${charId}`).expect(200);
      const character = detail.body.data.character as Record<string, unknown>;
      expect(character.personality).toBe('冷静、谨慎、记仇');
      expect((character.profile_source as Record<string, unknown>).mode).toBe('linked');
    });

    it('detached 行返回 profile_source.mode=detached 且无合并字段', async () => {
      const charId = await createCharacter('苏晚', { personality: '作品列性格' });
      await linkCharacter(charId, null);

      const list = await get(charactersUrl()).expect(200);
      const item = (list.body.data.items as Array<Record<string, unknown>>).find(
        (c) => c.id === charId
      )!;
      expect(item.personality).toBe('作品列性格');
      expect(item.background).toBeUndefined();
      const source = item.profile_source as Record<string, unknown>;
      expect(source.mode).toBe('detached');
      expect(source.source_character_id).toBeNull();
      expect(source.stale).toBe(false);
    });

    it('board six_dim 按「覆盖 > 现有列」合并，显式 null 覆盖生效', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const charId = await createCharacter('林砚', {
        country_region: '北境',
        faith: '旧信仰',
        occupation: '账房'
      });
      await linkCharacter(charId, entryId, { country_region: '中州', faith: null });

      const created = await post(`${workUrl()}/character-views`, { name: '档案视图' }).expect(201);
      const viewId = created.body.data.id as string;
      const board = await get(`${workUrl()}/character-views/${viewId}/board`).expect(200);
      const member = (board.body.data.characters as Array<Record<string, unknown>>).find(
        (c) => c.id === charId
      )!;
      const sixDim = member.six_dim as Record<string, string | null>;
      expect(sixDim.country_region).toBe('中州');
      // 显式 null 覆盖必须生效（不能被现有列盖回）
      expect(sixDim.faith).toBeNull();
      // 无覆盖的维度取现有列
      expect(sixDim.occupation).toBe('账房');
    });

    it('条目软删后 stale=true 并降级到 ref 快照', async () => {
      const snapshot = {
        identity: '快照身份',
        personality: ['快照甲', '快照乙', '快照丙'],
        background: '快照背景设定，用于软删后的读取降级。'.repeat(3)
      };
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED, { deleted_at: new Date() });
      await createRef(entryId, snapshot);
      const charId = await createCharacter('林砚');
      await linkCharacter(charId, entryId);

      const list = await get(charactersUrl()).expect(200);
      const item = (list.body.data.items as Array<Record<string, unknown>>).find(
        (c) => c.id === charId
      )!;
      const source = item.profile_source as Record<string, unknown>;
      expect(source.stale).toBe(true);
      expect(item.identity).toBe('快照身份');
      expect(item.personality).toBe('快照甲、快照乙、快照丙');
      expect(item.experience).toBe(snapshot.background);
    });
  });
});
