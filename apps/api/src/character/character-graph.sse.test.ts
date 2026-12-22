import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { NotFoundException } from '@nestjs/common';
import { Redis } from 'ioredis';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import { CharacterViewService } from './character-view.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { CharacterGraphSseService } from './character-graph.sse';
import { CharacterService } from './character.service';

// P1-10：图 SSE 端点（真实 PostgreSQL + Redis）
// 覆盖：帧格式 / Last-Event-ID 与 since_seq 重放 / 鉴权与跨作品隔离 / 实时推送去重 / 窗口失效与游标越界 resync / 无变更不推。

let fixture: WritingFixture;
let redis: Redis;
let bus: CharacterGraphEventBus;
let sse: CharacterGraphSseService;
let characters: CharacterService;
let viewId: string;
const audit = { record: async () => undefined } as never;

beforeEach(async () => {
  fixture = await createWritingFixture();
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.ping();
  await redis.flushdb();
  bus = new CharacterGraphEventBus(redis, false);
  sse = new CharacterGraphSseService(fixture.dataSource, bus);
  characters = new CharacterService(fixture.dataSource, audit, undefined, undefined, null, bus);
  const views = new CharacterViewService(fixture.dataSource, audit);
  const [view] = await views.list(fixture.authorId, fixture.workId);
  viewId = view!.id;
});

afterEach(async () => {
  await bus.dispose();
  await redis.flushdb();
  await redis.quit();
  await destroyWritingFixture(fixture);
});

function makeResponse(): { res: Response; chunks: string[] } {
  const chunks: string[] = [];
  const res = {
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string | Buffer) => {
      chunks.push(String(chunk));
      return true;
    }),
    end: vi.fn(() => undefined)
  } as unknown as Response;
  return { res, chunks };
}

function makeRequest(): { req: Request; triggerClose: () => void } {
  const closeListeners: Array<() => void> = [];
  const req = {
    on: vi.fn((event: string, listener: () => void) => {
      if (event === 'close') closeListeners.push(listener);
      return req;
    }),
    headers: {}
  } as unknown as Request;
  return { req, triggerClose: () => closeListeners.forEach((listener) => listener()) };
}

function parseFrames(chunks: string[]): Array<{ type: string; id: string; data: Record<string, unknown> }> {
  const frames: Array<{ type: string; id: string; data: Record<string, unknown> }> = [];
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    let type = '';
    let id = '';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event: ')) type = line.slice(7).trim();
      else if (line.startsWith('id: ')) id = line.slice(4).trim();
      else if (line.startsWith('data: ')) dataLines.push(line.slice(6));
    }
    if (type && dataLines.length > 0) {
      frames.push({ type, id, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> });
    }
  }
  return frames;
}

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function publish(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await bus.publish({
      workId: fixture.workId,
      type: 'node_upsert',
      characterId: randomUUID(),
      source: 'character'
    });
  }
}

