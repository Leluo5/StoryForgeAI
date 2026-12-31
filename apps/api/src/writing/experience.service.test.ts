import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { HttpException } from '@nestjs/common';
import type { Response } from 'express';
import type { DataSource } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { WorkEntity } from '../database/work.entity';
import {
  accessCodeMatches,
  ExperienceService,
  resolveExperienceTokenSecret,
  STREAM_HEARTBEAT_MS
} from './experience.service';

let fixture: WritingFixture;
let service: ExperienceService;

beforeAll(async () => {
  fixture = await createWritingFixture();
  service = new ExperienceService(fixture.dataSource);
});
afterAll(() => destroyWritingFixture(fixture));

async function insertWork(overrides: Partial<WorkEntity> = {}): Promise<WorkEntity> {
  return fixture.dataSource.getRepository(WorkEntity).save({
    id: crypto.randomUUID(),
    author_id: fixture.authorId,
    title: '公开作品',
    description: '',
    status: 'active',
    is_public: true,
    access_code: '',
    interaction_type: 'chat',
    suggested_questions: [],
    parameters: [],
    coze_meta: {},
    ...overrides
  });
}

function mockResponse(): { response: Response; writes: string[] } {
  const writes: string[] = [];
  const response = {
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => { writes.push(chunk); return true; }),
    end: vi.fn(() => {}),
    writableEnded: false
  } as unknown as Response;
  return { response, writes };
}

