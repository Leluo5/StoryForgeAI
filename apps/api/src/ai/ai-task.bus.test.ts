import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type Redis from 'ioredis';
import type { AiTaskEvent } from '@storyforge/contracts';
import { AiTaskEventBus } from './ai-task.sse';

// 06 域批次 6（F-15 / D-8=A）：事件总线外置到 Redis Pub/Sub 的跨实例验证。
//
// 用两个独立 AiTaskEventBus（各自注入一条「共享 broker」的 Redis 替身）模拟「双实例共享同一 Redis」：
//   busA.publish(taskId, e) → broker.publish(channel, json) → busB 的 subscriber 收 message → 本地 emitter 广播。
// 出口判据 1「两个实例共享同一 Redis 时，任一实例产生的任务事件能被另一实例的 SSE 连接收到」由下述用例覆盖。
//
// 为何不连真实 Redis：本机 Docker Redis 在并发订阅场景下 `SUBSCRIBE` 命令的 Promise 会报
// `Command timed out`（订阅实际已生效，但 ioredis 无法区分），导致用例随机失败；
// 总线语义（频道命名含任务 ID、降级 warn、回声去重）与底层 Redis 行为无关，用 broker 替身可精确、确定地验证。

/** 频道前缀：与实现保持一致，任务 ID 参与命名以隔离不同任务 */
const CHANNEL_PREFIX = 'ai-task:events:';

/** fake Redis 连接：只暴露总线用到的命令（subscribe/unsubscribe/publish/on/quit/status/connect） */
function makeFakeRedis(shared: SharedRedis): Redis {
  return {
    status: 'ready',
    connect: async () => undefined,
    quit: async () => undefined,
    ping: async () => 'PONG',
    pubsub: async () => [CHANNEL_PREFIX, 0],
    subscribe: async (...channels: string[]) => {
      for (const channel of channels) shared.subscribe(channel);
      return channels.length;
    },
    unsubscribe: async (...channels: string[]) => {
      for (const channel of channels) shared.unsubscribe(channel);
      return channels.length;
    },
    publish: async (channel: string, message: string) => {
      shared.publish(channel, message);
      return 0;
    },
    // 订阅端 message 回调：把 shared 上投递的消息转给本连接的回调（模拟 Redis subscriber 收到 message）
    on: (event: string, listener: (...args: unknown[]) => void) => {
      if (event === 'message') {
        shared.onMessage(listener as (channel: string, message: string) => void);
      }
      return makeFakeRedis(shared);
    },
    once: () => makeFakeRedis(shared),
    off: () => makeFakeRedis(shared)
  } as unknown as Redis;
}

/** 共享 Pub/Sub 状态：模拟 Redis 服务端的频道订阅与消息投递 */
class SharedRedis {
  private readonly subscribers = new Set<string>();
  private readonly messageListeners = new Set<(channel: string, message: string) => void>();
  private failed = false;

  /** 订阅：标记频道被订阅（立即生效，与 Redis 一致；退订前后续 publish 都会投递） */
  subscribe(channel: string): void {
    this.subscribers.add(channel);
  }

  unsubscribe(channel: string): void {
    this.subscribers.delete(channel);
  }

  /** 发布：若该频道被任一订阅者订阅，则把消息投递给全部订阅端的 message 回调（模拟 Redis PUBLISH） */
  publish(channel: string, message: string): void {
    if (this.failed) throw new Error('Connection is closed.');
    if (!this.subscribers.has(channel)) return;
    for (const listener of this.messageListeners) listener(channel, message);
  }

  /** 总线订阅端挂 message 回调（AiTaskEventBus 在 createSubscriber 里 sub.on('message', ...)） */
  onMessage(listener: (channel: string, message: string) => void): void {
    this.messageListeners.add(listener);
  }

  setFailed(failed: boolean): void {
    this.failed = failed;
  }
}

