import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-5 T10 合并、失败隔离与重试 e2e（真实 PostgreSQL）
// 真源：技术方案 §4.3/§4.4/§4.5、任务规划 T10、门禁 G5
// 覆盖：合并必须作者确认；无结果不可合并；一方失败保留 partial 且另一方结果不丢；
// 只重试失败方；同一段落冲突返回清单并要求作者选择；合并写回走章节锁 + AI 修订集；
// 合并后重复合并 409；跨作品 404；开关关闭 404。
describe('character duet merge (RA-5 T10, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let otherWorkId: string;
  let characterA: string;
  let characterB: string;
  let originalFlag: boolean;
  let duet: import('../src/character/character-duet.service').CharacterDuetService;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }, { CharacterDuetService }] =
      await Promise.all([
        import('../src/app.module'),
        import('../src/app.setup'),
        import('../src/database/data-source'),
        import('../src/config/env'),
        import('../src/character/character-duet.service')
      ]);
    originalFlag = env.CHARACTER_DUET;
    env.CHARACTER_DUET = true;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
    duet = module.get(CharacterDuetService);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    const { env } = await import('../src/config/env');
    env.CHARACTER_DUET = true;
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_DUET = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }, { CharacterEntity }] =
      await Promise.all([
        import('../src/database/author.entity'),
        import('../src/auth/password.service'),
        import('../src/writing/work.service'),
        import('../src/database/character.entity')
      ]);

    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `duet-merge-${randomUUID()}@example.com`,
      display_name: 'Duet Merge Author',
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
    const created = await workService.create(authorId, { title: '同场合并作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    const other = await workService.create(authorId, { title: '另一作品', description: '' });
    otherWorkId = other.work.id;

    const charRepo = dataSource.getRepository(CharacterEntity);
    const createCharacter = async (name: string): Promise<string> => {
      const saved = await charRepo.save(
        charRepo.create({
          id: randomUUID(),
          work_id: workId,
          name,
          name_key: name,
          personality: `${name}的性格`,
          experience: '',
          attributes: [],
          status: 'active',
          origin: 'manual',
          version: 1
        })
      );
      return saved.id;
    };
    characterA = await createCharacter('林砚');
    characterB = await createCharacter('沈昭');
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const tasksUrl = () => `/api/v1/works/${workId}/duet/tasks`;
  const groupUrl = (groupId: string) => `/api/v1/works/${workId}/duet/groups/${groupId}`;
  const mergeUrl = (groupId: string) => `${groupUrl(groupId)}/merge`;

  async function createGroup(): Promise<string> {
    const response = await post(tasksUrl(), {
      work_id: workId,
      chapter_id: chapterId,
      character_ids: [characterA, characterB]
    }).expect(200);
    return response.body.data.id as string;
  }

  async function readChapter() {
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    return dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
  }

  function documentText(document: unknown): string {
    const content = (document as { content?: Array<{ content?: Array<{ text?: string }> }> }).content ?? [];
    return content
      .flatMap((node) => (node.content ?? []).map((child) => child.text ?? ''))
      .join('\n');
  }

  it('rejects unauthenticated merge requests with 401 and keeps the switch-off path at 404', async () => {
    const groupId = await createGroup();
    await request(app.getHttpServer()).post(mergeUrl(groupId)).send({ confirmed: true }).expect(401);

    const { env } = await import('../src/config/env');
    env.CHARACTER_DUET = false;
    await post(mergeUrl(groupId), { confirmed: true }).expect(404);
    env.CHARACTER_DUET = true;
  });

  it('requires explicit author confirmation before writing the chapter', async () => {
    const groupId = await createGroup();
    await post(mergeUrl(groupId), {}).expect(400);
    await post(mergeUrl(groupId), { confirmed: false }).expect(400);
    const chapter = await readChapter();
    expect(chapter.version).toBe(0);
  });

  it('refuses to merge before any character result exists', async () => {
    const groupId = await createGroup();
    const response = await post(mergeUrl(groupId), { confirmed: true }).expect(409);
    expect(response.body.error.details.code).toBe('DUET_TASK_NOT_READY');
  });

  it('isolates a failed side as partial while keeping the succeeded side result', async () => {
    const groupId = await createGroup();
    await duet.recordTaskResult(authorId, workId, groupId, {
      character_id: characterA,
      text: '林砚按住刀柄，雨声压住了呼吸。'
    });
    const view = await duet.recordTaskFailure(authorId, workId, groupId, {
      character_id: characterB,
      message: '模型超时',
      code: 'MODEL_TIMEOUT'
    });

    expect(view.status).toBe('partial');
    const taskA = view.tasks.find((task) => task.character_id === characterA)!;
    const taskB = view.tasks.find((task) => task.character_id === characterB)!;
    expect(taskA.status).toBe('succeeded');
    expect(taskA.result_text).toContain('林砚按住刀柄');
    expect(taskB.status).toBe('failed');
    expect(taskB.result_text).toBeNull();
  });

  it('retries only the failed side and merges both results into the chapter through a revision set', async () => {
    const groupId = await createGroup();
    await duet.recordTaskResult(authorId, workId, groupId, {
      character_id: characterA,
      text: '林砚按住刀柄，雨声压住了呼吸。'
    });
    await duet.recordTaskFailure(authorId, workId, groupId, {
      character_id: characterB,
      message: '模型超时'
    });

    const retried = await duet.retryFailed(authorId, workId, groupId);
    expect(retried.status).toBe('running');
    expect(retried.tasks).toHaveLength(3);
    const retryTaskB = retried.tasks
      .filter((task) => task.character_id === characterB)
      .find((task) => task.status === 'queued');
    expect(retryTaskB).toBeDefined();
    // 成功方结果保留，不被重试清空
    expect(retried.tasks.find((task) => task.character_id === characterA)!.result_text).toContain('林砚按住刀柄');

    await duet.recordTaskResult(authorId, workId, groupId, {
      character_id: characterB,
      text: '沈昭退后半步，指尖扣紧了袖口。'
    });

    const before = await readChapter();
    const response = await post(mergeUrl(groupId), { confirmed: true }).expect(200);
    const result = response.body.data as Record<string, unknown>;
    expect(result.group_id).toBe(groupId);
    expect(String(result.revision_set_id).length).toBeGreaterThan(0);
    expect((result.merged as Array<Record<string, unknown>>).map((item) => item.character_id)).toEqual([
      characterA,
      characterB
    ]);

    // 写回正文：版本 +1，两角色文本都进入章节
    const after = await readChapter();
    expect(after.version).toBe(before.version + 1);
    const text = documentText(after.document);
    expect(text).toContain('林砚按住刀柄');
    expect(text).toContain('沈昭退后半步');

    // 写回走 AI 修订集（ai_set=true，单条操作已接受）
    const rows = (await dataSource.query(
      'SELECT ai_set, status FROM revision_sets WHERE id = $1',
      [result.revision_set_id]
    )) as Array<{ ai_set: boolean; status: string }>;
    expect(rows[0]!.ai_set).toBe(true);
    expect(rows[0]!.status).toBe('resolved');

    const group = await get(groupUrl(groupId)).expect(200);
    expect(group.body.data.status).toBe('merged');
    // 已合并后重复合并 409
    const again = await post(mergeUrl(groupId), { confirmed: true }).expect(409);
    expect(again.body.error.details.code).toBe('DUET_GROUP_MERGED');
  });

  it('returns a conflict list for the same paragraph and lets the author pick one side', async () => {
    const groupId = await createGroup();
    await duet.recordTaskResult(authorId, workId, groupId, {
      character_id: characterA,
      text: '林砚开口，声音很轻。',
      anchor_pid: 'paragraph-1'
    });
    await duet.recordTaskResult(authorId, workId, groupId, {
      character_id: characterB,
      text: '沈昭抢先回答。',
      anchor_pid: 'paragraph-1'
    });

    const conflict = await post(mergeUrl(groupId), { confirmed: true }).expect(409);
    const details = conflict.body.error.details as Record<string, unknown>;
    expect(details.code).toBe('DUET_MERGE_CONFLICT');
    const conflicts = details.conflicts as Array<Record<string, unknown>>;
    expect(conflicts).toHaveLength(1);
    const candidates = conflicts[0]!.candidates as Array<Record<string, unknown>>;
    expect(candidates.map((item) => item.character_id)).toEqual([characterA, characterB]);

    // 作者选择林砚：只合并该角色结果
    const merged = await post(mergeUrl(groupId), {
      confirmed: true,
      selected_character_ids: [characterA]
    }).expect(200);
    expect((merged.body.data.merged as Array<Record<string, unknown>>).map((item) => item.character_id)).toEqual([
      characterA
    ]);

    const text = documentText((await readChapter()).document);
    expect(text).toContain('林砚开口');
    expect(text).not.toContain('沈昭抢先回答');
  });

  it('returns 404 when merging a group of another work or an unknown group', async () => {
    const groupId = await createGroup();
    await request(app.getHttpServer())
      .post(`/api/v1/works/${otherWorkId}/duet/groups/${groupId}/merge`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ confirmed: true })
      .expect(404);
    await post(mergeUrl(randomUUID()), { confirmed: true }).expect(404);
  });
});
