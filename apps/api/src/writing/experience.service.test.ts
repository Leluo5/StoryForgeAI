import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { WorkEntity } from '../database/work.entity';
import {
  accessCodeMatches,
  ExperienceService,
  resolveExperienceTokenSecret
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
    write: vi.fn((chunk: string) => { writes.push(chunk); return true; })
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