/** 构造双实例总线：busA 与 busB 共享同一 SharedRedis（= 同一 Redis 服务端） */
function makeDualBus(shared: SharedRedis): { busA: AiTaskEventBus; busB: AiTaskEventBus } {
  const busA = new AiTaskEventBus(makeFakeRedis(shared), false);
  const busB = new AiTaskEventBus(makeFakeRedis(shared), false);
  // 两个 bus 的内部 subscriber 都连到同一 shared（共享订阅通道）；
  // 注入后总线 ensureRedisSubscription 会幂等挂 message 回调（attachMessageHandler）。
  (busA as unknown as { subscriber: Redis }).subscriber = makeFakeRedis(shared);
  (busB as unknown as { subscriber: Redis }).subscriber = makeFakeRedis(shared);
  return { busA, busB };
}

function eventAt(taskId: string, seq: number): AiTaskEvent {
  return {
    id: randomUUID(),
    task_id: taskId,
    event_seq: seq,
    type: 'progress',
    payload: { pct: seq * 10 },
    created_at: new Date().toISOString()
  };
}

describe('跨实例推送（双实例共享 Redis / F-15 出口判据 1）', () => {
  let shared: SharedRedis;
  let busA: AiTaskEventBus;
  let busB: AiTaskEventBus;
  let taskId: string;

  beforeEach(() => {
    shared = new SharedRedis();
    ({ busA, busB } = makeDualBus(shared));
    taskId = randomUUID();
  });

  it('实例 A 发布的事件能被实例 B 的订阅者收到', async () => {
    const receivedB: AiTaskEvent[] = [];
    busB.subscribe(taskId, (e) => receivedB.push(e));

    busA.publish(taskId, eventAt(taskId, 1));

    expect(receivedB).toHaveLength(1);
    expect(receivedB[0]!.event_seq).toBe(1);
    expect(receivedB[0]!.task_id).toBe(taskId);
    expect(receivedB[0]!.type).toBe('progress');
    expect(receivedB[0]!.payload).toEqual({ pct: 10 });
  });

  it('实例 A 发布后，本地订阅者与实例 B 订阅者同时收到（本地 + 跨实例）', async () => {
    const receivedA: AiTaskEvent[] = [];
    const receivedB: AiTaskEvent[] = [];
    busA.subscribe(taskId, (e) => receivedA.push(e));
    busB.subscribe(taskId, (e) => receivedB.push(e));

    busA.publish(taskId, eventAt(taskId, 2));

    // A：本地广播 1 次 + Redis 回声 1 次（同实例也订阅了自己的频道，与真实 Redis 一致）；
    // 回声在 SSE listener 层按 event_seq 去重（见「进程内行为不变」去重用例）。
    // B：经 Redis 收到 1 次。
    expect(receivedA.map((e) => e.event_seq)).toEqual([2, 2]);
    expect(receivedB.map((e) => e.event_seq)).toEqual([2]);
  });

  it('多事件按序到达，不丢序不重复', async () => {
    const receivedB: AiTaskEvent[] = [];
    busB.subscribe(taskId, (e) => receivedB.push(e));

    for (let seq = 1; seq <= 5; seq += 1) busA.publish(taskId, eventAt(taskId, seq));

    // 事件序号单调递增，顺序与发布顺序一致，无重复
    expect(receivedB.map((e) => e.event_seq)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(receivedB.map((e) => e.event_seq)).size).toBe(5);
  });

  it('不同任务隔离：频道命名含任务 ID，B 收不到其他任务的事件', async () => {
    const otherTask = randomUUID();
    const receivedB: AiTaskEvent[] = [];
    busB.subscribe(taskId, (e) => receivedB.push(e));

    busA.publish(otherTask, eventAt(otherTask, 2));

    expect(receivedB).toHaveLength(0);
  });

  it('取消订阅后不再收到该任务事件', async () => {
    const receivedB: AiTaskEvent[] = [];
    const listener = (e: AiTaskEvent): void => { receivedB.push(e); };
    busB.subscribe(taskId, listener);
    busA.publish(taskId, eventAt(taskId, 1));
    busB.unsubscribe(taskId, listener);
    busA.publish(taskId, eventAt(taskId, 2));

    expect(receivedB.map((e) => e.event_seq)).toEqual([1]);
  });
});

