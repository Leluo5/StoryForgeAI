// 知识库作业 SSE 帧格式 E2E（真实 PostgreSQL）——K-Agent-2/3 验收 P1 回归
// 依据：M3c-3 技术方案 §4.5、接口契约 §5.7.2 与 contracts `knowledgeJobEventSchema`
// 覆盖：原始 SSE 流含 `event:` / `id:` 行；data 顶层 `type` / `job_id` / `progress`；
//       running → succeeded 顺序与 seq；Last-Event-ID / after_seq 断线重连语义不变。
import { randomUUID } from 'node:crypto';
import { get as httpGet, type ClientRequest, type IncomingMessage } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge job SSE frames (§4.5)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let jobs: import('../src/knowledge/jobs.processor').KnowledgeJobService;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let serverPort: number;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { KnowledgeJobService }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/knowledge/jobs.processor')
    ]);
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.listen(0); // SSE 需要真实端口
    serverPort = (app.getHttpServer().address() as { port: number }).port;
    dataSource = module.get(DataSource);
    jobs = module.get(KnowledgeJobService);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrapSession();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrapSession(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const email = `kb-sse-${randomUUID()}@example.com`;
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: 'KB SSE Author',
      password_hash: passwordHash
    });
    authorId = author.id;
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    session = {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };
  }

  /** 打开原始 SSE 连接并累积字节，供断言帧文本 */
  function openSse(
    jobId: string,
    opts: { afterSeq?: number; lastEventId?: string } = {}
  ): { waitFor: (needle: string, timeoutMs?: number) => Promise<void>; raw: () => string; destroy: () => void } {
    let raw = '';
    let requestRef: ClientRequest | undefined;
    let responseRef: IncomingMessage | undefined;
    const path = `/api/v1/knowledge/jobs/${jobId}/events${
      opts.afterSeq !== undefined ? `?after_seq=${opts.afterSeq}` : ''
    }`;
    requestRef = httpGet(
      {
        host: '127.0.0.1',
        port: serverPort,
        path,
        headers: {
          Cookie: [session.cookie, session.csrf].join('; '),
          ...(opts.lastEventId ? { 'Last-Event-ID': opts.lastEventId } : {})
        }
      },
      (res) => {
        responseRef = res;
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          raw += chunk;
        });
      }
    );
    return {
      raw: () => raw,
      waitFor: async (needle: string, timeoutMs = 5_000) => {
        const started = Date.now();
        while (!raw.includes(needle)) {
          if (Date.now() - started > timeoutMs) {
            throw new Error(`等待 SSE 帧超时：${needle}\n--- 已收到 ---\n${raw}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      destroy: () => {
        responseRef?.destroy();
        requestRef?.destroy();
      }
    };
  }

  interface ParsedFrame {
    event: string;
    id: string;
    data: {
      seq?: number;
      type?: string;
      job_id?: string;
      progress?: { stage: string; processed: number; total: number; percent: number };
      payload?: Record<string, unknown>;
      at?: string;
    };
  }

  function parseFrames(raw: string): ParsedFrame[] {
    return raw
      .split('\n\n')
      .filter((block) => block.startsWith('event: '))
      .map((block) => {
        const lines = block.split('\n');
        const event = lines.find((line) => line.startsWith('event: '))!.slice('event: '.length);
        const id = lines.find((line) => line.startsWith('id: '))!.slice('id: '.length);
        const dataLine = lines.find((line) => line.startsWith('data: '))!;
        return { event, id, data: JSON.parse(dataLine.slice('data: '.length)) as ParsedFrame['data'] };
      });
  }

  /** 造一个 running 中的作业：queued(1) → running(2) → progress(3) */
  async function createRunningJob(): Promise<string> {
    const created = await jobs.createJob({
      ownerId: authorId,
      scope: 'global',
      kind: 'kb.type_detect',
      agentId: null,
      input: { entry_ids: [] },
      progress: { stage: 'queued', processed: 0, total: 2, percent: 0 },
      createdBy: authorId,
      enqueue: false
    });
    await jobs.startRunning(created.id);
    await jobs.reportProgress(created.id, {
      stage: 'kb.type_detect',
      processed: 1,
      total: 2,
      percent: 50
    });
    return created.id;
  }

  it('实时流：event:/id: 行、data 顶层 type/job_id/progress，running → succeeded 顺序与 seq 不变', async () => {
    const jobId = await createRunningJob();
    const stream = openSse(jobId);
    try {
      // 先收到重放的 queued/running/progress，确认订阅已建立
      await stream.waitFor('event: progress');
      await jobs.finishSucceeded(jobId, { type: 'setting', meta: { agent_id: null } });
      await stream.waitFor('event: succeeded');

      const frames = parseFrames(stream.raw());
      expect(frames.map((frame) => frame.event)).toEqual([
        'queued',
        'running',
        'progress',
        'succeeded'
      ]);
      expect(frames.map((frame) => frame.id)).toEqual(['1', '2', '3', '4']);
      for (const frame of frames) {
        expect(frame.data.seq).toBe(Number(frame.id));
        expect(frame.data.type).toBe(frame.event);
        expect(frame.data.job_id).toBe(jobId);
        expect(typeof frame.data.at).toBe('string');
      }

      const progressFrame = frames[2]!;
      expect(progressFrame.data.progress).toEqual({
        stage: 'kb.type_detect',
        processed: 1,
        total: 2,
        percent: 50
      });

      const succeeded = frames[3]!;
      expect(succeeded.data.progress).toBeUndefined();
      expect(succeeded.data.payload).toMatchObject({ result: { type: 'setting' } });

      // 原始文本核对：帧行齐全（前端 EventSource 依赖 event:/id:）
      expect(stream.raw()).toContain('event: queued\nid: 1\ndata: ');
      expect(stream.raw()).toContain('event: progress\nid: 3\ndata: ');
      expect(stream.raw()).toContain('event: succeeded\nid: 4\ndata: ');
    } finally {
      stream.destroy();
    }
  });

  it('断线重连：Last-Event-ID / after_seq 只重放后续事件，终态后关闭', async () => {
    const jobId = await createRunningJob();
    await jobs.finishSucceeded(jobId, { type: 'setting' });
    // 等待终态写完（createJob 同步流程已完成）
    const byHeader = openSse(jobId, { lastEventId: '2' });
    try {
      await byHeader.waitFor('event: succeeded');
      const frames = parseFrames(byHeader.raw());
      expect(frames.map((frame) => frame.event)).toEqual(['progress', 'succeeded']);
      expect(frames.map((frame) => frame.id)).toEqual(['3', '4']);
    } finally {
      byHeader.destroy();
    }

    const byQuery = openSse(jobId, { afterSeq: 3 });
    try {
      await byQuery.waitFor('event: succeeded');
      const frames = parseFrames(byQuery.raw());
      expect(frames.map((frame) => frame.id)).toEqual(['4']);
    } finally {
      byQuery.destroy();
    }
  });
});
