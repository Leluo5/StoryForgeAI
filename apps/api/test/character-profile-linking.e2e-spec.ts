import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-0 T03 角色档案读取层 + T04 写入分流 e2e（真实 PostgreSQL）
// 真源：docs/02-技术与架构/角色档案双层模型与身份映射技术方案.md §4.4/§5/§6.1/§6.2、
// 架构决策记录/0004-角色档案双层模型与身份映射决策.md 决策 7/8
// 读取层用例（T03）的 linked 行仍用 linkCharacter 直改库造数；
// 写入分流用例（T04）走 API 创建/更新，验证覆盖写入与合并快照。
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
  const patch = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .patch(url)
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
    overrides?: {
      title?: string;
      deleted_at?: Date | null;
      structure_status?: string;
      entry_type?: string;
      library_scope?: string;
      work_id?: string | null;
      owner_id?: string;
    }
  ): Promise<string> {
    const repo = dataSource.getRepository(
      (await import('../src/database/knowledge-entry.entity')).KnowledgeEntryEntity
    );
    const entry = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: overrides?.owner_id ?? authorId,
        library_scope: overrides?.library_scope ?? 'global',
        work_id: overrides?.work_id ?? null,
        entry_type: overrides?.entry_type ?? 'character',
        type_source: 'manual',
        title: overrides?.title ?? '林砚全局档案',
        title_key: randomUUID(),
        original_text: '原始素材',
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        search_text: '',
        structured,
        structure_status: overrides?.structure_status ?? 'ready',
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

  /** T03 读取层造数：直接改库把角色置为 linked / 写覆盖层（T04 走 API 创建，见文末写入分流用例） */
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

  // ─────────────────── 写入分流（RA-0 T04，技术方案 §6.1/§6.2/§3.7 D7） ───────────────────

  async function getRow(characterId: string) {
    const repo = dataSource.getRepository(
      (await import('../src/database/character.entity')).CharacterEntity
    );
    return repo.findOneByOrFail({ id: characterId });
  }

  /** 另一个真实作品（work_id 有外键，不能用随机 UUID） */
  async function createOtherWork(): Promise<string> {
    const { WorkService } = await import('../src/writing/work.service');
    return (await new WorkService(dataSource).create(authorId, { title: '另一作品', description: '' }))
      .work.id;
  }

  /** 另一个真实作者（owner_id 有外键） */
  async function createOtherAuthor(): Promise<string> {
    const repo = dataSource.getRepository(
      (await import('../src/database/author.entity')).AuthorEntity
    );
    const author = await repo.save(
      repo.create({
        email: `other-${randomUUID()}@example.com`,
        display_name: 'Other Author',
        password_hash: 'x'
      })
    );
    return author.id;
  }

  describe('写入分流（T04）', () => {
    it('创建不带来源 → detached 三列默认、profile_source.mode=detached', async () => {
      const res = await post(charactersUrl(), { name: '林砚', personality: '作品列性格' }).expect(201);
      const char = res.body.data as Record<string, unknown>;
      expect((char.profile_source as Record<string, unknown>).mode).toBe('detached');

      const row = await getRow(char.id as string);
      expect(row.profile_mode).toBe('detached');
      expect(row.source_character_id).toBeNull();
      expect(row.profile_linked_at).toBeNull();
      expect(row.personality).toBe('作品列性格');
      expect(row.profile_overrides).toEqual({});
    });

    it('创建 linked：name 回落标题、资料字段写覆盖、合并快照回写现有列、自动建 ref', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const res = await post(charactersUrl(), {
        source_character_id: entryId,
        faction: '覆灭的旧帮',
        identity: null
      }).expect(201);
      const char = res.body.data as Record<string, unknown>;
      // name 省略 → 回落条目标题
      expect(char.name).toBe('林砚全局档案');
      // 响应为合并视图：覆盖 > 全局 > 现有列
      expect(char.personality).toBe('冷静、谨慎、记仇');
      expect(char.experience).toBe(GLOBAL_STRUCTURED.background);
      expect(char.faction).toBe('覆灭的旧帮');
      expect(char.identity).toBeNull();
      expect((char.profile_source as Record<string, unknown>).mode).toBe('linked');

      const row = await getRow(char.id as string);
      expect(row.profile_mode).toBe('linked');
      expect(row.source_character_id).toBe(entryId);
      expect(row.profile_linked_at).not.toBeNull();
      // 请求资料字段（非空）只进覆盖层
      expect(row.profile_overrides).toEqual({ faction: '覆灭的旧帮', identity: null });
      // §6.1 合并结果复制到现有列作为快照（personality/experience 来自全局，非请求值）
      expect(row.personality).toBe('冷静、谨慎、记仇');
      expect(row.experience).toBe(GLOBAL_STRUCTURED.background);
      expect(row.faction).toBe('覆灭的旧帮');

      // 全局来源自动确保存在 work ref
      const refRepo = dataSource.getRepository(
        (await import('../src/database/knowledge-work-ref.entity')).KnowledgeWorkRefEntity
      );
      const ref = await refRepo.findOneBy({ work_id: workId, entry_id: entryId });
      expect(ref).not.toBeNull();
      expect(ref!.snapshot_type).toBe('character');
    });

    it('无效来源统一 404 SOURCE_NOT_FOUND（跨作品/不存在/类型不符/软删/非同作者）', async () => {
      const crossWork = await createGlobalEntry(GLOBAL_STRUCTURED, {
        library_scope: 'work',
        work_id: await createOtherWork()
      });
      const wrongType = await createGlobalEntry(GLOBAL_STRUCTURED, { entry_type: 'setting' });
      const deleted = await createGlobalEntry(GLOBAL_STRUCTURED, { deleted_at: new Date() });
      const foreignOwner = await createGlobalEntry(GLOBAL_STRUCTURED, {
        owner_id: await createOtherAuthor()
      });

      for (const source of [crossWork, randomUUID(), wrongType, deleted, foreignOwner]) {
        const res = await post(charactersUrl(), { source_character_id: source }).expect(404);
        expect(res.body.error.details.code).toBe('CHARACTER_PROFILE_SOURCE_NOT_FOUND');
      }
    });

    it('结构未就绪 422 SOURCE_NOT_READY；标题超 60 无 name 422 NAME_REQUIRED', async () => {
      const pending = await createGlobalEntry(GLOBAL_STRUCTURED, { structure_status: 'pending' });
      const notReady = await post(charactersUrl(), { source_character_id: pending }).expect(422);
      expect(notReady.body.error.details.code).toBe('CHARACTER_PROFILE_SOURCE_NOT_READY');

      const longTitle = await createGlobalEntry(GLOBAL_STRUCTURED, { title: '长'.repeat(61) });
      const noName = await post(charactersUrl(), { source_character_id: longTitle }).expect(422);
      expect(noName.body.error.details.code).toBe('CHARACTER_PROFILE_NAME_REQUIRED');

      const withName = await post(charactersUrl(), {
        source_character_id: longTitle,
        name: '短名'
      }).expect(201);
      expect(withName.body.data.name).toBe('短名');
    });

    it('更新 linked：资料字段只进覆盖（禁止双写）、name 走列、version 递增', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const created = await post(charactersUrl(), { source_character_id: entryId }).expect(201);
      const charId = created.body.data.id as string;
      const version = created.body.data.version as number;

      const updated = await patch(`${charactersUrl()}/${charId}`, {
        expected_version: version,
        personality: '外向、健谈',
        faction: '新阵营',
        name: '林砚改名'
      }).expect(200);
      const view = updated.body.data as Record<string, unknown>;
      expect(view.name).toBe('林砚改名');
      expect(view.personality).toBe('外向、健谈'); // 覆盖 > 全局
      expect(view.faction).toBe('新阵营');
      expect(view.version).toBe(version + 1);

      const row = await getRow(charId);
      expect(row.name).toBe('林砚改名');
      // 列保持创建时快照：资料字段未双写到现有列
      expect(row.personality).toBe('冷静、谨慎、记仇');
      expect(row.faction).toBeNull();
      expect(row.profile_overrides).toEqual({ personality: '外向、健谈', faction: '新阵营' });
    });

    it('clear_overrides 清除后回落，显式 null 覆盖保留到清为止', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const created = await post(charactersUrl(), {
        source_character_id: entryId,
        faction: '覆灭的旧帮',
        identity: null
      }).expect(201);
      const charId = created.body.data.id as string;

      const step1 = await patch(`${charactersUrl()}/${charId}`, {
        clear_overrides: ['faction']
      }).expect(200);
      const row1 = await getRow(charId);
      expect(row1.profile_overrides).toEqual({ identity: null });
      const view1 = step1.body.data as Record<string, unknown>;
      expect(view1.identity).toBeNull(); // identity:null 覆盖仍在
      expect((view1.profile_source as Record<string, unknown>).has_overrides).toBe(true);

      const step2 = await patch(`${charactersUrl()}/${charId}`, {
        clear_overrides: ['identity']
      }).expect(200);
      const row2 = await getRow(charId);
      expect(row2.profile_overrides).toEqual({});
      const view2 = step2.body.data as Record<string, unknown>;
      expect(view2.identity).toBe('全局身份（来自知识库）'); // 回落全局
      expect((view2.profile_source as Record<string, unknown>).has_overrides).toBe(false);
    });

    it('linked 更新 expected_version 冲突 → 409 CHARACTER_VERSION_CONFLICT', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const created = await post(charactersUrl(), { source_character_id: entryId }).expect(201);
      const charId = created.body.data.id as string;

      await patch(`${charactersUrl()}/${charId}`, {
        expected_version: 1,
        faction: '第一次写'
      }).expect(200);
      const conflict = await patch(`${charactersUrl()}/${charId}`, {
        expected_version: 1,
        faction: '第二次写'
      }).expect(409);
      expect(conflict.body.error.details.code).toBe('CHARACTER_VERSION_CONFLICT');
    });

    it('合并同源 linked：目标覆盖优先、源覆盖补缺，来源保留', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const target = (
        await post(charactersUrl(), {
          source_character_id: entryId,
          faction: '目标阵营',
          race: '人族'
        }).expect(201)
      ).body.data as Record<string, unknown>;
      const source = (
        await post(charactersUrl(), {
          source_character_id: entryId,
          faction: '源阵营',
          race: '妖族',
          occupation: '账房'
        }).expect(201)
      ).body.data as Record<string, unknown>;

      await post(`${charactersUrl()}/${source.id}/merge`, {
        target_character_id: target.id,
        keep_alias: false
      }).expect(200);

      const row = await getRow(target.id as string);
      expect(row.profile_mode).toBe('linked');
      expect(row.source_character_id).toBe(entryId);
      expect(row.profile_overrides).toEqual({
        faction: '目标阵营',
        race: '人族',
        occupation: '账房'
      });
    });

    it('合并异源 linked / 与 detached：保留目标覆盖与来源，不自动改写', async () => {
      const entryA = await createGlobalEntry(GLOBAL_STRUCTURED, { title: '甲档案' });
      const entryB = await createGlobalEntry(GLOBAL_STRUCTURED, { title: '乙档案' });
      const target = (
        await post(charactersUrl(), { source_character_id: entryA, faction: '目标阵营' }).expect(201)
      ).body.data as Record<string, unknown>;
      const source = (
        await post(charactersUrl(), {
          source_character_id: entryB,
          faction: '源阵营',
          occupation: '账房'
        }).expect(201)
      ).body.data as Record<string, unknown>;

      await post(`${charactersUrl()}/${source.id}/merge`, {
        target_character_id: target.id,
        keep_alias: false
      }).expect(200);

      const row = await getRow(target.id as string);
      expect(row.source_character_id).toBe(entryA); // 来源保留
      expect(row.profile_overrides).toEqual({ faction: '目标阵营' }); // 源覆盖不并入

      // detached 目标 + linked 来源：目标保持 detached
      const detachedTarget = (
        await post(charactersUrl(), { name: '本地角色' }).expect(201)
      ).body.data as Record<string, unknown>;
      const linkedSource = (
        await post(charactersUrl(), { source_character_id: entryB, occupation: '账房' }).expect(201)
      ).body.data as Record<string, unknown>;
      await post(`${charactersUrl()}/${linkedSource.id}/merge`, {
        target_character_id: detachedTarget.id,
        keep_alias: false
      }).expect(200);

      const detachedRow = await getRow(detachedTarget.id as string);
      expect(detachedRow.profile_mode).toBe('detached');
      expect(detachedRow.source_character_id).toBeNull();
      expect(detachedRow.profile_overrides).toEqual({});
    });

    it('归档/恢复不改动 profile 三列', async () => {
      const entryId = await createGlobalEntry(GLOBAL_STRUCTURED);
      const created = await post(charactersUrl(), {
        source_character_id: entryId,
        faction: '覆灭的旧帮'
      }).expect(201);
      const charId = created.body.data.id as string;
      const before = await getRow(charId);

      await post(`${charactersUrl()}/${charId}/archive`, {}).expect(200);
      const archived = await getRow(charId);
      expect(archived.profile_mode).toBe('linked');
      expect(archived.source_character_id).toBe(entryId);
      expect(archived.profile_overrides).toEqual(before.profile_overrides);

      await post(`${charactersUrl()}/${charId}/restore`, {}).expect(200);
      const restored = await getRow(charId);
      expect(restored.profile_mode).toBe('linked');
      expect(restored.source_character_id).toBe(entryId);
      expect(restored.profile_overrides).toEqual(before.profile_overrides);
    });

    it('作品域来源同作品可链接且不建 ref；跨作品 404', async () => {
      const sameWork = await createGlobalEntry(GLOBAL_STRUCTURED, {
        library_scope: 'work',
        work_id: workId,
        title: '作品域档案'
      });
      const created = await post(charactersUrl(), { source_character_id: sameWork }).expect(201);
      const source = created.body.data.profile_source as Record<string, unknown>;
      expect(source.mode).toBe('linked');
      expect(source.source_character_id).toBe(sameWork);

      const refRepo = dataSource.getRepository(
        (await import('../src/database/knowledge-work-ref.entity')).KnowledgeWorkRefEntity
      );
      const ref = await refRepo.findOneBy({ work_id: workId, entry_id: sameWork });
      expect(ref).toBeNull(); // 作品域来源不建 ref

      const otherWork = await createGlobalEntry(GLOBAL_STRUCTURED, {
        library_scope: 'work',
        work_id: await createOtherWork()
      });
      const cross = await post(charactersUrl(), { source_character_id: otherWork }).expect(404);
      expect(cross.body.error.details.code).toBe('CHARACTER_PROFILE_SOURCE_NOT_FOUND');
    });
  });
});
