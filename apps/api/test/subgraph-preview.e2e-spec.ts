import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-7 T07 子图预览 e2e（真实 PostgreSQL）
// 真源：技术方案 §7.1/§7.3、任务规划 T07、门禁 G3
// 覆盖：未登录 401；四种任务类型的策略与结构；跨作品 404；开关关闭返回空子图（D14）；
// 参数越界 422；无种子仍 200 且 reasons=[no_seed]（D07）；渲染文本只含库内字段。
describe('subgraph preview (M3c-7 T07, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let otherAuthorWorkId: string;
  let focusId: string;
  let loverId: string;
  let enemyId: string;
  // P2（ally）链路 a—中间人—b：E 不因 P2 入图，用于断言 meta.strategy 与实际执行一致
  let p2LeftId: string;
  let p2MiddleId: string;
  let p2RightId: string;
  let soloId: string;
  // 策略 D：同阵营两名成员 + 另一阵营成员（只做成员诱导，不跨阵营）
  let factionMemberAId: string;
  let factionMemberBId: string;
  let factionOutsiderId: string;
  let switchedOriginal: boolean | null = null;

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

    // 默认开关关闭：本文件整体打开，仅「开关关闭」用例临时关闭
    const { env } = await import('../src/config/env');
    switchedOriginal = env.AI_SUBGRAPH_INJECTION;
    env.AI_SUBGRAPH_INJECTION = true;
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    if (switchedOriginal !== null) {
      const { env } = await import('../src/config/env');
      env.AI_SUBGRAPH_INJECTION = switchedOriginal;
    }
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
      email: `subgraph-${randomUUID()}@example.com`,
      display_name: 'Subgraph Author',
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
    const created = await workService.create(authorId, { title: '子图作品', description: '' });
    workId = created.work.id;

    // 另一作者的作品：当前 session 访问应 404（跨作品不进入，D11）
    const otherAuthor = await dataSource.getRepository(AuthorEntity).save({
      email: `subgraph-other-${randomUUID()}@example.com`,
      display_name: 'Other Author',
      password_hash: passwordHash
    });
    otherAuthorWorkId = (await workService.create(otherAuthor.id, { title: '别人的作品', description: '' })).work.id;

    focusId = await createCharacter('沈砚', {
      identity: '青云宗首徒',
      personality: '冷静、护短、寡言'
    });
    loverId = await createCharacter('叶秋', {
      identity: '药阁弟子',
      personality: '温和、谨慎'
    });
    enemyId = await createCharacter('裴烬', { identity: '敌国暗探', personality: '阴鸷、多疑' });
    await createRelation(focusId, loverId, 'emotion_lover');
    await createRelation(focusId, enemyId, 'camp_nemesis');

    p2LeftId = await createCharacter('苏合', { identity: '商队领队', personality: '圆滑' });
    p2MiddleId = await createCharacter('周济', { identity: '驿站掌柜', personality: '热心' });
    p2RightId = await createCharacter('白芨', { identity: '游医', personality: '寡言' });
    await createRelation(p2LeftId, p2MiddleId, 'camp_ally');
    await createRelation(p2MiddleId, p2RightId, 'camp_ally');
    soloId = await createCharacter('孤鸿', { identity: '独行剑客', personality: '冷僻' });

    // 策略 D（阵营切片）：同一阵营两名成员 + 另一阵营一名成员，用于验证成员诱导与跨阵营隔离
    factionMemberAId = await createCharacter(
      '赵一',
      { identity: '青云宗执事', personality: '沉稳' },
      '青云宗'
    );
    factionMemberBId = await createCharacter(
      '钱二',
      { identity: '青云宗弟子', personality: '跳脱' },
      '青云宗'
    );
    factionOutsiderId = await createCharacter(
      '孙三',
      { identity: '天机阁谋士', personality: '缜密' },
      '天机阁'
    );
    await createRelation(factionMemberAId, factionMemberBId, 'kinship_sibling');
    await createRelation(factionMemberAId, factionOutsiderId, 'kinship_sibling');
  }

  async function createCharacter(
    name: string,
    profile: { identity: string; personality: string },
    faction?: string
  ): Promise<string> {
    const { CharacterEntity } = await import('../src/database/character.entity');
    const repo = dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: name,
        identity: profile.identity,
        personality: profile.personality,
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1,
        faction: faction ?? null
      })
    );
    return saved.id;
  }

  async function createRelation(sourceId: string, targetId: string, typeCode: string): Promise<void> {
    const [{ CharacterRelationTypeEntity }, { CharacterRelationEntity }] = await Promise.all([
      import('../src/database/character-relation-type.entity'),
      import('../src/database/character-relation.entity')
    ]);
    const type = await dataSource
      .getRepository(CharacterRelationTypeEntity)
      .findOneByOrFail({ work_id: workId, code: typeCode });
    const repo = dataSource.getRepository(CharacterRelationEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        source_id: sourceId,
        target_id: targetId,
        type_id: type.id,
        directed: type.directed,
        pair_key: [sourceId, targetId].sort().join(':'),
        label: type.label,
        reverse_label: type.reverse_label,
        color: '#888888',
        line_style: 'solid',
        tag: type.label,
        origin: 'manual'
      })
    );
  }

  const previewUrl = (targetWorkId: string) => `/api/v1/works/${targetWorkId}/subgraph/preview`;

  const post = (url: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('X-CSRF-Token', session.token)
      .send(body);

  it('未登录返回 401', async () => {
    await request(app.getHttpServer())
      .post(previewUrl(workId))
      .send({ task_type: 'scene_write' })
      .expect(401);
  });

  it('四种任务类型均返回完整结构，策略分别为 E/E/B/C', async () => {
    const cases: Array<{ task: string; strategy: string; focus: string[] }> = [
      { task: 'scene_write', strategy: 'E', focus: [focusId] },
      { task: 'plot_derive', strategy: 'E', focus: [focusId] },
      { task: 'roleplay', strategy: 'B', focus: [focusId] },
      { task: 'duet', strategy: 'C', focus: [focusId, loverId] }
    ];

    for (const item of cases) {
      const response = await post(previewUrl(workId), {
        task_type: item.task,
        focus_character_ids: item.focus
      }).expect(200);
      const data = response.body.data;
      expect(data.meta.strategy).toBe(item.strategy);
      expect(data.meta.task_type).toBe(item.task);
      expect(data.meta.seed_ids.length).toBeGreaterThan(0);
      expect(data.meta.node_count).toBe(data.nodes.length);
      expect(data.meta.edge_count).toBe(data.edges.length);
      expect(typeof data.rendered).toBe('string');
    }

    const scene = await post(previewUrl(workId), {
      task_type: 'scene_write',
      focus_character_ids: [focusId]
    }).expect(200);
    // scene_write 只取焦点 + P0/P1 硬关系：恋人（P0）与宿敌（P1）都应在图内
    expect(scene.body.data.nodes.map((node: { name: string }) => node.name).sort()).toEqual(
      ['叶秋', '沈砚', '裴烬'].sort()
    );
    expect(scene.body.data.rendered).toContain('【在场角色人设】');
    expect(scene.body.data.rendered).toContain('【关系约束】');
    expect(scene.body.data.rendered).toContain('【硬禁止】');
    expect(scene.body.data.meta.budget).toBe(600);
  });

  it('duet 的 meta.strategy 与实际执行一致：C 走 BFS 最短路径，P2 链路入图', async () => {
    const response = await post(previewUrl(workId), {
      task_type: 'duet',
      focus_character_ids: [p2LeftId, p2RightId]
    }).expect(200);
    const data = response.body.data;

    expect(data.meta.strategy).toBe('C');
    expect(data.meta.seed_ids).toEqual([p2LeftId, p2RightId]);
    // C：苏合—周济—白芨 的 P2 最短路径必须入图（3 点 2 边），meta 声称 C 与实际一致
    expect(data.nodes.map((node: { name: string }) => node.name).sort()).toEqual(
      ['苏合', '周济', '白芨'].sort()
    );
    expect(data.edges).toHaveLength(2);
  });

  it('duet 无路径时仅两点无边，meta.strategy 仍为 C（边界）', async () => {
    const response = await post(previewUrl(workId), {
      task_type: 'duet',
      focus_character_ids: [p2LeftId, soloId]
    }).expect(200);
    const data = response.body.data;

    expect(data.meta.strategy).toBe('C');
    expect(data.nodes.map((node: { name: string }) => node.name).sort()).toEqual(
      ['苏合', '孤鸿'].sort()
    );
    expect(data.edges).toEqual([]);
    expect(data.meta.reasons).toEqual([]);
  });

  it('策略 D：faction_names 非空即走 D，只取同阵营成员与成员集内部边', async () => {
    const response = await post(previewUrl(workId), {
      task_type: 'scene_write',
      faction_names: ['青云宗']
    }).expect(200);
    const data = response.body.data;

    expect(data.meta.strategy).toBe('D');
    expect(data.meta.task_type).toBe('scene_write');
    expect(data.meta.seed_ids).toEqual([factionMemberAId, factionMemberBId]);
    expect(data.nodes.map((node: { name: string }) => node.name)).toEqual(['赵一', '钱二']);
    expect(data.nodes.every((node: { is_seed: boolean }) => node.is_seed)).toBe(true);
    // 只保留成员之间的边：赵一—孙三（跨阵营）不入图
    expect(data.edges).toHaveLength(1);
    expect(data.meta.edge_count).toBe(data.edges.length);
    expect(data.meta.reasons).toEqual([]);
  });

  it('策略 D：faction_names 为空不触发 D，scene_write 仍按 E 执行（回归）', async () => {
    const response = await post(previewUrl(workId), {
      task_type: 'scene_write',
      focus_character_ids: [focusId],
      faction_names: []
    }).expect(200);

    expect(response.body.data.meta.strategy).toBe('E');
    expect(response.body.data.meta.seed_ids).toEqual([focusId]);
  });

  it('策略 D：无匹配阵营返回 no_seed，meta.strategy 仍为 D', async () => {
    const response = await post(previewUrl(workId), {
      task_type: 'scene_write',
      faction_names: ['血刀门']
    }).expect(200);

    expect(response.body.data.nodes).toEqual([]);
    expect(response.body.data.meta.strategy).toBe('D');
    expect(response.body.data.meta.reasons).toEqual(['no_seed']);
  });

  it('策略 D：faction_names 超过 3 个或含空白项返回 422', async () => {
    await post(previewUrl(workId), {
      task_type: 'scene_write',
      faction_names: ['甲', '乙', '丙', '丁']
    }).expect(422);
    await post(previewUrl(workId), {
      task_type: 'scene_write',
      faction_names: ['   ']
    }).expect(422);
  });

  it('extras：仅 extra_focus_ids 也能成种子，条目原样透传，meta 如实回报', async () => {
    const entryId = randomUUID();
    const response = await post(previewUrl(workId), {
      task_type: 'scene_write',
      extra_focus_ids: [soloId],
      extra_entry_ids: [entryId]
    }).expect(200);
    const data = response.body.data;

    expect(data.meta.strategy).toBe('E');
    expect(data.meta.seed_ids).toEqual([soloId]);
    expect(data.meta.extra_focus_ids).toEqual([soloId]);
    expect(data.meta.extra_entry_ids).toEqual([entryId]);
    expect(data.meta.reasons).toEqual([]);
    expect(data.nodes.map((node: { name: string }) => node.name)).toEqual(['孤鸿']);
    expect(data.nodes[0].is_seed).toBe(true);
  });

  it('extras：与显式焦点并存时原种子在前，extras 后置且参与 1 跳；未知 id 忽略', async () => {
    const unknown = randomUUID();
    const response = await post(previewUrl(workId), {
      task_type: 'scene_write',
      focus_character_ids: [focusId],
      extra_focus_ids: [enemyId, unknown]
    }).expect(200);
    const data = response.body.data;

    expect(data.meta.seed_ids).toEqual([focusId, enemyId]);
    expect(data.meta.extra_focus_ids).toEqual([enemyId]);
    // 原焦点沈砚的 P0 恋人叶秋仍按 E 入图（无 extras 回归路径不变）
    expect(data.nodes.map((node: { name: string }) => node.name).sort()).toEqual(
      ['叶秋', '沈砚', '裴烬'].sort()
    );
  });

  it('extras：extra_focus_ids 超过 3 个或非 uuid 返回 422', async () => {
    await post(previewUrl(workId), {
      task_type: 'scene_write',
      extra_focus_ids: [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    }).expect(422);
    await post(previewUrl(workId), {
      task_type: 'scene_write',
      extra_entry_ids: ['not-a-uuid']
    }).expect(422);
  });

  it('跨作品返回 404，不泄露资源存在性（D11）', async () => {
    await post(previewUrl(otherAuthorWorkId), {
      task_type: 'scene_write',
      focus_character_ids: [focusId]
    }).expect(404);
  });

  it('参数越界返回 422（预算只能是 300/400/600/800）', async () => {
    await post(previewUrl(workId), { task_type: 'scene_write', budget: 500 }).expect(422);
    await post(previewUrl(workId), { task_type: 'chat' }).expect(422);
  });

  it('无种子时仍 200 并标记 no_seed（D07）', async () => {
    const response = await post(previewUrl(workId), { task_type: 'duet' }).expect(200);
    expect(response.body.data.nodes).toEqual([]);
    expect(response.body.data.edges).toEqual([]);
    expect(response.body.data.rendered).toBe('');
    expect(response.body.data.meta.reasons).toEqual(['no_seed']);

    // 边界：duet 只有一名焦点同样无种子
    const oneFocus = await post(previewUrl(workId), {
      task_type: 'duet',
      focus_character_ids: [focusId]
    }).expect(200);
    expect(oneFocus.body.data.meta.seed_ids).toEqual([]);
    expect(oneFocus.body.data.meta.reasons).toEqual(['no_seed']);
  });

  it('开关关闭返回空子图且不查图谱（D14）', async () => {
    const { env } = await import('../src/config/env');
    const original = env.AI_SUBGRAPH_INJECTION;
    env.AI_SUBGRAPH_INJECTION = false;
    try {
      const response = await post(previewUrl(workId), {
        task_type: 'scene_write',
        focus_character_ids: [focusId]
      }).expect(200);
      expect(response.body.data).toMatchObject({
        nodes: [],
        edges: [],
        rendered: '',
        meta: { node_count: 0, edge_count: 0, used: 0, reasons: [] }
      });
    } finally {
      env.AI_SUBGRAPH_INJECTION = original;
    }
  });
});
