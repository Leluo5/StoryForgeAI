import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// 运行态开关治理第四阶段 E2E（灰度放量计划 §三「批次 4 · 真实模型依赖能力」v1.1：21 项 = 后端 14 + 前端 7）：
// 14 个后端开关逐个验证「关闭态行为 → PUT 开启 → **不重启**生效 → DELETE 吊销 → 回落」；
// 8 个敏感开关额外验证 D3 口径「禁 global / 必须带 ≤24h 到期 / 必填 reason / 一次只开一个」（422 / 409）；
// 真实模型相关开关额外证明「未配置凭据回落 Mock」的既有装配路径不因开关热更新改变；
// 另证明 RUNTIME_FLAGS_ENABLED=false 时运行态行完全不参与判定（回归门槛）。
// 解析上下文口径：凡带作品上下文的端点一律传 { authorId, workId }，与灰度计划「按作品灰度 + 白名单作者」一致。

const BATCH4_SWITCHES = [
  'CHARACTER_PROFILE_CARD',
  'CHARACTER_MEMORY',
  'CHARACTER_BINDING_V2',
  'CHARACTER_TEMPORAL_RELATIONS',
  'CHARACTER_DUET',
  'AI_SUBGRAPH_INJECTION',
  'CHARACTER_PROFILE_LINKING',
  'PLOT_CAUSAL',
  'CHARACTER_ARC',
  'RECOMMENDATION_V1',
  'PLOT_CONSISTENCY_CHARACTER_RULES',
  'PLOT_CONSISTENCY_IGNORES',
  'PLOT_HOOKS',
  'PLOT_INFO_GAP'
] as const;

/** D3 敏感名单（批次 4 部分，8 项；ANNOTATION_LAYER 不在本批） */
const SENSITIVE_SWITCHES = [
  'CHARACTER_PROFILE_CARD',
  'CHARACTER_MEMORY',
  'CHARACTER_BINDING_V2',
  'CHARACTER_TEMPORAL_RELATIONS',
  'CHARACTER_DUET',
  'AI_SUBGRAPH_INJECTION',
  'PLOT_CONSISTENCY_CHARACTER_RULES',
  'PLOT_CONSISTENCY_IGNORES'
] as const;

interface Client {
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('runtime-flags batch 4 sensitive / real-model switches (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let owner: Client;
  let workId: string;
  let chapterId: string;
  let characterA: string;
  let characterB: string;
  let originalEnabled: boolean;
  let originalOwners: string[];

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalEnabled = env.RUNTIME_FLAGS_ENABLED;
    originalOwners = [...env.RUNTIME_FLAGS_OWNER_IDS];
    env.RUNTIME_FLAGS_ENABLED = true;
    env.RUNTIME_FLAGS_TTL_MS = 5000;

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

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = originalEnabled;
    env.RUNTIME_FLAGS_OWNER_IDS = originalOwners;
    for (const key of BATCH4_SWITCHES) env[key] = false;
    env.PLOT_CONSISTENCY = false;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = true;
    for (const key of BATCH4_SWITCHES) env[key] = false;
    // 批次 2 只读开关：一致性检查的外层门禁（批次 4 的规则/忽略子开关在它之内）
    env.PLOT_CONSISTENCY = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    owner = await bootstrapClient();
    env.RUNTIME_FLAGS_OWNER_IDS = [owner.authorId];

    const work = await post(owner, '/api/v1/works', { title: '批次 4 敏感开关作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;

    characterA = await createCharacter('林砚');
    characterB = await createCharacter('沈昭');
  });

  async function bootstrapClient(): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `runtime-flags-batch4-${randomUUID()}@example.com`,
      display_name: 'Runtime Batch4',
      password_hash: passwordHash
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((cookie) => cookie.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((cookie) => cookie.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string,
      authorId: author.id
    };
  }

  const get = (client: Client, url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [client.cookie, client.csrf]);
  const post = (client: Client, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const put = (client: Client, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const putFlag = (client: Client, body: unknown) =>
    request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const deleteFlag = (client: Client, id: string, body: unknown = { reason: '批次 4 回滚' }) =>
    request(app.getHttpServer())
      .delete(`/api/v1/runtime-flags/${id}`)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);

  /** 普通（非敏感）开关：按作品开启，写后自动失效快照，不需要 reload */
  async function enableWorkFlag(flagKey: string): Promise<string> {
    const created = await putFlag(owner, {
      flag_key: flagKey,
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: `批次 4 试点开启 ${flagKey}`
    }).expect(200);
    expect(created.body.data.row).toMatchObject({
      flag_key: flagKey,
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      status: 'active'
    });
    return created.body.data.row.id as string;
  }

  /** 敏感开关：D3 口径必备 24h 内到期 + 原因；一次只开一个由用例串行保证 */
  async function enableSensitiveWorkFlag(flagKey: string, hours = 1): Promise<string> {
    const created = await putFlag(owner, {
      flag_key: flagKey,
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: `批次 4 敏感开关试点 ${flagKey}`,
      expires_at: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
    }).expect(200);
    expect(created.body.data.row).toMatchObject({ flag_key: flagKey, enabled: true, status: 'active' });
    return created.body.data.row.id as string;
  }

  async function revoke(id: string): Promise<void> {
    const revoked = await deleteFlag(owner, id).expect(200);
    expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });
  }

