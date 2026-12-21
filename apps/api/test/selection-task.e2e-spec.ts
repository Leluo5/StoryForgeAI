/**
 * M-Ed-2 选区 AI（T22）后端 API E2E：真实 Nest + 真实 PostgreSQL。
 *
 * 覆盖 03-任务规划 T22 的验收标准（D13–D19）：
 * 1. 发起 → 201 + task_id
 * 2. 相同幂等键再次发起 → 200 且同一 task_id
 * 3. 选区超长 / continue 带选区 / 其他 mode 无选区 → 均 422 且 code 正确
 * 4. base_version 不匹配 → 409 CHAPTER_VERSION_CONFLICT 并带 current_version
 * 5. 同章节已有 queued 的 editor 任务 → 409 TASK_RUNNING
 * 6. 接受候选 → 正文变更 + version+1 + revision_sets.status='resolved' + result_revision_set_id 回填
 * 7. 接受已消费候选（base_version 已推进）→ 409 CANDIDATE_ALREADY_CONSUMED
 * 8. 重复接受同一候选（同 base_version）→ 幂等，正文只写一次
 * 9. reject → 204 且零写入（不建修订集、不写正文、不写审计）
 * 10. cancel → 202 且后续 accept → 409 TASK_CANCELLED
 *
 * 候选来源策略（成本/可靠性权衡）：
 * 不启动 BullMQ Worker，而是在用例内直接往 ai_task_events 插一行 type='candidate' 事件。
 * 理由：候选事件结构由 ai-task.processor 的 editor 分支写入，字段完全可控；走真实 worker 需
 * 依赖 Redis 在线 + 轮询任务终态，在内存受限环境下既慢又不稳。而接受/拒绝/取消三条路径的
 * 唯一输入就是这条事件行，直插即可确定性覆盖。
 * 本文件仍真实打 Nest HTTP 层（session/csrf/zod/幂等/事务），只有 worker 执行段被短路。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { Response as SuperTestResponse } from 'superagent';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// ── 测试夹具 ──

/** 章节正文文本（bootstrap 阶段由 M1 变更保存接口写入；新章节默认为空文档） */
const CHAPTER_TEXT = '夜色渐深';
/** 选区：ProseMirror 位置 2..4，对应正文第 2–3 字「色渐」；doc.content.size = 4 字 + 2 段落边界 = 6 */
const SELECTION = { from: 2, to: 4, selection_text: '色渐' };
/** 候选改写文本：接受后正文必须包含它 */
const CANDIDATE_TEXT = '夜色愈发深沉了';
/** 测试作者口令（哈希只算一次，见 authorPasswordHash） */
const AUTHOR_PASSWORD = 'correct horse';

const hash = (document: unknown): string =>
  createHash('sha256').update(JSON.stringify(document)).digest('hex');

interface ChapterRow {
  version: number;
  document: unknown;
  content_hash: string;
}

interface Client {
  app: INestApplication;
  dataSource: DataSource;
  sessionCookie: string;
  csrfCookie: string;
  csrfToken: string;
  workId: string;
  chapterId: string;
  authorId: string;
}

