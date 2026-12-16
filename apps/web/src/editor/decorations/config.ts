// M-Ed-3 T01：装饰层可调阈值。
// 真源：写作工作台 M-Ed-3 §3.2–§3.4、§五；阈值全部集中于此，便于按埋点回收调整。

export interface DecorationConfig {
  /** 视口上下各预生成的缓冲高度（px，约一屏） */
  bufferPx: number;
  /** 单帧 widget 上限，超出按优先级降级为 inline */
  maxWidgetsPerFrame: number;
  /** L1 轻降级：单章字符数阈值 */
  l1DocChars: number;
  /** L1 轻降级：锚点总数阈值 */
  l1AnchorCount: number;
  /** L2 重降级：单帧构建耗时阈值（ms） */
  l2BuildMs: number;
  /** L2 重降级：连续慢帧次数 */
  l2ConsecutiveFrames: number;
  /** L2 重降级：滚动 FPS 下限 */
  l2Fps: number;
  /** L2 重降级：无异常持续多久后自动回 L1（ms） */
  l2RecoverMs: number;
  /** L3 性能模式：L2 持续多久后自动进入（ms） */
  l3AutoMs: number;
  /** 手动锁 L0 后仍可自动降级的硬 FPS 下限（低于此值无视锁定） */
  fpsHardFloor: number;
  /** 自动降级预热：编辑器挂载后该窗口内的慢帧/FPS 不参与自动降级（首屏与首次排版不具代表性） */
  autoTierWarmupMs: number;
}

export const DECORATION_CONFIG = Object.freeze({
  bufferPx: 800,
  maxWidgetsPerFrame: 300,
  l1DocChars: 30_000,
  l1AnchorCount: 800,
  l2BuildMs: 20,
  l2ConsecutiveFrames: 3,
  l2Fps: 30,
  l2RecoverMs: 60_000,
  l3AutoMs: 180_000,
  fpsHardFloor: 15,
  autoTierWarmupMs: 5_000
} satisfies DecorationConfig);
