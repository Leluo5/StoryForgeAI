import { describe, expect, it } from 'vitest';
import {
  createBuildTimer,
  createFpsSampler,
  defaultNow,
  readMetrics,
  startFpsSampler,
  type FrameScheduler
} from './metrics';

function fakeClock(start: number) {
  let value = start;
  return {
    now: (): number => value,
    advance: (delta: number): void => {
      value += delta;
    },
    set: (next: number): void => {
      value = next;
    }
  };
}

describe('createBuildTimer', () => {
  it('按注入时钟返回构建耗时并保留最近值', () => {
    const clock = fakeClock(10);
    const timer = createBuildTimer(clock.now);

    expect(timer.end()).toBe(0);
    expect(timer.last()).toBe(0);

    timer.start();
    clock.advance(4);
    expect(timer.end()).toBe(4);
    expect(timer.last()).toBe(4);

    timer.start();
    clock.advance(6);
    expect(timer.end()).toBe(6);
    expect(timer.last()).toBe(6);
  });

  it('时钟回拨时不返回负数', () => {
    const clock = fakeClock(100);
    const timer = createBuildTimer(clock.now);
    timer.start();
    clock.set(90);
    expect(timer.end()).toBe(0);
  });
});

describe('defaultNow', () => {
  it('返回有限数值', () => {
    const value = defaultNow();
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  });
});

describe('createFpsSampler', () => {
  it('按 1s 窗口计算 FPS', () => {
    const sampler = createFpsSampler();
    for (let timestamp = 0; timestamp <= 960; timestamp += 16) sampler.frame(timestamp);
    // 61 帧跨度 960ms → (61 - 1) * 1000 / 960 = 62.5
    expect(sampler.fps(960)).toBeCloseTo(62.5, 5);
  });

  it('丢弃窗口外旧帧，不足两帧返回 0', () => {
    const sampler = createFpsSampler();
    for (let timestamp = 0; timestamp <= 960; timestamp += 16) sampler.frame(timestamp);
    sampler.frame(2000);
    expect(sampler.fps(2000)).toBe(0);

    sampler.frame(2016);
    expect(sampler.fps(2016)).toBeCloseTo(62.5, 5);
  });

  it('忽略乱序与非有限时间戳', () => {
    const sampler = createFpsSampler();
    sampler.frame(100);
    sampler.frame(90);
    sampler.frame(Number.NaN);
    expect(sampler.fps(100)).toBe(0);
  });

  it('reset 清空窗口', () => {
    const sampler = createFpsSampler();
    sampler.frame(0);
    sampler.frame(16);
    expect(sampler.fps(16)).toBeGreaterThan(0);
    sampler.reset();
    expect(sampler.fps(16)).toBe(0);
  });

  it('窗口必须为正数', () => {
    expect(() => createFpsSampler(0)).toThrow('windowMs must be positive');
  });
});

interface FakeScheduler {
  scheduler: FrameScheduler;
  callbacks: Array<(timestamp: number) => void>;
  cancelled: () => number;
}

function fakeScheduler(): FakeScheduler {
  const callbacks: Array<(timestamp: number) => void> = [];
  let cancelled = 0;
  return {
    scheduler: {
      request(callback: (timestamp: number) => void): number {
        callbacks.push(callback);
        return callbacks.length;
      },
      cancel(): void {
        cancelled += 1;
      }
    },
    callbacks,
    cancelled: () => cancelled
  };
}

describe('startFpsSampler', () => {
  it('每帧喂入时间戳，停止后取消调度且幂等', () => {
    const sampler = createFpsSampler();
    const fake = fakeScheduler();
    const stop = startFpsSampler(sampler, fake.scheduler);

    fake.callbacks.shift()?.(0);
    fake.callbacks.shift()?.(16);
    expect(sampler.fps(16)).toBeGreaterThan(50);

    stop();
    expect(fake.cancelled()).toBe(1);
    stop();
    expect(fake.cancelled()).toBe(1);
  });
});

describe('readMetrics', () => {
  it('组合构建耗时、widget 数与 FPS', () => {
    const clock = fakeClock(0);
    const timer = createBuildTimer(clock.now);
    timer.start();
    clock.advance(4);
    timer.end();

    const sampler = createFpsSampler();
    sampler.frame(0);
    sampler.frame(16);

    expect(readMetrics(timer, 12, sampler, 16)).toEqual({
      buildMs: 4,
      widgetCount: 12,
      fps: 62.5
    });
  });

  it('没有 FPS 采样器时返回 0', () => {
    const timer = createBuildTimer(() => 0);
    expect(readMetrics(timer, 3)).toEqual({ buildMs: 0, widgetCount: 3, fps: 0 });
  });
});