describe('editor selection AI task flow (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let ctx: Client;
  let chapterId: string;
  /**
   * 固定口令哈希：argon2id 的 hash/verify 是内存最重的两步，而本机可用内存仅 4MB。
   * 全文件只算一次（beforeAll），所有用例复用同一口令值；每条用例登录仍需 verify 一次。
   */
  let authorPasswordHash: string;

  // ── 读库/读接口辅助 ──

  /** 直接读库的当前章节行（用例按实际版本发起请求） */
  async function readChapter(): Promise<ChapterRow> {
    const [row] = await dataSource.query(
      'SELECT version, document, content_hash FROM chapters WHERE id = $1', [chapterId]
    );
    return row as ChapterRow;
  }

  /** 业务错误断言：返回 { error: { code, message, details } } 中的 details 平铺包 */
  function expectBusinessCode(res: SuperTestResponse, code: string): Record<string, unknown> {
    const error = res.body.error as { code?: string; message?: string; details?: Record<string, unknown> };
    // HttpEnvelopeFilter：全局 code 按 HTTP 状态推导，业务码落在 message
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe(code);
    return { ...(error.details ?? {}) } as Record<string, unknown>;
  }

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
    const { PasswordService } = await import('../src/auth/password.service');
    authorPasswordHash = await new PasswordService().hash(AUTHOR_PASSWORD);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    ctx = await bootstrapClient();
    chapterId = ctx.chapterId;
  });

  afterAll(async () => {
    await app?.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrapClient(): Promise<Client> {
    const { AuthorEntity } = await import('../src/database/author.entity');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `author-${randomUUID()}@example.com`, display_name: 'M-Ed-2 Author',
      password_hash: authorPasswordHash
    });

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: AUTHOR_PASSWORD })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const sessionCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const csrfCookie = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;
    const csrfToken = login.body.data.csrf_token as string;
    session = { cookie: sessionCookie, csrf: csrfCookie, token: csrfToken };

    const workRes = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [sessionCookie, csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ title: 'M-Ed-2 作品', description: '' })
      .expect(201);
    const workId = workRes.body.data.work.id as string;
    const volumeRes = await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/volumes`)
      .set('Cookie', [sessionCookie, csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ title: '卷一' })
      .expect(201);
    const volumeId = volumeRes.body.data.id as string;
    const chapterRes = await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/volumes/${volumeId}/chapters`)
      .set('Cookie', [sessionCookie, csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ title: '第一章' })
      .expect(201);
    const chapter = chapterRes.body.data.id as string;

    // 新章节是空文档（可写长度仅 1）：先用 M1 变更保存接口写入正文，
    // 使选区范围 from/to 与「选区原文」校验有真实可写正文可依赖。
    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/chapters/${chapter}/changes`)
      .set('Cookie', [sessionCookie, csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({
        change_id: randomUUID(), client_id: randomUUID(), sequence: 1, base_version: 0,
        operations: [{
          stepType: 'replace', from: 1, to: 1,
          slice: { content: [{ type: 'text', text: CHAPTER_TEXT }] }
        }]
      })
      .expect(200);

    return {
      app, dataSource, sessionCookie, csrfCookie, csrfToken,
      workId, chapterId: chapter, authorId: author.id
    };
  }

  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer()).post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const get = (url: string) =>
    request(app.getHttpServer()).get(url)
      .set('Cookie', [session.cookie, session.csrf]);

  /** 发起选区 AI 的合法请求体（缺省 mode=polish、候选 1 条） */
  async function payload(over: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return {
      work_id: ctx.workId,
      chapter_id: chapterId,
      mode: 'polish',
      from: SELECTION.from,
      to: SELECTION.to,
      selection_text: SELECTION.selection_text,
      base_version: (await readChapter()).version,
      candidates: 1,
      client_request_id: randomUUID(),
      ...over
    };
  }

  /** 发起选区 AI 任务（201 新建 / 200 幂等命中） */
  async function createTask(body: Record<string, unknown>, status = 201): Promise<string> {
    const res = await post('/api/v1/editor/selection-tasks', body).expect(status);
    return res.body.data.task_id as string;
  }

  /** 为任务插一条候选事件（结构与 worker 写入的 type='candidate' 行一致） */
  async function appendCandidate(taskId: string, index = 0): Promise<string> {
    const candidateId = randomUUID();
    const [task] = await dataSource.query(
      'SELECT event_seq FROM ai_tasks WHERE id = $1', [taskId]
    );
    await dataSource.query(
      `INSERT INTO ai_task_events (id, task_id, event_seq, type, payload, candidate_id)
       VALUES ($1, $2, $3, 'candidate', $4, $5)`,
      [
        randomUUID(), taskId, task.event_seq + 1,
        JSON.stringify({
          candidate: {
            candidate_id: candidateId,
            index,
            kind: 'replace',
            text: CANDIDATE_TEXT,
            from: SELECTION.from,
            to: SELECTION.to,
            finish_reason: 'stop'
          },
          task_id: taskId
        }),
        candidateId
      ]
    );
    await dataSource.query('UPDATE ai_tasks SET event_seq = $2 WHERE id = $1', [taskId, task.event_seq + 1]);
    return candidateId;
  }

  // ── 1. 发起 ──

  it('creates a selection task (201) and returns an empty snapshot', async () => {
    const taskId = await createTask(await payload());

    const snapshot = await get(`/api/v1/editor/selection-tasks/${taskId}`).expect(200);
    expect(snapshot.body.data.task_id).toBe(taskId);
    expect(snapshot.body.data.status).toBe('queued');
    expect(snapshot.body.data.candidates).toEqual([]);
    expect(snapshot.body.data.result_revision_set_id).toBeNull();
  });

  // ── 2. 发起幂等 ──

  it('is idempotent on create: same key returns the same task_id (200)', async () => {
    // 两次请求必须用同一 client_request_id 与同一选区参数，幂等键才一致
    const request = await payload();
    const first = await createTask(request);
    const second = await createTask({ ...request }, 200);
    expect(second).toBe(first);

    const [count] = await dataSource.query('SELECT count(*)::int AS n FROM ai_tasks WHERE id = $1', [first]);
    expect(count.n).toBe(1); // 幂等命中不新建任务
  });

  // ── 3. 422 三分支 ──

  it('rejects continue-with-selection / mode-without-selection / out-of-range with 422', async () => {
    // continue 必须无选区（服务端重算：有选区即不匹配）
    const continueWithSelection = await post('/api/v1/editor/selection-tasks',
      await payload({ mode: 'continue', from: 4, to: 4, selection_text: SELECTION.selection_text })
    ).expect(422);
    expect(continueWithSelection.body.error.details.code).toBe('MODE_SELECTION_MISMATCH');
    expect(continueWithSelection.body.error.details.reason).toBe('unexpected_selection');

    // 非 continue 的 mode 必须有非空选区（两个 mode 各验一次）
    for (const mode of ['rewrite', 'condense'] as const) {
      const res = await post('/api/v1/editor/selection-tasks', await payload({ mode, selection_text: '' }))
        .expect(422);
      expect(res.body.error.details.code).toBe('MODE_SELECTION_MISMATCH');
      expect(res.body.error.details.reason).toBe('empty_selection');
    }

    // 范围越界（to 超出文档可写长度）
    const outOfRange = await post('/api/v1/editor/selection-tasks', await payload({ to: 999 })).expect(422);
    expect(outOfRange.body.error.details.code).toBe('INVALID_RANGE');
    expect(outOfRange.body.error.details.reason).toBe('out_of_range');
  });

  it('rejects an over-long selection with 422', async () => {
    // 契约上限已放宽到注册表 max=20000（W28 P1）；超过契约上限仍由 zod 直接拦（VALIDATION_ERROR + field_errors）
    const overContract = await post('/api/v1/editor/selection-tasks',
      await payload({ selection_text: '夜'.repeat(20001) })).expect(422);
    expect(overContract.body.error.code).toBe('VALIDATION_ERROR');
    expect(overContract.body.error.details.field_errors.selection_text).toBeDefined();
  });

  // ── 4. 版本冲突 ──

  it('rejects a stale base_version with 409 CHAPTER_VERSION_CONFLICT and current_version', async () => {
    const current = (await readChapter()).version;
    const res = await post('/api/v1/editor/selection-tasks',
      await payload({ base_version: current + 7, client_request_id: randomUUID() })).expect(409);
    const details = expectBusinessCode(res, 'CHAPTER_VERSION_CONFLICT');
    expect(details.current_version).toBe(current);
    expect(details.base_version).toBe(current + 7);
  });

  // ── 5. 同章节并发 ──

  it('rejects a second selection task on the same chapter with 409 TASK_RUNNING', async () => {
    const first = await createTask(await payload());
    const clash = await post('/api/v1/editor/selection-tasks',
      await payload({ tone: 'concise', client_request_id: randomUUID() })).expect(409);
    const details = expectBusinessCode(clash, 'TASK_RUNNING');
    expect(details.task_id).toBe(first);
    expect(details.status).toBe('queued');
  });

  // ── 6. 接受候选 ──

  it('accepts a candidate: writes the chapter, bumps version, resolves the revision set', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);
    const base = (await readChapter()).version;
    const before = await readChapter();

    const accept = await post(
      `/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: base, idempotency_key: randomUUID() }).expect(200);
    expect(accept.body.data.revision_set_id).toBeTruthy();
    expect(accept.body.data.chapter_version).toBe(base + 1);

    // 正文真的变了：新正文包含候选文本，版本 +1，content_hash 重算
    const after = await readChapter();
    expect(after.version).toBe(base + 1);
    const paragraphText = (after.document as { content: [{ content: [{ text: string }] }] }).content[0].content[0].text;
    expect(paragraphText).toContain(CANDIDATE_TEXT);
    expect(hash(after.document)).not.toBe(hash(before.document));

    // revision_set：status='resolved'、ai_set、actor_id=task_id
    const [revisionSet] = await dataSource.query(
      'SELECT id, status, ai_set, actor_id FROM revision_sets WHERE id = $1',
      [accept.body.data.revision_set_id]
    );
    expect(revisionSet.status).toBe('resolved');
    expect(revisionSet.ai_set).toBe(true);
    expect(revisionSet.actor_id).toBe(taskId);

    // ai_tasks.result_revision_set_id 回填 + D-3 B2 消费轴（CAS 抢占成功）
    const [task] = await dataSource.query(
      'SELECT result_revision_set_id, consumed_at, consume_action FROM ai_tasks WHERE id = $1', [taskId]
    );
    expect(task.result_revision_set_id).toBe(accept.body.data.revision_set_id);
    expect(task.consumed_at).not.toBeNull();
    expect(task.consume_action).toBe('accept');

    // 审计留痕：ai_revision_accepted（含 task_id / candidate_id，不含正文与生成文本）
    const audit = await get(`/api/v1/works/${ctx.workId}/audit-logs?action=ai_revision_accepted`).expect(200);
    expect(audit.body.data.total).toBe(1);
    expect(audit.body.data.audit_logs[0].detail.candidate_id).toBe(candidateId);
    expect(JSON.stringify(audit.body.data.audit_logs[0].detail)).not.toContain(CANDIDATE_TEXT);
  });

  // ── 7. 已消费 ──

  it('rejects accepting a consumed candidate with 409 CANDIDATE_ALREADY_CONSUMED', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);
    const base = (await readChapter()).version;
    await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: base, idempotency_key: randomUUID() }).expect(200);

    // 正文已推进到 base+1：再用新 base_version 接受同一候选 → 已消费
    const res = await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: base + 1, idempotency_key: randomUUID() }).expect(409);
    const details = expectBusinessCode(res, 'CANDIDATE_ALREADY_CONSUMED');
    expect(details.consumed_base_version).toBe(base);
    expect(details.current_version).toBe(base + 1);
    expect(details.revision_set_id).toBeTruthy();
  });

  // ── 8. 接受幂等 ──

  it('is idempotent on a repeated accept with the same base_version (single chapter write)', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);
    const base = (await readChapter()).version;

    const first = await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: base, idempotency_key: randomUUID() }).expect(200);
    const snapshot = await readChapter();
    const [consumedAfterFirst] = await dataSource.query(
      'SELECT consumed_at, consume_action FROM ai_tasks WHERE id = $1', [taskId]
    );
    expect(consumedAfterFirst.consume_action).toBe('accept');

    // 同候选 + 同 base_version 重复接受：返回首次结果，正文只写一次
    const second = await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: base, idempotency_key: randomUUID() }).expect(200);
    expect(second.body.data).toEqual(first.body.data);
    expect(await readChapter()).toEqual(snapshot);

    // 回放不重写消费轴：consumed_at 与首次一致
    const [consumedAfterReplay] = await dataSource.query(
      'SELECT consumed_at, consume_action FROM ai_tasks WHERE id = $1', [taskId]
    );
    expect(consumedAfterReplay.consume_action).toBe('accept');
    expect(new Date(consumedAfterReplay.consumed_at).toISOString())
      .toBe(new Date(consumedAfterFirst.consumed_at).toISOString());

    // 只物化一个修订集；选区接受走 revision 分支，不写 chapter_changes
    const [setCount] = await dataSource.query(
      'SELECT count(*)::int AS n FROM revision_sets WHERE actor_id = $1 AND ai_set = true', [taskId]
    );
    expect(setCount.n).toBe(1);
    // 选区接受复用 revision 分支，不新增 chapter_changes（仅有 bootstrap 写入正文的那一条）
    const [changeCount] = await dataSource.query(
      'SELECT count(*)::int AS n FROM chapter_changes WHERE chapter_id = $1', [chapterId]
    );
    expect(changeCount.n).toBe(1);
  });

  // ── 8.1 并发接受（D-3 B1 锁序：章节 → 任务） ──

  it('serializes concurrent accepts on the same chapter into a single write', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);
    const base = (await readChapter()).version;

    // 同候选同 base_version 并发接受：先到者持章节锁写正文，
    // 后到者在章节锁上排队，解锁后命中「已消费 + 同 base_version」幂等回放。
    const acceptUrl = `/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`;
    const [left, right] = await Promise.all([
      post(acceptUrl, { base_version: base, idempotency_key: randomUUID() }),
      post(acceptUrl, { base_version: base, idempotency_key: randomUUID() })
    ]);

    // 两侧都成功（无死锁、无 500），且回放同一修订集；正文只推进一个版本
    expect([left.status, right.status]).toEqual([200, 200]);
    expect(left.body.data.revision_set_id).toBe(right.body.data.revision_set_id);
    expect(await readChapter()).toMatchObject({ version: base + 1 });
    const [sets] = await dataSource.query(
      'SELECT count(*)::int AS n FROM revision_sets WHERE actor_id = $1 AND ai_set = true', [taskId]
    );
    expect(sets.n).toBe(1);

    // D-3 B2：并发只允许一次消费（consumed_at 只从 NULL 写成功一次）
    const [task] = await dataSource.query(
      'SELECT consumed_at, consume_action FROM ai_tasks WHERE id = $1', [taskId]
    );
    expect(task.consumed_at).not.toBeNull();
    expect(task.consume_action).toBe('accept');
  });

  // ── 8.2 任务级单次消费（D-3 B2 CAS） ──

  it('consumes a task only once even when different candidates race', async () => {
    const taskId = await createTask(await payload());
    const firstCandidate = await appendCandidate(taskId, 0);
    const secondCandidate = await appendCandidate(taskId, 1);
    const base = (await readChapter()).version;
    const acceptUrl = (candidateId: string) =>
      `/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`;

    // 两个不同候选并发接受：CAS 只允许一个成功；另一个 409，且不新增修订集/正文版本
    const [left, right] = await Promise.all([
      post(acceptUrl(firstCandidate), { base_version: base, idempotency_key: randomUUID() }),
      post(acceptUrl(secondCandidate), { base_version: base, idempotency_key: randomUUID() })
    ]);
    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([200, 409]);
    const rejected = left.status === 409 ? left : right;
    expectBusinessCode(rejected, 'CANDIDATE_ALREADY_CONSUMED');

    expect(await readChapter()).toMatchObject({ version: base + 1 });
    const [sets] = await dataSource.query(
      'SELECT count(*)::int AS n FROM revision_sets WHERE actor_id = $1 AND ai_set = true', [taskId]
    );
    expect(sets.n).toBe(1);
  });

  // ── 9. 拒绝零写入 ──

  it('rejects a candidate with 204 and performs zero writes', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);
    const before = await readChapter();
    const [beforeSets] = await dataSource.query('SELECT count(*)::int AS n FROM revision_sets');
    const beforeAudit = await get(`/api/v1/works/${ctx.workId}/audit-logs`).expect(200);

    // 拒绝可重复调用，恒 204
    await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/reject`).expect(204);
    await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/reject`).expect(204);

    // 不写正文、不推进版本
    expect(await readChapter()).toEqual(before);
    // 不建修订集
    const [afterSets] = await dataSource.query('SELECT count(*)::int AS n FROM revision_sets');
    expect(afterSets.n).toBe(beforeSets.n);
    // 不写审计（发起阶段的 ai_task_create 数不变）
    const afterAudit = await get(`/api/v1/works/${ctx.workId}/audit-logs`).expect(200);
    expect(afterAudit.body.data.total).toBe(beforeAudit.body.data.total);
    // 拒绝不是终态：候选仍可被接受
    await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: (await readChapter()).version, idempotency_key: randomUUID() }).expect(200);
  });

  // ── 10. 取消 ──

  it('cancels a task (202) and blocks a later accept with 409 TASK_CANCELLED', async () => {
    const taskId = await createTask(await payload());
    const candidateId = await appendCandidate(taskId);

    const cancel = await post(`/api/v1/editor/selection-tasks/${taskId}/cancel`).expect(202);
    expect(cancel.body.data.status).toBe('cancelled');

    const res = await post(`/api/v1/editor/selection-tasks/${taskId}/candidates/${candidateId}/accept`,
      { base_version: (await readChapter()).version, idempotency_key: randomUUID() }).expect(409);
    expectBusinessCode(res, 'TASK_CANCELLED');

    // 取消幂等：再次取消仍 202
    await post(`/api/v1/editor/selection-tasks/${taskId}/cancel`).expect(202);
  });
});