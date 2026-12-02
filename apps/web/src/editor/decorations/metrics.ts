// M-Ed-3 T01：装饰层测量埋点。
// 只做计时、帧率与指标快照，不读写 DOM、不产生事务；时钟与帧调度均可注入，便于单测。

/** 单调时钟；默认优先 performance.now，缺失时回退 Date.now */
export type Now = () => number;

export function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

const BUILD_START_MARK = 'editor:decorations:build:start';
const BUILD_END_MARK = 'editor:decorations:build:end';
const BUILD_MEASURE = 'editor:decorations:build';

function mark(name: string): void {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
  try {
    performance.mark(name);
  } catch {
    // 埋点失败不影响主流程
  }
}

function measure(): void {
  if (typeof performance === 'undefined' || typeof performance.measure !== 'function') return;
  try {
    performance.measure(BUILD_MEASURE, BUILD_START_MARK, BUILD_END_MARK);
  } catch {
    // 两侧 mark 缺失时 measure 会抛错，直接忽略
  }
}

export interface BuildTimer {
  start(): void;
  /** 结束一次构建并返回本次耗时（ms）；未 start 时返回 0 */
  end(): number;
  /** 最近一次构建耗时（ms） */
  last(): number;
}

/** 构建计时器：同时写 performance mark/measure 供 DevTools 与外部采样读取 */
export function createBuildTimer(now: Now = defaultNow): BuildTimer {
  let startedAt: number | null = null;
  let lastMs = 0;

  return {
    start(): void {
      startedAt = now();
      mark(BUILD_START_MARK);
    },
    end(): number {
      if (startedAt === null) return 0;
      lastMs = Math.max(0, now() - startedAt);
      startedAt = null;
      mark(BUILD_END_MARK);
      measure();
      return lastMs;
    },
    last(): number {
      return lastMs;
    }
  };
}

export interface FpsSampler {
  readonly windowMs: number;
  /** 记录一帧（rAF 时间戳，ms）；乱序或非有限值忽略 */
  frame(timestamp: number): void;
  /** 最近 windowMs 内的 FPS；不足两帧返回 0 */
  fps(now?: number): number;
  reset(): void;
}

/** 滚动 FPS 采样：维护 1s 滑动窗口，由 rAF 驱动 frame() */
export function createFpsSampler(windowMs = 1000): FpsSampler {
  if (!(windowMs > 0)) throw new Error('windowMs must be positive');

  let timestamps: number[] = [];

  return {
    windowMs,
    frame(timestamp: number): void {
      if (!Number.isFinite(timestamp)) return;
      const last = timestamps[timestamps.length - 1];
      if (last !== undefined && timestamp < last) return;
      timestamps.push(timestamp);
      const cutoff = timestamp - windowMs;
      let drop = 0;
      while (drop < timestamps.length - 1 && (timestamps[drop] ?? 0) < cutoff) drop += 1;
      if (drop > 0) timestamps = timestamps.slice(drop);
    },
    fps(now = timestamps[timestamps.length - 1] ?? 0): number {
      if (timestamps.length < 2) return 0;
      const cutoff = now - windowMs;
      const within = timestamps.filter((timestamp) => timestamp >= cutoff);
      const first = within[0];
      const last = within[within.length - 1];
      if (within.length < 2 || first === undefined || last === undefined) return 0;
      const span = last - first;
      return span > 0 ? ((within.length - 1) * 1000) / span : 0;
    },
    reset(): void {
      timestamps = [];
    }
  };
}

/** 帧调度抽象：默认为 rAF，测试可注入假调度器 */
export interface FrameScheduler {
  request(callback: (timestamp: number) => void): number;
  cancel(handle: number): void;
}

export const defaultFrameScheduler: FrameScheduler = {
  request(callback: (timestamp: number) => void): number {
    if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
    return setTimeout(() => callback(defaultNow()), 16) as unknown as number;
  },
  cancel(handle: number): void {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
    else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
  }
};

/** 启动 rAF 采样循环，返回停止函数（幂等） */
export function startFpsSampler(sampler: FpsSampler, scheduler: FrameScheduler = defaultFrameScheduler): () => void {
  let handle = 0;
  let stopped = false;

  const loop = (timestamp: number): void => {
    if (stopped) return;
    sampler.frame(timestamp);
    handle = scheduler.request(loop);
  };

  handle = scheduler.request(loop);
  return (): void => {
    if (stopped) return;
    stopped = true;
    scheduler.cancel(handle);
  };
}

/** T08 上报的快照：构建耗时 + 当帧 widget 数 + 当前 FPS */
export interface DecorationMetrics {
  buildMs: number;
  widgetCount: number;
  fps: number;
}

export function readMetrics(
  timer: BuildTimer,
  widgetCount: number,
  sampler?: FpsSampler,
  now?: number
): DecorationMetrics {
  return {
    buildMs: timer.last(),
    widgetCount,
    fps: sampler ? sampler.fps(now) : 0
  };
}
