import { describe, expect, it } from 'vitest';
import { DECORATION_CONFIG } from './config';

describe('DECORATION_CONFIG', () => {
  it('暴露 M-Ed-3 设计稿的默认阈值', () => {
    expect(DECORATION_CONFIG).toEqual({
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
    });
  });

  it('冻结配置，避免运行时被误改', () => {
    expect(Object.isFrozen(DECORATION_CONFIG)).toBe(true);
  });
});