describe('CharacterGraphSseService.handleEvents · 帧与重放', () => {
  it('首次连接只推 snapshot（当前 seq 基线），帧格式对齐现有 SSE', async () => {
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res
    });
    const frames = parseFrames(chunks);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: 'snapshot', id: '0' });
    expect((frames[0]!.data as { work_id: string }).work_id).toBe(fixture.workId);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
    triggerClose();
  });

  it('since_seq 重放：按 seq 升序补发游标之后的事件，id = seq', async () => {
    await publish(3);
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res,
      sinceSeq: 0
    });
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'node_upsert', 'node_upsert', 'node_upsert']);
    expect(frames.map((frame) => frame.id)).toEqual(['3', '1', '2', '3']);
    triggerClose();
  });

  it('Last-Event-ID 与 since_seq 取较大值，不重复推送已确认事件', async () => {
    await publish(3);
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res,
      lastEventId: '2',
      sinceSeq: 0
    });
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'node_upsert']);
    expect(frames[1]!.id).toBe('3');
    triggerClose();
  });

  it('保留窗口失效 → resync 帧（客户端应重拉 board）', async () => {
    await publish(3);
    await redis.xtrim(`character-graph:events:${fixture.workId}`, 'MAXLEN', 1);
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res,
      sinceSeq: 0
    });
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'resync']);
    expect((frames[1]!.data.payload as { reason: string }).reason).toBe('replay_window_exceeded');
    triggerClose();
  });

  it('游标大于服务端当前 seq（计数重建后的旧游标）→ 同口径 resync，且后续实时事件不被吞', async () => {
    await publish(3);
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res,
      lastEventId: '100'
    });
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'resync']);
    // 帧 id 回落到服务端当前 seq，客户端据此重拉 board 并从当前 seq 续传
    expect(frames.map((frame) => frame.id)).toEqual(['3', '3']);
    expect((frames[1]!.data.payload as { reason: string }).reason).toBe('replay_window_exceeded');

    // 去重基线重置为当前 seq：游标越界不会把 seq 4 当作已送达
    await publish(1);
    await waitFor(() => parseFrames(chunks).length === 3);
    expect(parseFrames(chunks)[2]!.id).toBe('4');
    triggerClose();
  });

  it('游标落后于当前 seq 且窗口完整 → 正常续传（按 seq 升序补发，无 resync）', async () => {
    await publish(3);
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res,
      lastEventId: '1'
    });
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'node_upsert', 'node_upsert']);
    expect(frames.map((frame) => frame.id)).toEqual(['3', '2', '3']);

    // 续传后实时链路继续从当前 seq 推进，不重复补发已送达事件
    await publish(1);
    await waitFor(() => parseFrames(chunks).length === 4);
    expect(parseFrames(chunks)[3]!.id).toBe('4');
    triggerClose();
  });
});

describe('CharacterGraphSseService.handleEvents · 鉴权与隔离', () => {
  it('跨作者 → 404', async () => {
    const { res } = makeResponse();
    const { req } = makeRequest();
    await expect(
      sse.handleEvents({
        authorId: fixture.otherAuthorId,
        workId: fixture.workId,
        viewId,
        request: req,
        response: res
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('跨作品（视图不属于该作品）→ 404', async () => {
    const { res } = makeResponse();
    const { req } = makeRequest();
    await expect(
      sse.handleEvents({
        authorId: fixture.authorId,
        workId: fixture.workId,
        viewId: randomUUID(),
        request: req,
        response: res
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CharacterGraphSseService.handleEvents · 实时推送', () => {
  it('连接后发布的事件实时推送，且按 seq 去重（不因 Stream 回读重复）', async () => {
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res
    });
    expect(parseFrames(chunks)).toHaveLength(1);

    await publish(2);
    await waitFor(() => parseFrames(chunks).length === 3);
    const frames = parseFrames(chunks);
    expect(frames.map((frame) => frame.type)).toEqual(['snapshot', 'node_upsert', 'node_upsert']);
    expect(frames.map((frame) => frame.id)).toEqual(['0', '1', '2']);

    // 等待一个尾随周期，确认无重复帧
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(parseFrames(chunks)).toHaveLength(3);

    triggerClose();
    // 断开后新事件不再写入该连接
    await publish(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(parseFrames(chunks)).toHaveLength(3);
  });

  it('无版图可见变更（仅改 personality）不推送', async () => {
    const created = await characters.create(fixture.authorId, fixture.workId, {
      name: '静默角色',
      aliases: [],
      personality: '',
      experience: '',
      attributes: [],
      origin: 'manual'
    });
    const { res, chunks } = makeResponse();
    const { req, triggerClose } = makeRequest();
    await sse.handleEvents({
      authorId: fixture.authorId,
      workId: fixture.workId,
      viewId,
      request: req,
      response: res
    });
    expect(parseFrames(chunks)).toHaveLength(1);

    await characters.update(fixture.authorId, fixture.workId, created.id, { personality: '沉静' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(parseFrames(chunks)).toHaveLength(1);

    triggerClose();
  });
});
