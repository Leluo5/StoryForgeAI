import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T12 因果链接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/因果链体检设计.md §5.2 接口表、03-任务规划 T12。
// 覆盖：开关关闭两端点 404；未登录 401 / 缺 CSRF 403；建连线带因果类型；
// PATCH 连线因果类型；跨分支因果 409 且不写入；体检 C-01/C-03/C-04 与分支分组；
// 节点 PATCH 只合并 attributes（G-13）；导出 v3 与导入 v3 保留因果字段（G-08）。
// 纯规则（C-01–C-05 全量组合）已在 src/plot/plot-causal-checkup.test.ts 覆盖。

describe('plot causal endpoints (M3c-6 T12, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalCausal: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalCausal = env.PLOT_CAUSAL;
    env.PLOT_CAUSAL = true;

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
    const { env } = await import('../src/config/env');
    env.PLOT_CAUSAL = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CAUSAL = originalCausal;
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
      email: `plot-causal-${randomUUID()}@example.com`,
      display_name: 'Causal Author',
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

    const created = await new WorkService(dataSource).create(authorId, {
      title: '因果作品',
      description: ''
    });
    workId = created.work.id;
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

  const treeUrl = () => `/api/v1/works/${workId}/plot-tree`;
  const linksUrl = () => `${treeUrl()}/links`;
  const linkUrl = (linkId: string) => `${linksUrl()}/${linkId}`;
  const checkupUrl = () => `${treeUrl()}/causal-checkup`;

  interface Seeded {
    treeVersion: number;
    nodes: Record<'A' | 'B' | 'C', string>;
    links: Record<'ab' | 'ba', string>;
    branchId: string;
    branchNodeId: string;
  }

  async function seedTree(): Promise<Seeded> {
    const tree = await post(treeUrl(), { title: '因果树' }).expect(201);
    let version = tree.body.data.tree.version as number;

    async function addNode(title: string, content: string, attributes: Record<string, unknown> = {}, branchId?: string) {
      const created = await post(`${treeUrl()}/nodes`, {
        title,
        content,
        attributes,
        position: { x: 0, y: 0 },
        ...(branchId ? { branch_id: branchId } : {}),
        expected_version: version
      }).expect(201);
      version = created.body.data.version as number;
      return created.body.data.node.id as string;
    }

    const A = await addNode('A', '', { time_point: '第一夜' });
    const B = await addNode('B', '结果正文');
    const C = await addNode('C', '节点 C');

    // 因果连线：A ↔ B（成环），两端同主线
    const ab = await post(linksUrl(), {
      source_id: A,
      target_id: B,
      type: 'linear',
      causal_type: 'cause',
      expected_version: version
    }).expect(201);
    version = ab.body.data.version as number;
    const ba = await post(linksUrl(), {
      source_id: B,
      target_id: A,
      type: 'linear',
      causal_type: 'cause',
      expected_version: version
    }).expect(201);
    version = ba.body.data.version as number;

    // 分支：挂主线 A，节点属于分支
    const branch = await post(`${treeUrl()}/branches`, {
      parent_node_id: A,
      name: '支线甲',
      expected_version: version
    }).expect(201);
    version = branch.body.data.version as number;
    // 分支创建响应只返回 branches + version，createdId 仅用于审计；按名称取新分支 id
    const branchId = (branch.body.data.branches as Array<{ id: string; name: string }>).find(
      (item) => item.name === '支线甲'
    )!.id;
    const branchNodeId = await addNode('A-支线', '支线正文', {}, branchId);

    return {
      treeVersion: version,
      nodes: { A, B, C },
      links: { ab: ab.body.data.link.id as string, ba: ba.body.data.link.id as string },
      branchId,
      branchNodeId
    };
  }

  it('开关关闭时 PATCH 连线与体检均 404 PLOT_CAUSAL_DISABLED', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_CAUSAL = false;
    const seeded = await seedTree();
    const offPatch = await patch(linkUrl(seeded.links.ab), { causal_type: 'block' }).expect(404);
    expect(offPatch.body.error.details.code).toBe('PLOT_CAUSAL_DISABLED');
    const offCheckup = await get(checkupUrl()).expect(404);
    expect(offCheckup.body.error.details.code).toBe('PLOT_CAUSAL_DISABLED');
  });

  it('按作者灰度：全局关闭时名单命中可用、未命中 404', async () => {
    const { env } = await import('../src/config/env');
    const injectedIds = env.PLOT_GRAY_AUTHOR_IDS;
    const seeded = await seedTree();
    try {
      env.PLOT_CAUSAL = false;
      env.PLOT_GRAY_AUTHOR_IDS = [authorId];
      const allowed = await get(checkupUrl()).expect(200);
      expect(Array.isArray(allowed.body.data.groups)).toBe(true);
      // 名单命中同时放开写端点
      await patch(linkUrl(seeded.links.ab), { causal_type: 'block' }).expect(200);

      env.PLOT_GRAY_AUTHOR_IDS = [randomUUID()];
      const denied = await get(checkupUrl()).expect(404);
      expect(denied.body.error.details.code).toBe('PLOT_CAUSAL_DISABLED');
    } finally {
      env.PLOT_GRAY_AUTHOR_IDS = injectedIds;
      env.PLOT_CAUSAL = true;
    }
  });

  it('未登录 401，写入缺 CSRF 403', async () => {
    const seeded = await seedTree();
    await request(app.getHttpServer()).get(checkupUrl()).expect(401);
    await request(app.getHttpServer())
      .patch(linkUrl(seeded.links.ab))
      .set('Cookie', [session.cookie, session.csrf])
      .send({ causal_type: 'block' })
      .expect(403);
  });

  it('建连线带因果类型，PATCH 可改可清，非法类型 422', async () => {
    const seeded = await seedTree();
    const updated = await patch(linkUrl(seeded.links.ab), {
      causal_type: 'block',
      label: '阻断线',
      expected_version: seeded.treeVersion
    }).expect(200);
    expect(updated.body.data.link.causal_type).toBe('block');
    expect(updated.body.data.link.label).toBe('阻断线');

    const cleared = await patch(linkUrl(seeded.links.ab), { causal_type: null }).expect(200);
    expect(cleared.body.data.link.causal_type).toBeNull();

    await patch(linkUrl(seeded.links.ab), { causal_type: 'because' }).expect(422);
    await patch(linkUrl(seeded.links.ab), {}).expect(422);
    await patch(linkUrl(randomUUID()), { causal_type: 'cause' }).expect(404);
  });

  it('跨分支因果连线 409 PLOT_CAUSAL_BRANCH_MISMATCH 且不写入', async () => {
    const seeded = await seedTree();
    const before = await get(treeUrl()).expect(200);
    const beforeLinks = (before.body.data.links as Array<{ id: string }>).length;
    const response = await post(linksUrl(), {
      source_id: seeded.nodes.B,
      target_id: seeded.branchNodeId,
      type: 'non_linear',
      causal_type: 'cause',
      expected_version: seeded.treeVersion
    }).expect(409);
    expect(response.body.error.details.code).toBe('PLOT_CAUSAL_BRANCH_MISMATCH');

    const after = await get(treeUrl()).expect(200);
    expect((after.body.data.links as Array<{ id: string }>).length).toBe(beforeLinks);
  });

  it('体检检出 C-01 因果环、C-04 因未落笔，且默认覆盖主线与分支', async () => {
    const seeded = await seedTree();
    await patch(`${treeUrl()}/nodes/${seeded.nodes.C}`, {
      attributes: { causal_role: 'effect' },
      expected_version: seeded.treeVersion
    }).expect(200);

    const response = await get(checkupUrl()).expect(200);
    const codes = (response.body.data.groups as Array<{ issues: Array<{ code: string }> }>)
      .flatMap((group) => group.issues.map((issue) => issue.code));
    expect(codes).toContain('C-01');
    expect(codes).toContain('C-03');
    expect(codes).toContain('C-04');
    // 主线必然在分组内（branch_id 为 null）
    const groups = response.body.data.groups as Array<{ branch_id: string | null }>;
    expect(groups.some((group) => group.branch_id === null)).toBe(true);

    // 指定分支只检查该分支
    const scoped = await get(`${checkupUrl()}?branch_id=${seeded.branchId}`).expect(200);
    const scopedGroups = scoped.body.data.groups as Array<{ branch_id: string | null }>;
    expect(scopedGroups.every((group) => group.branch_id === seeded.branchId)).toBe(true);
    await get(`${checkupUrl()}?branch_id=${randomUUID()}`).expect(404);
  });

  it('节点 PATCH 只合并 attributes，保留 time_point（G-13）', async () => {
    const seeded = await seedTree();
    const patched = await patch(`${treeUrl()}/nodes/${seeded.nodes.A}`, {
      attributes: { causal_role: 'cause' },
      expected_version: seeded.treeVersion
    }).expect(200);
    expect(patched.body.data.node.attributes).toMatchObject({
      time_point: '第一夜',
      causal_role: 'cause'
    });
  });

  it('导出 v3 保留 causal_type，导入 v3 后仍保留（G-08）', async () => {
    const seeded = await seedTree();
    const exported = await get(`${treeUrl()}/export`).expect(200);
    expect(exported.body.data.schema_version).toBe(3);
    const exportedLink = (exported.body.data.links as Array<{ source_id: string; causal_type: string | null }>)
      .find((link) => link.source_id === seeded.nodes.A && link.causal_type === 'cause');
    expect(exportedLink).toBeDefined();

    await post(`${treeUrl()}/import`, exported.body.data).expect(200);
    const imported = await get(treeUrl()).expect(200);
    const causalLinks = (imported.body.data.links as Array<{ causal_type: string | null }>)
      .filter((link) => link.causal_type !== null);
    expect(causalLinks.length).toBeGreaterThanOrEqual(2);
  });
});