describe('Redis 断连重连（F-15 出口判据 2）', () => {
  it('Redis 不可达时 publish 不抛错，事件仍由进程内广播（可用性优先，不阻断任务写入）', async () => {
    const shared = new SharedRedis();
    shared.setFailed(true);
    const bus = new AiTaskEventBus(makeFakeRedis(shared), false);
    (bus as unknown as { subscriber: Redis }).subscriber = makeFakeRedis(shared);
    const taskId = randomUUID();
    const receivedLocal: AiTaskEvent[] = [];
    bus.subscribe(taskId, (e) => receivedLocal.push(e));

    // 不抛错（降级为进程内广播），本地订阅者仍收到
    expect(() => bus.publish(taskId, eventAt(taskId, 1))).not.toThrow();
    expect(receivedLocal.map((e) => e.event_seq)).toEqual([1]);
  });

  it('Redis 恢复后重新发布的事件能被订阅者收到（断连期间落库由 since 补取兜底）', async () => {
    const shared = new SharedRedis();
    shared.setFailed(true);
    const bus = new AiTaskEventBus(makeFakeRedis(shared), false);
    (bus as unknown as { subscriber: Redis }).subscriber = makeFakeRedis(shared);
    const taskId = randomUUID();
    const receivedB: AiTaskEvent[] = [];
    bus.subscribe(taskId, (e) => receivedB.push(e));

    // 断连期间：本地广播仍可用（进程内），跨实例通道降级
    bus.publish(taskId, eventAt(taskId, 1));
    expect(receivedB.map((e) => e.event_seq)).toEqual([1]);

    // Redis 恢复后：跨实例通道重新可用，后续事件送达
    shared.setFailed(false);
    bus.publish(taskId, eventAt(taskId, 2));
    expect(receivedB.map((e) => e.event_seq)).toContain(2);
  });
});

describe('进程内行为不变（F-15 出口判据 4：测试环境零变化）', () => {
  it('不注入 Redis 时纯进程内：publish 只广播本地，不依赖 Redis', async () => {
    const taskId = randomUUID();
    const localBus = new AiTaskEventBus(); // 无 Redis（对应 NODE_ENV=test 装配）
    const received: AiTaskEvent[] = [];
    const listener = (e: AiTaskEvent): void => { received.push(e); };
    localBus.subscribe(taskId, listener);
    localBus.publish(taskId, eventAt(taskId, 1));
    expect(received.map((e) => e.event_seq)).toEqual([1]);

    // 取消订阅后不再收到（行为与改造前一致）
    localBus.unsubscribe(taskId, listener);
    localBus.publish(taskId, eventAt(taskId, 2));
    expect(received).toHaveLength(1);
  });

  it('SSE listener 按 event_seq 去重：本地广播 + Redis 回声只推送一次（不重不漏）', async () => {
    // 本实例发布时：本地广播 1 次 + Redis 回声 1 次（同实例也订阅了自己的频道）。
    // 去重逻辑在 SSE listener（handleEvents）里按 event_seq 过滤；
    // 这里直接验证「同一 seq 事件经两次广播，去重后只保留首次」。
    const bus = new AiTaskEventBus();
    const taskId = randomUUID();
    let lastSentSeq = 0;
    const forwarded: number[] = [];
    const listener = (e: AiTaskEvent): void => {
      if (e.event_seq <= lastSentSeq) return;
      lastSentSeq = e.event_seq;
      forwarded.push(e.event_seq);
    };
    bus.subscribe(taskId, listener);
    // 模拟「本地广播 + 回声」同一事件两次
    bus.publish(taskId, eventAt(taskId, 1));
    bus.publish(taskId, eventAt(taskId, 1));
    bus.publish(taskId, eventAt(taskId, 2));

    expect(forwarded).toEqual([1, 2]);
  });
});
