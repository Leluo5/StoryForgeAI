import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuditLogEntity } from '../src/database/audit-log.entity';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('plot enhance endpoints (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;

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
      email: `plot-enhance-${randomUUID()}@example.com`,
      display_name: 'Enhance Author',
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
      title: '剧情增强作品',
      description: ''
    });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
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
  const put = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  const treeUrl = () => `/api/v1/works/${workId}/plot-tree`;

  async function createTreeWithNode(): Promise<{ nodeId: string }> {
    await post(treeUrl(), { title: '主线' }).expect(201);
    const created = await post(`${treeUrl()}/nodes`, {
      title: '开端',
      parent_id: null,
      position: { x: 0, y: 0 }
    }).expect(201);
    return { nodeId: created.body.data.node.id as string };
  }

  it('分支：创建、作用域读取、改名、排序与删除', async () => {
    const { nodeId } = await createTreeWithNode();
    const created = await post(`${treeUrl()}/branches`, {
      parent_node_id: nodeId,
      name: '支线A'
    }).expect(201);
    const branch = created.body.data.branches[0];
    expect(branch).toMatchObject({ name: '支线A', parent_node_id: nodeId, parent_branch_id: null });

    const scoped = await get(`${treeUrl()}?branch=${branch.id}`).expect(200);
    expect(scoped.body.data.branch_scope).toBe(branch.id);
    expect(scoped.body.data.mount_node).toMatchObject({ id: nodeId, title: '开端' });

    await patch(`${treeUrl()}/branches/${branch.id}`, { name: '支线B' }).expect(200);
    await put(`${treeUrl()}/branches/order`, {
      branches: [{ branch_id: branch.id, sort_order: 3 }]
    }).expect(200);

    const branchNode = await post(`${treeUrl()}/nodes`, {
      title: '分支节点',
      branch_id: branch.id,
      position: { x: 100, y: 0 }
    }).expect(201);
    await del(`${treeUrl()}/branches/${branch.id}`).expect(409);
    await del(`${treeUrl()}/nodes/${branchNode.body.data.node.id}`).expect(200);
    const deleted = await del(`${treeUrl()}/branches/${branch.id}`).expect(200);
    expect(deleted.body.data.branches).toHaveLength(0);
  });

  it('版本：建版、列表、对比与回滚', async () => {
    const { nodeId } = await createTreeWithNode();
    const first = await post(`${treeUrl()}/versions`, { note: 'v1' }).expect(201);
    expect(first.body.data.version).toMatchObject({ version_no: 1, change_type: 'manual' });

    await post(`${treeUrl()}/nodes`, { title: '新增', position: { x: 10, y: 10 } }).expect(201);
    const listed = await get(`${treeUrl()}/versions?limit=10`).expect(200);
    expect(listed.body.data.versions).toHaveLength(1);

    const diff = await get(`${treeUrl()}/versions/1/diff?against=current`).expect(200);
    expect(diff.body.data.added_nodes).toHaveLength(1);

    const rollback = await post(`${treeUrl()}/versions/1/rollback`, { confirm: true }).expect(200);
    expect(rollback.body.data).toMatchObject({
      changed: true,
      restored_to: 1,
      removed_nodes: 1,
      added_nodes: 0
    });
    const after = await get(treeUrl()).expect(200);
    expect(after.body.data.nodes.map((node: { id: string }) => node.id)).toEqual([nodeId]);
  });

  it('锚点：建立、列表、校验、反查与解除', async () => {
    const { nodeId } = await createTreeWithNode();
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    await dataSource.getRepository(ChapterEntity).update(
      { id: chapterId },
      {
        document: {
          type: 'doc',
          content: [
            { type: 'paragraph', attrs: { pid: 'p1' }, content: [{ type: 'text', text: '雨夜' }] }
          ]
        } as never
      }
    );

    const created = await post(`${treeUrl()}/nodes/${nodeId}/text-anchors`, {
      chapter_id: chapterId,
      paragraph_pid: 'p1',
      excerpt: '雨夜'
    }).expect(201);
    expect(created.body.data.created).toBe(true);
    const anchorId = created.body.data.anchor.id as string;

    const listed = await get(`${treeUrl()}/nodes/${nodeId}/text-anchors`).expect(200);
    expect(listed.body.data.anchors[0]).toMatchObject({ paragraph_pid: 'p1', status: 'active' });

    const validated = await post(`${treeUrl()}/nodes/${nodeId}/text-anchors/validate`).expect(200);
    expect(validated.body.data.anchors).toHaveLength(1);

    const refs = await get(`/api/v1/works/${workId}/chapters/${chapterId}/plot-node-refs`).expect(200);
    expect(refs.body.data.refs[0]).toMatchObject({ paragraph_pid: 'p1' });
    expect(refs.body.data.refs[0].nodes[0].node_id).toBe(nodeId);

    await del(`${treeUrl()}/nodes/${nodeId}/text-anchors/${anchorId}`).expect(200);
    const empty = await get(`${treeUrl()}/nodes/${nodeId}/text-anchors`).expect(200);
    expect(empty.body.data.anchors).toEqual([]);
  });

  it('角色建议：归属角色按专属优先返回', async () => {
    const { nodeId } = await createTreeWithNode();
    const [{ CharacterEntity }, { PlotNodeCharacterOwnerEntity }] = await Promise.all([
      import('../src/database/character.entity'),
      import('../src/database/plot-node-character-owner.entity')
    ]);
    const character = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: workId,
        name: '主角',
        name_key: '主角',
        identity: '侠客'
      })
    );
    await dataSource.getRepository(PlotNodeCharacterOwnerEntity).save(
      dataSource.getRepository(PlotNodeCharacterOwnerEntity).create({
        id: randomUUID(),
        work_id: workId,
        node_id: nodeId,
        character_id: character.id,
        is_exclusive: true
      })
    );

    const suggested = await get(`${treeUrl()}/nodes/${nodeId}/derivation-characters`).expect(200);
    expect(suggested.body.data.characters[0]).toMatchObject({
      character_id: character.id,
      name: '主角',
      one_line: '侠客',
      is_exclusive: true
    });
  });

  it('全链路：建树→分支隔离→版本→diff→回滚→导入 v1/v2→角色→锚点→审计', async () => {
    const sorted = (values: string[]) => [...values].sort();

    // 1) 建树：主线 A 与子节点 B
    await post(treeUrl(), { title: '全链路主线' }).expect(201);
    const nodeA = (
      await post(`${treeUrl()}/nodes`, { title: 'A', parent_id: null, position: { x: 0, y: 0 } }).expect(201)
    ).body.data.node.id as string;
    const nodeB = (
      await post(`${treeUrl()}/nodes`, { title: 'B', parent_id: nodeA, position: { x: 10, y: 0 } }).expect(201)
    ).body.data.node.id as string;

    // 2) 分支：挂 A 建一级分支，分支内建节点 C
    const branchId = (
      await post(`${treeUrl()}/branches`, { parent_node_id: nodeA, name: '全链路支线' }).expect(201)
    ).body.data.branches[0].id as string;
    const nodeC = (
      await post(`${treeUrl()}/nodes`, { title: 'C', branch_id: branchId, position: { x: 20, y: 0 } }).expect(201)
    ).body.data.node.id as string;

    // 3) 隔离：主线不含分支节点；分支视图只含 C 且挂载点为 A；导出可见全量
    const mainScope = await get(treeUrl()).expect(200);
    expect(sorted(mainScope.body.data.nodes.map((node: { id: string }) => node.id))).toEqual(
      sorted([nodeA, nodeB])
    );
    const branchScope = await get(`${treeUrl()}?branch=${branchId}`).expect(200);
    expect(branchScope.body.data.nodes.map((node: { id: string }) => node.id)).toEqual([nodeC]);
    expect(branchScope.body.data.mount_node).toMatchObject({ id: nodeA, title: 'A' });
    const fullExport = await get(`${treeUrl()}/export`).expect(200);
    expect(fullExport.body.data.nodes).toHaveLength(3);
    expect(fullExport.body.data.branches).toHaveLength(1);

    // 4) 版本：v1 打点 → 新增主线节点 D → diff → 回滚（节点 id 保持不变）
    await post(`${treeUrl()}/versions`, { note: 'v1' }).expect(201);
    const nodeD = (
      await post(`${treeUrl()}/nodes`, { title: 'D', parent_id: null, position: { x: 0, y: 90 } }).expect(201)
    ).body.data.node.id as string;

    const diff = await get(`${treeUrl()}/versions/1/diff?against=current`).expect(200);
    expect(diff.body.data.added_nodes.map((node: { id: string }) => node.id)).toEqual([nodeD]);

    const rollback = await post(`${treeUrl()}/versions/1/rollback`, { confirm: true }).expect(200);
    expect(rollback.body.data).toMatchObject({
      changed: true,
      restored_to: 1,
      removed_nodes: 1,
      added_nodes: 0
    });
    const restored = await get(treeUrl()).expect(200);
    expect(sorted(restored.body.data.nodes.map((node: { id: string }) => node.id))).toEqual(
      sorted([nodeA, nodeB])
    );
    const restoredBranch = await get(`${treeUrl()}?branch=${branchId}`).expect(200);
    expect(restoredBranch.body.data.nodes.map((node: { id: string }) => node.id)).toEqual([nodeC]);

    // 5) 导入 v1（仅主线，无分支）：整棵替换、id 重建，响应按当前 v3 口径
    const v1RootId = randomUUID();
    const importedV1 = await post(`${treeUrl()}/import`, {
      schema_version: 1,
      tree: { title: '导入 v1' },
      nodes: [
        { id: v1RootId, title: '导入主线根', sibling_order: 0 },
        { id: randomUUID(), parent_id: v1RootId, title: '导入主线子', sibling_order: 0 }
      ],
      links: [],
      groups: []
    }).expect(200);
    expect(importedV1.body.data.tree).toMatchObject({
      title: '导入 v1',
      source: 'import',
      schema_version: 3
    });
    expect(importedV1.body.data.nodes).toHaveLength(2);
    expect(importedV1.body.data.branches).toEqual([]);

    // 6) 导出恒为 v3（M3c-6 因果字段）；再导入 v2（含分支），分支视图可用
    const exported = await get(`${treeUrl()}/export`).expect(200);
    expect(exported.body.data.schema_version).toBe(3);
    expect(exported.body.data.branches).toEqual([]);

    const v2MainKey = randomUUID();
    const v2BranchKey = randomUUID();
    const importedV2 = await post(`${treeUrl()}/import`, {
      schema_version: 2,
      tree: { title: '导入 v2' },
      nodes: [
        { id: v2MainKey, title: 'v2 主线', sibling_order: 0 },
        { id: randomUUID(), title: 'v2 分支节点', branch_id: v2BranchKey, sibling_order: 0 }
      ],
      links: [],
      groups: [],
      branches: [{ id: v2BranchKey, parent_node_id: v2MainKey, name: 'v2 分支', sort_order: 0 }]
    }).expect(200);
    expect(importedV2.body.data.branches).toHaveLength(1);
    const v2BranchId = importedV2.body.data.branches[0].id as string;
    const v2MainNodeId = (
      importedV2.body.data.nodes.find((node: { title: string }) => node.title === 'v2 主线') as { id: string }
    ).id;
    const v2BranchScope = await get(`${treeUrl()}?branch=${v2BranchId}`).expect(200);
    expect(v2BranchScope.body.data.nodes).toHaveLength(1);

    // 7) 角色：设置节点归属后，推衍角色建议按专属优先返回
    const { CharacterEntity } = await import('../src/database/character.entity');
    const character = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: workId,
        name: '全链路主角',
        name_key: '全链路主角',
        identity: '剑客'
      })
    );
    await put(`${treeUrl()}/nodes/${v2MainNodeId}/owners`, {
      owners: [{ character_id: character.id, is_exclusive: true }]
    }).expect(200);
    const suggested = await get(`${treeUrl()}/nodes/${v2MainNodeId}/derivation-characters`).expect(200);
    expect(suggested.body.data.characters[0]).toMatchObject({
      character_id: character.id,
      name: '全链路主角',
      is_exclusive: true
    });

    // 8) 锚点：正文段落建立锚点、列表校验与章节反查
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    await dataSource.getRepository(ChapterEntity).update(
      { id: chapterId },
      {
        document: {
          type: 'doc',
          content: [
            { type: 'paragraph', attrs: { pid: 'p1' }, content: [{ type: 'text', text: '雨夜' }] }
          ]
        } as never
      }
    );
    const anchor = await post(`${treeUrl()}/nodes/${v2MainNodeId}/text-anchors`, {
      chapter_id: chapterId,
      paragraph_pid: 'p1',
      excerpt: '雨夜'
    }).expect(201);
    expect(anchor.body.data.created).toBe(true);
    const validated = await post(`${treeUrl()}/nodes/${v2MainNodeId}/text-anchors/validate`).expect(200);
    expect(validated.body.data.anchors).toHaveLength(1);
    const refs = await get(`/api/v1/works/${workId}/chapters/${chapterId}/plot-node-refs`).expect(200);
    expect(refs.body.data.refs[0].nodes[0].node_id).toBe(v2MainNodeId);

    // 9) 审计：分支、版本、回滚、导入、归属、锚点关键动作均落库
    const logs = await dataSource.getRepository(AuditLogEntity).find();
    const actions = new Set(
      logs.filter((log) => log.detail?.work_id === workId).map((log) => log.action)
    );
    expect([...actions]).toEqual(
      expect.arrayContaining([
        'plot_tree_create',
        'plot_branch_create',
        'plot_version_create',
        'plot_version_rollback',
        'plot_tree_import',
        'plot_node_owners_set',
        'plot_anchor_create'
      ])
    );
  });

  it('未登录读取 401，写入缺 CSRF 403', async () => {
    await request(app.getHttpServer()).get(`${treeUrl()}/versions`).expect(401);
    await request(app.getHttpServer())
      .post(`${treeUrl()}/versions`)
      .set('Cookie', [session.cookie, session.csrf])
      .send({ note: 'x' })
      .expect(403);
  });
});