  async function scalar(sql: string, params: unknown[] = []): Promise<number> {
    const rows = (await dataSource.query(sql, params)) as Array<{ n: number | string }>;
    return Number(rows[0]?.n ?? 0);
  }

  async function createCharacter(name: string): Promise<string> {
    const created = await post(owner, `/api/v1/works/${workId}/characters`, { name }).expect(201);
    return created.body.data.id as string;
  }

  async function createRelationType(): Promise<string> {
    const created = await post(owner, `/api/v1/works/${workId}/character-relation-types`, {
      code: `batch4_friend_${randomUUID().slice(0, 8)}`,
      label: '挚友',
      group_key: 'emotion',
      group_label: '情感',
      directed: false
    }).expect(201);
    return created.body.data.id as string;
  }

  /** 全局角色档案条目（linked 读取层的数据源；直接落库省接口面，与既有 linking 用例同构） */
  async function createGlobalCharacterEntry(): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repository = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const entry = repository.create({
      id,
      owner_id: owner.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'character',
      type_source: 'manual',
      title: `全局档案-${id.slice(0, 8)}`,
      title_key: randomUUID(),
      original_text: '原始素材',
      content_hash: id.replace(/-/g, '').padEnd(64, '0').slice(0, 64),
      search_text: '',
      structured: {
        identity: '全局身份',
        personality: ['冷静', '谨慎'],
        background: '全局背景设定',
        speech_style: '慢条斯理'
      },
      structure_status: 'ready',
      origin: 'manual',
      version: 1
    });
    return (await repository.save(entry)).id;
  }

  async function linkCharacter(characterId: string, sourceEntryId: string): Promise<void> {
    const { CharacterEntity } = await import('../src/database/character.entity');
    const repository = dataSource.getRepository(CharacterEntity);
    const character = await repository.findOneByOrFail({ id: characterId });
    character.profile_mode = 'linked';
    character.source_character_id = sourceEntryId;
    character.profile_overrides = {};
    character.profile_linked_at = new Date();
    await repository.save(character);
  }

  const characterUrl = (characterId: string) => `/api/v1/works/${workId}/characters/${characterId}`;
  const memoriesUrl = (characterId: string) => `${characterUrl(characterId)}/memories`;
  const relationsUrl = (characterId: string) => `${characterUrl(characterId)}/relations`;
  const consistencyUrl = (suffix: string) => `/api/v1/works/${workId}/consistency${suffix}`;

  // ── 关闭态统一门禁：8 个门禁开关全部 404 + 人设卡 503（沿用既有错误码） ──

  const closedGateCases: Array<{ flagKey: string; code: string; call: () => request.Test; status: 404 | 503 }> = [
    {
      flagKey: 'CHARACTER_PROFILE_CARD',
      code: 'CHARACTER_PROFILE_CARD_DISABLED',
      status: 503,
      call: () => get(owner, `/api/v1/works/${workId}/character-cards?ids=${characterA}`)
    },
    {
      flagKey: 'CHARACTER_MEMORY',
      code: 'CHARACTER_MEMORY_DISABLED',
      status: 404,
      call: () => post(owner, `${memoriesUrl(characterA)}/summary/rebuild`, {})
    },
    {
      flagKey: 'CHARACTER_BINDING_V2',
      code: 'CHARACTER_BINDING_DISABLED',
      status: 404,
      call: () => put(owner, `${characterUrl(characterA)}/profile-binding`, { binding_mode: 'merged' })
    },
    {
      flagKey: 'CHARACTER_DUET',
      code: 'CHARACTER_DUET_DISABLED',
      status: 404,
      call: () =>
        post(owner, `/api/v1/works/${workId}/duet/tasks`, {
          work_id: workId,
          chapter_id: chapterId,
          character_ids: [characterA, characterB]
        })
    },
    {
      flagKey: 'PLOT_CAUSAL',
      code: 'PLOT_CAUSAL_DISABLED',
      status: 404,
      call: () => get(owner, `/api/v1/works/${workId}/plot-tree/causal-checkup`)
    },
    {
      flagKey: 'CHARACTER_ARC',
      code: 'CHARACTER_ARC_DISABLED',
      status: 404,
      call: () => get(owner, `${characterUrl(characterA)}/arcs`)
    },
    {
      flagKey: 'RECOMMENDATION_V1',
      code: 'RECOMMENDATION_DISABLED',
      status: 404,
      call: () =>
        post(owner, `/api/v1/works/${workId}/recommend`, {
          text_window: '主角御剑飞行',
          work_tags: ['玄幻'],
          surface: 'editor',
          limit: 8
        })
    },
    {
      flagKey: 'PLOT_HOOKS',
      code: 'PLOT_HOOKS_DISABLED',
      status: 404,
      call: () => get(owner, `/api/v1/works/${workId}/hooks`)
    },
    {
      flagKey: 'PLOT_INFO_GAP',
      code: 'PLOT_INFO_GAP_DISABLED',
      status: 404,
      call: () => get(owner, `/api/v1/works/${workId}/plot-facts`)
    }
  ];

  it('关闭态：9 个门禁开关全部沿用既有错误码（8 项 404 + 人设卡 503）', async () => {
    for (const testCase of closedGateCases) {
      const response = await testCase.call().expect(testCase.status);
      expect(response.body.error.details.code).toBe(testCase.code);
    }
    // 其余 5 项（时序关系「入参被忽略」、子图注入「空子图」、合并读取「无 profile_source」、
    // 一致性角色规则「400 拒绝」、忽略状态「串联在 PLOT_CONSISTENCY 之后的 404 子开关码」）
    // 无独立门禁语义或需外层开关配合，单独在下方逐项用例验证。
    expect(BATCH4_SWITCHES).toHaveLength(14);
    expect(SENSITIVE_SWITCHES).toHaveLength(8);
  });

  // ── 逐开关「关闭 → PUT → 不重启生效 → DELETE → 回落」 ──

  it('CHARACTER_PROFILE_CARD（敏感）：关闭 503 且不落卡 → PUT → 不重启出卡 → DELETE → 503', async () => {
    const cardCount = () => scalar('SELECT count(*)::int AS n FROM character_profile_cards WHERE character_id = $1', [characterA]);
    await get(owner, `/api/v1/works/${workId}/character-cards?ids=${characterA}`).expect(503);
    expect(await cardCount()).toBe(0);

    const id = await enableSensitiveWorkFlag('CHARACTER_PROFILE_CARD');
    const cards = await get(owner, `/api/v1/works/${workId}/character-cards?ids=${characterA}`).expect(200);
    expect(Object.keys(cards.body.data.cards as Record<string, unknown>)).toEqual([characterA]);
    expect(await cardCount()).toBeGreaterThan(0);

    await revoke(id);
    const closedAgain = await get(owner, `/api/v1/works/${workId}/character-cards?ids=${characterA}`).expect(503);
    expect(closedAgain.body.error.details.code).toBe('CHARACTER_PROFILE_CARD_DISABLED');
  });

  it('CHARACTER_MEMORY（敏感）：关闭 404 且零事件 → PUT → 追加事件 200 → DELETE → 404', async () => {
    const eventCount = () => scalar('SELECT count(*)::int AS n FROM character_memory_events WHERE character_id = $1', [characterA]);
    await post(owner, memoriesUrl(characterA), {
      chapter_id: chapterId,
      event_type: 'experience',
      summary: '关闭态事件'
    }).expect(404);
    expect(await eventCount()).toBe(0);

    const id = await enableSensitiveWorkFlag('CHARACTER_MEMORY');
    const appended = await post(owner, memoriesUrl(characterA), {
      chapter_id: chapterId,
      event_type: 'experience',
      summary: '开启后事件'
    }).expect(200);
    expect(appended.body.data.character_id).toBe(characterA);
    expect(await eventCount()).toBe(1);

    await revoke(id);
    await post(owner, memoriesUrl(characterA), {
      chapter_id: chapterId,
      event_type: 'experience',
      summary: '回落事件'
    }).expect(404);
    expect(await eventCount()).toBe(1);
  });

  it('CHARACTER_BINDING_V2（敏感）：关闭写端点 404、读仍 200 → PUT → 绑定写入 → DELETE → 回落', async () => {
    const bindingCount = () => scalar('SELECT count(*)::int AS n FROM work_character_bindings WHERE character_id = $1', [characterA]);
    await put(owner, `${characterUrl(characterA)}/profile-binding`, { binding_mode: 'instance' }).expect(404);
    expect(await bindingCount()).toBe(0);
    // 读端点不受写开关影响（技术方案 §七口径）
    await get(owner, `${characterUrl(characterA)}/profile`).expect(200);

    const id = await enableSensitiveWorkFlag('CHARACTER_BINDING_V2');
    const saved = await put(owner, `${characterUrl(characterA)}/profile-binding`, {
      binding_mode: 'instance'
    }).expect(200);
    expect(saved.body.data).toMatchObject({ character_id: characterA, binding_mode: 'instance' });
    expect(await bindingCount()).toBe(1);

    await revoke(id);
    await put(owner, `${characterUrl(characterA)}/profile-binding`, { binding_mode: 'merged' }).expect(404);
    expect(await bindingCount()).toBe(1);
  });

  it('CHARACTER_TEMPORAL_RELATIONS（敏感）：关闭忽略区间 → PUT → 区间落库并按章过滤 → DELETE → 回落', async () => {
    const typeId = await createRelationType();
    const rangeOf = async (relationId: string) => {
      const rows = (await dataSource.query(
        'SELECT valid_range::text AS range FROM character_relations WHERE id = $1',
        [relationId]
      )) as Array<{ range: string | null }>;
      return rows[0]!.range;
    };

    const closed = await post(owner, relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 3,
      change_reason: '关闭态：区间应被忽略'
    }).expect(201);
    const closedId = closed.body.data.id as string;
    expect(await rangeOf(closedId)).toBeNull();
    // 关闭态按全书视图返回（不按章过滤）
    const closedList = await get(owner, `${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
    expect((closedList.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(closedId);

    const flagId = await enableSensitiveWorkFlag('CHARACTER_TEMPORAL_RELATIONS');
    await dataSource.query('DELETE FROM character_relations WHERE id = $1', [closedId]);
    const opened = await post(owner, relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 3,
      change_reason: '开启后：区间生效'
    }).expect(201);
    const openedId = opened.body.data.id as string;
    expect(await rangeOf(openedId)).not.toBeNull();
    // 首章 position=1 早于 valid_from=3 → 当前章节视图不返回该关系
    const openedList = await get(owner, `${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
    expect((openedList.body.data as Array<{ id: string }>).map((item) => item.id)).not.toContain(openedId);

    await revoke(flagId);
    const closedAgain = await get(owner, `${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
    expect((closedAgain.body.data as Array<{ id: string }>).map((item) => item.id)).toContain(openedId);
  });

  it('CHARACTER_DUET（敏感）：关闭 404 且零任务 → PUT → 建任务组 200 → DELETE → 404', async () => {
    const taskCount = () => scalar('SELECT count(*)::int AS n FROM ai_tasks WHERE work_id = $1', [workId]);
    const body = { work_id: workId, chapter_id: chapterId, character_ids: [characterA, characterB] };
    await post(owner, `/api/v1/works/${workId}/duet/tasks`, body).expect(404);
    expect(await taskCount()).toBe(0);

    const id = await enableSensitiveWorkFlag('CHARACTER_DUET');
    const group = await post(owner, `/api/v1/works/${workId}/duet/tasks`, body).expect(200);
    expect(group.body.data.id).toBeTruthy();
    expect(group.body.data.status).toBeTruthy();
    expect(await taskCount()).toBeGreaterThan(0);

    await revoke(id);
    await post(owner, `/api/v1/works/${workId}/duet/tasks`, body).expect(404);
  });

  it('AI_SUBGRAPH_INJECTION（敏感）：关闭返回空子图 → PUT → 不重启出节点 → DELETE → 回落', async () => {
    const body = { task_type: 'scene_write', focus_character_ids: [characterA] };
    const closed = await post(owner, `/api/v1/works/${workId}/subgraph/preview`, body).expect(200);
    expect(closed.body.data.nodes).toEqual([]);
    expect(closed.body.data.rendered).toBe('');

    const id = await enableSensitiveWorkFlag('AI_SUBGRAPH_INJECTION');
    const opened = await post(owner, `/api/v1/works/${workId}/subgraph/preview`, body).expect(200);
    expect((opened.body.data.nodes as Array<{ character_id: string }>).map((node) => node.character_id)).toContain(
      characterA
    );
    expect(opened.body.data.rendered.length).toBeGreaterThan(0);

    await revoke(id);
    const closedAgain = await post(owner, `/api/v1/works/${workId}/subgraph/preview`, body).expect(200);
    expect(closedAgain.body.data.nodes).toEqual([]);
  });

  it('CHARACTER_PROFILE_LINKING：关闭不合并无 profile_source → PUT → 合并视图出现 → DELETE → 回落', async () => {
    const entryId = await createGlobalCharacterEntry();
    await linkCharacter(characterA, entryId);

    const closed = await get(owner, characterUrl(characterA)).expect(200);
    expect(closed.body.data.character.profile_source).toBeUndefined();
    expect(closed.body.data.character.speech_style).toBeUndefined();

    const id = await enableWorkFlag('CHARACTER_PROFILE_LINKING');
    const opened = await get(owner, characterUrl(characterA)).expect(200);
    expect(opened.body.data.character.profile_source).toMatchObject({
      mode: 'linked',
      source_character_id: entryId
    });
    expect(opened.body.data.character.speech_style).toBe('慢条斯理');

    await revoke(id);
    const closedAgain = await get(owner, characterUrl(characterA)).expect(200);
    expect(closedAgain.body.data.character.profile_source).toBeUndefined();
    expect(closedAgain.body.data.character.speech_style).toBeUndefined();
  });

  it('PLOT_CAUSAL：关闭 404 → PUT → 体检 200 → DELETE → 404', async () => {
    await post(owner, `/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    await get(owner, `/api/v1/works/${workId}/plot-tree/causal-checkup`).expect(404);

    const id = await enableWorkFlag('PLOT_CAUSAL');
    const checkup = await get(owner, `/api/v1/works/${workId}/plot-tree/causal-checkup`).expect(200);
    expect(checkup.body.data.groups).toEqual([]);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/plot-tree/causal-checkup`).expect(404);
  });

  it('CHARACTER_ARC：关闭 404 → PUT → 弧光列表 200 → DELETE → 404', async () => {
    await get(owner, `${characterUrl(characterA)}/arcs`).expect(404);

    const id = await enableWorkFlag('CHARACTER_ARC');
    const listed = await get(owner, `${characterUrl(characterA)}/arcs`).expect(200);
    expect(listed.body.data).toEqual([]);

    await revoke(id);
    await get(owner, `${characterUrl(characterA)}/arcs`).expect(404);
  });

  it('RECOMMENDATION_V1：关闭 404 → PUT → 推荐 200（fail-open 空列表）→ DELETE → 404', async () => {
    const body = { text_window: '主角御剑飞行', work_tags: ['玄幻'], surface: 'editor', limit: 8 };
    await post(owner, `/api/v1/works/${workId}/recommend`, body).expect(404);

    const id = await enableWorkFlag('RECOMMENDATION_V1');
    const recommended = await post(owner, `/api/v1/works/${workId}/recommend`, body).expect(200);
    expect(Array.isArray(recommended.body.items ?? recommended.body.data?.items)).toBe(true);

    await revoke(id);
    await post(owner, `/api/v1/works/${workId}/recommend`, body).expect(404);
  });

  it('PLOT_CONSISTENCY_CHARACTER_RULES（敏感）：关闭 400 拒绝角色规则 → PUT → 检查 201 → DELETE → 回落', async () => {
    // 外层 PLOT_CONSISTENCY 属批次 2 只读开关，先按既有口径开启，才能验证子开关
    await enableWorkFlag('PLOT_CONSISTENCY');
    const body = { rules: ['character_alias_unregistered'] };

    const closed = await post(owner, consistencyUrl('/check'), body).expect(400);
    expect(closed.body.error.details.code).toBe('CONSISTENCY_CHARACTER_RULES_DISABLED');

    const id = await enableSensitiveWorkFlag('PLOT_CONSISTENCY_CHARACTER_RULES');
    const started = await post(owner, consistencyUrl('/check'), body).expect(201);
    expect(started.body.data.run.rules).toEqual(['character_alias_unregistered']);

    await revoke(id);
    const closedAgain = await post(owner, consistencyUrl('/check'), body).expect(400);
    expect(closedAgain.body.error.details.code).toBe('CONSISTENCY_CHARACTER_RULES_DISABLED');
  });

  it('PLOT_CONSISTENCY_IGNORES（敏感）：关闭 404 且零忽略行 → PUT → 列表 200 → DELETE → 404', async () => {
    await enableWorkFlag('PLOT_CONSISTENCY');
    const ignoreCount = () => scalar('SELECT count(*)::int AS n FROM consistency_ignores WHERE work_id = $1', [workId]);

    await get(owner, consistencyUrl('/ignores')).expect(404);
    await put(owner, consistencyUrl('/ignores'), {
      rule_code: 'chapter_empty',
      fingerprint: 'a'.repeat(64),
      status: 'ignored',
      reason: '关闭态不应落库'
    }).expect(404);
    expect(await ignoreCount()).toBe(0);

    const id = await enableSensitiveWorkFlag('PLOT_CONSISTENCY_IGNORES');
    const listed = await get(owner, consistencyUrl('/ignores')).expect(200);
    expect(listed.body.data.ignores).toEqual([]);
    await put(owner, consistencyUrl('/ignores'), {
      rule_code: 'chapter_empty',
      fingerprint: 'a'.repeat(64),
      status: 'ignored',
      reason: '开启态落库'
    }).expect(200);
    expect(await ignoreCount()).toBe(1);

    await revoke(id);
    await get(owner, consistencyUrl('/ignores')).expect(404);
  });

  it('PLOT_HOOKS：关闭 404 → PUT → 钩子列表 200 → DELETE → 404', async () => {
    await get(owner, `/api/v1/works/${workId}/hooks`).expect(404);

    const id = await enableWorkFlag('PLOT_HOOKS');
    const listed = await get(owner, `/api/v1/works/${workId}/hooks`).expect(200);
    expect(listed.body.data.hooks).toEqual([]);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/hooks`).expect(404);
  });

  it('PLOT_INFO_GAP：关闭 404 → PUT → 事实列表 200 → DELETE → 404', async () => {
    await get(owner, `/api/v1/works/${workId}/plot-facts`).expect(404);

    const id = await enableWorkFlag('PLOT_INFO_GAP');
    const listed = await get(owner, `/api/v1/works/${workId}/plot-facts`).expect(200);
    expect(listed.body.data.facts).toEqual([]);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/plot-facts`).expect(404);
  });

  // ── 敏感开关 D3 口径：422 三类 + 409 一次只开一个 ──

  it('敏感口径：禁 global / 缺 24h 到期 / 缺原因 → 422；第二个敏感开关同时开启 → 409', async () => {
    const global = await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'global',
      enabled: true,
      reason: '敏感开关走 global',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(422);
    expect(global.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN');

    const noExpiry = await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '缺到期时间'
    }).expect(422);
    expect(noExpiry.body.error.details.code).toBe('RUNTIME_FLAG_EXPIRY_REQUIRED');

    // 超过 24h 同样拒绝（D3「必须带 24h 到期」）
    const tooLong = await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '到期时间超过 24h',
      expires_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
    }).expect(422);
    expect(tooLong.body.error.details.code).toBe('RUNTIME_FLAG_EXPIRY_TOO_LONG');

    // 缺原因由契约 .min(4) 兜底（422）
    await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: ''
    }).expect(422);

    const first = await enableSensitiveWorkFlag('CHARACTER_MEMORY');
    const conflict = await putFlag(owner, {
      flag_key: 'PLOT_CONSISTENCY_IGNORES',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '第二个敏感开关',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(409);
    expect(conflict.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_CONFLICT');

    // 吊销后可开另一个（证明 409 只针对「同时开启」）
    await revoke(first);
    const second = await enableSensitiveWorkFlag('PLOT_CONSISTENCY_IGNORES');
    await revoke(second);
  });

  // ── 真实模型相关：未配置凭据回落 Mock 的既有装配不变 ──

  it('真实模型开关热更新不改变「未配置凭据回落 Mock」的装配路径', async () => {
    const [{ buildAiModelProvider }, { buildCharacterMapModelProvider }] = await Promise.all([
      import('../src/ai/real-ai-model.provider'),
      import('../src/character/character-map.real.provider')
    ]);
    const mockFallback = () => {
      // mode=openai 但没有凭据：既有装配必须回退 Mock（与开关状态无关）
      const chat = buildAiModelProvider({ mode: 'openai', mock: { latencyMs: 0 } });
      const map = buildCharacterMapModelProvider({ mode: 'openai', mock: { latencyMs: 0 } });
      return [chat.constructor.name, map.constructor.name];
    };

    expect(mockFallback()).toEqual(['MockAiModelProvider', 'MockCharacterMapModelProvider']);

    // 每次只开一个敏感开关（D3），逐个证明装配结果仍与开关无关（开关只决定能力入口）
    for (const flagKey of ['CHARACTER_MEMORY', 'AI_SUBGRAPH_INJECTION', 'CHARACTER_DUET']) {
      const id = await enableSensitiveWorkFlag(flagKey);
      try {
        expect(mockFallback()).toEqual(['MockAiModelProvider', 'MockCharacterMapModelProvider']);
      } finally {
        await revoke(id);
      }
    }
  });

  // ── 回归门槛 ──

  it('RUNTIME_FLAGS_ENABLED=false：运行态行不参与判定，env 仍是唯一来源', async () => {
    const { env } = await import('../src/config/env');
    await enableWorkFlag('PLOT_HOOKS');

    env.RUNTIME_FLAGS_ENABLED = false;
    try {
      // 表里有开启行，但开关关闭时行为与改造前一致：仍然 404
      await get(owner, `/api/v1/works/${workId}/hooks`).expect(404);
      env.PLOT_HOOKS = true;
      const byEnv = await get(owner, `/api/v1/works/${workId}/hooks`).expect(200);
      expect(byEnv.body.data.hooks).toEqual([]);
      env.PLOT_HOOKS = false;
    } finally {
      env.RUNTIME_FLAGS_ENABLED = true;
    }

    // 恢复运行态读取后，同一行重新生效（证明 false 分支确实短路、未污染快照）
    await get(owner, `/api/v1/works/${workId}/hooks`).expect(200);
  });
});