describe('ExperienceService', () => {
  it('lists only public works', async () => {
    await insertWork({ title: '公开A', is_public: true });
    await insertWork({ title: '私有B', is_public: false });
    const works = await service.listPublicWorks();
    expect(works.length).toBeGreaterThanOrEqual(1);
    expect(works.every((w) => w.requires_access_code === false || w.requires_access_code === true)).toBe(true);
    expect(works.some((w) => w.name === '私有B')).toBe(false);
  });

  it('getPublicWork hides access_code/pat_token and surfaces requires_access_code', async () => {
    const work = await insertWork({ access_code: 'SECRET', coze_bot_id: 'bot-1', pat_token: 'pat-123' });
    const pub = await service.getPublicWork(work.id);
    expect(pub.requires_access_code).toBe(true);
    expect(pub.coze_bot_id).toBe('bot-1');
    expect('pat_token' in pub).toBe(false);
  });

  it('verifyAccess grants without code, rejects wrong code, issues token for correct code', async () => {
    const noCode = await insertWork({ access_code: '' });
    expect(await service.verifyAccess(noCode.id, { access_code: '' })).toEqual({ granted: true, token: null });

    const coded = await insertWork({ access_code: 'SUN' });
    await expect(service.verifyAccess(coded.id, { access_code: 'BAD' })).rejects.toBeInstanceOf(UnauthorizedException);
    const okRes = await service.verifyAccess(coded.id, { access_code: 'SUN' });
    expect(okRes.granted).toBe(true);
    expect(okRes.token).toBeTruthy();
  });

  it('getPublicWork throws Forbidden for non-public work', async () => {
    const work = await insertWork({ is_public: false });
    await expect(service.getPublicWork(work.id)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('chatStream requires valid access token when work has access_code', async () => {
    const work = await insertWork({ access_code: 'SUN', coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    const { response } = mockResponse();
    await expect(service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('chatStream throws NotFound when work has no coze bot binding', async () => {
    const work = await insertWork({ coze_bot_id: null, pat_token: null });
    const { response } = mockResponse();
    await expect(service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('chatStream forwards Coze SSE deltas and done events', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    // 模拟 Coze SSE 上游
    const sseBody = [
      'event: conversation.message.delta\ndata: {"data":{"content":"你好"}}\n\n',
      'event: conversation.message.delta\ndata: {"data":{"content":"，世界"}}\n\n',
      'event: conversation.chat.completed\ndata: {"data":{"conversation_id":"conv-9","id":"conv-9"}}\n\n'
    ].join('');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseBody));
          controller.close();
        }
      })
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: delta');
    expect(all).toContain('"content":"你好"');
    expect(all).toContain('"content":"，世界"');
    expect(all).toContain('event: done');
    expect(all).toContain('conv-9');
    vi.restoreAllMocks();
  });

  it('verify 颁发的 token 可直接用于 chat 访问控制', async () => {
    const work = await insertWork({ access_code: 'SUN', coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    const verified = await service.verifyAccess(work.id, { access_code: 'SUN' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(
            'event: conversation.chat.completed\ndata: {"data":{"conversation_id":"conv-cookie"}}\n\n'
          ));
          controller.close();
        }
      })
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: verified.token,
      response
    });
    expect(writes.join('')).toContain('conv-cookie');
    vi.restoreAllMocks();
  });

  // ── T2.1：SSE 收尾与降级回执 ──

  it('T2.1：终态 done 只发一次并调用 response.end（上游帧终态与收尾不重复）', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(
            'event: conversation.chat.completed\ndata: {"data":{"conversation_id":"conv-end"}}\n\n'
          ));
          controller.close();
        }
      })
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all.match(/event: done/g)).toHaveLength(1);
    expect(all).toContain('conv-end');
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：上游截断（无终态帧）时补发 done 并 end', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'text/event-stream' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(
            'event: conversation.message.delta\ndata: {"data":{"content":"半句话"}}\n\n'
          ));
          controller.close();
        }
      })
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: delta');
    expect(all.match(/event: done/g)).toHaveLength(1);
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：上游 非2xx 分型映射可读文案并 end（401 → 凭据无效）', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
      headers: { get: () => 'application/json' }
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: error');
    expect(all).toContain('上游凭据无效或已过期，请联系维护人');
    expect(all).not.toContain('Coze 返回');
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：非 SSE 响应体（HTTP200 + JSON）透出上游 msg 并 end', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ msg: '-bot 不可用-' })
    } as unknown as globalThis.Response);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: error');
    expect(all).toContain('-bot 不可用-');
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：上游超时（TimeoutError）映射超时文案并 end', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    const timeoutError = Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(timeoutError);

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: error');
    expect(all).toContain('上游响应超时，请稍后重试');
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：网络异常映射网络文案并 end', async () => {
    const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('getaddrinfo EAI_AGAIN'));

    const { response, writes } = mockResponse();
    await service.chatStream({
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken: null,
      response
    });

    const all = writes.join('');
    expect(all).toContain('event: error');
    expect(all).toContain('网络异常，无法连接上游服务，请稍后重试');
    expect(response.end).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('T2.1：空闲期发心跳注释帧，连接结束后心跳停止', async () => {
    vi.useFakeTimers();
    try {
      const work = await insertWork({ coze_bot_id: 'bot-1', pat_token: 'pat-1' });
      let upstreamController: ReadableStreamDefaultController<Uint8Array> | null = null;
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'text/event-stream' },
        body: new ReadableStream({
          start(controller) {
            upstreamController = controller;
          }
        })
      } as unknown as globalThis.Response);

      // 心跳安装在真实 DB 往返之后，假时钟不驱动 I/O：以「setInterval 已被调用」为同步点，
      // 再推进一个心跳周期；不按固定次数推进假时钟去和真实 I/O 赛跑
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const { response, writes } = mockResponse();
      const pending = service.chatStream({
        workId: work.id,
        input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
        accessToken: null,
        response
      });

      await vi.waitFor(() => {
        expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), STREAM_HEARTBEAT_MS);
      });
      await vi.advanceTimersByTimeAsync(STREAM_HEARTBEAT_MS);
      expect(writes.filter((chunk) => chunk === ': ping\n\n').length).toBeGreaterThanOrEqual(1);

      // 上游收尾 → done + end，心跳随 finally 清除，不再新增
      upstreamController!.enqueue(new TextEncoder().encode(
        'event: conversation.chat.completed\ndata: {"data":{"conversation_id":"conv-hb"}}\n\n'
      ));
      upstreamController!.close();
      await vi.advanceTimersByTimeAsync(0);
      await pending;
      expect(response.end).toHaveBeenCalledTimes(1);
      const pingsAtEnd = writes.filter((chunk) => chunk === ': ping\n\n').length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(writes.filter((chunk) => chunk === ': ping\n\n').length).toBe(pingsAtEnd);
    } finally {
      // 断言失败时也必须还原 fetch / setInterval 的 spy，避免泄漏到后续用例
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe('访问码恒时比较（T1.3 / F-06）', () => {
  it('相同访问码通过；等长不同、非等长与空值均拒绝', () => {
    expect(accessCodeMatches('SUN', 'SUN')).toBe(true);
    expect(accessCodeMatches('SUN', 'SUNSET')).toBe(false); // 长度不等直接拒绝
    expect(accessCodeMatches('SUNSET', 'SUN')).toBe(false);
    expect(accessCodeMatches('SUN', 'SIN')).toBe(false); // 等长不同
    expect(accessCodeMatches('SUN', '')).toBe(false);
  });

  it('多字节访问码按 UTF-8 字节比较，不受字符长度差异影响', () => {
    expect(accessCodeMatches('秘密口令', '秘密口令')).toBe(true);
    expect(accessCodeMatches('秘密口令', '秘密')).toBe(false);
  });

  it('verifyAccess 对错误访问码仍返回 401 与原文案（比较路径改造不改语义）', async () => {
    const work = await insertWork({ access_code: 'SUN' });
    await expect(service.verifyAccess(work.id, { access_code: 'BAD' })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.verifyAccess(work.id, { access_code: 'SUNX' })).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('体验令牌密钥（T1.1 / D-4=A）', () => {
  it('测试环境缺省时降级为进程级随机密钥，不再使用源码固定字符串', () => {
    const secret = resolveExperienceTokenSecret();
    expect(secret).not.toBe('storyforge-experience-token-secret');
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    // 同进程内稳定复用（否则一次 verify 的 token 在下一次 chat 就失效）
    expect(resolveExperienceTokenSecret()).toBe(secret);
  });
});

describe('显式配置 EXPERIENCE_TOKEN_SECRET 时（T1.1 / D-4=A）', () => {
  const SECRET_CURRENT = 'a1b2c3d4'.repeat(8);
  const SECRET_ROTATED = 'e5f6a7b8'.repeat(8);
  const work = {
    id: crypto.randomUUID(),
    is_public: true,
    access_code: 'SUN',
    coze_bot_id: null,
    pat_token: null
  } as WorkEntity;

  afterEach(() => {
    delete process.env.EXPERIENCE_TOKEN_SECRET;
    vi.resetModules();
  });

  /**
   * 密钥在 env 解析时读取，只有重新导入模块图才会生效，故 resetModules 后动态导入。
   * DataSource 用替身：本组只验证令牌签发与校验，不落库。
   */
  async function loadService(secret: string): Promise<ExperienceService> {
    process.env.EXPERIENCE_TOKEN_SECRET = secret;
    vi.resetModules();
    const mod = await import('./experience.service');
    const dataSource = { getRepository: () => ({ findOneBy: async () => work }) } as unknown as DataSource;
    return new mod.ExperienceService(dataSource);
  }

  function chatParams(accessToken: string) {
    return {
      workId: work.id,
      input: { user_id: 'visitor_1', message: 'hi', conversation_id: null },
      accessToken,
      response: mockResponse().response
    };
  }

  it('按配置密钥签发并可校验；轮换密钥后旧令牌 403', async () => {
    const withCurrent = await loadService(SECRET_CURRENT);
    const verified = await withCurrent.verifyAccess(work.id, { access_code: 'SUN' });
    const token = verified.token as string;
    expect(token).toBeTruthy();

    // 签名密钥取自 env，而不是进程级随机密钥
    const [tokenWorkId, tokenExpiresAt, signature] = token.split('.');
    expect(tokenWorkId).toBe(work.id);
    expect(signature).toBe(
      createHmac('sha256', SECRET_CURRENT).update(`${tokenWorkId}.${tokenExpiresAt}`).digest('hex')
    );

    // 校验通过：越过访问码闸门，落到「未配置对话能力」（不是 403）
    await expect(withCurrent.chatStream(chatParams(token))).rejects.toThrow('该作品未配置对话能力');

    // 轮换密钥后旧令牌签名不匹配，按 403 拒绝
    const withRotated = await loadService(SECRET_ROTATED);
    let status: number | undefined;
    let message = '';
    try {
      await withRotated.chatStream(chatParams(token));
    } catch (error) {
      status = (error as HttpException).getStatus();
      message = (error as Error).message;
    }
    expect(status).toBe(403);
    expect(message).toBe('需要验证访问码');
  });
});

describe('EXPERIENCE_STREAM_TIMEOUT_MS（T2.1）', () => {
  afterEach(() => {
    delete process.env.EXPERIENCE_STREAM_TIMEOUT_MS;
    vi.resetModules();
  });

  /** env 在解析时读取，resetModules 后动态导入验证默认值与覆盖 */
  it('默认 120000，显式值覆盖生效', async () => {
    vi.resetModules();
    const defaults = await import('../config/env');
    expect(defaults.env.EXPERIENCE_STREAM_TIMEOUT_MS).toBe(120_000);

    process.env.EXPERIENCE_STREAM_TIMEOUT_MS = '45000';
    vi.resetModules();
    const overridden = await import('../config/env');
    expect(overridden.env.EXPERIENCE_STREAM_TIMEOUT_MS).toBe(45_000);
  });

  it('非正整数拒绝（越界启动失败口径）', async () => {
    process.env.EXPERIENCE_STREAM_TIMEOUT_MS = '0';
    vi.resetModules();
    await expect(import('../config/env')).rejects.toThrow();
  });
});
