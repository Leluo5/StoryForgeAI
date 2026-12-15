import { describe, expect, it } from 'vitest';
import { aiTaskQueueConcurrency } from './ai-task.processor';

// M5 T04 / PF-04：队列并发上限为 8（M5-05「队列上限 8」），并保证误配不放大并发。
describe('aiTaskQueueConcurrency', () => {
  it('默认并发为 8', () => {
    expect(aiTaskQueueConcurrency(undefined)).toBe(8);
    expect(aiTaskQueueConcurrency('')).toBe(8);
  });

  it('环境变量可覆盖并收敛到 1–32', () => {
    expect(aiTaskQueueConcurrency('1')).toBe(1);
    expect(aiTaskQueueConcurrency('6')).toBe(6);
    expect(aiTaskQueueConcurrency('0')).toBe(1);
    expect(aiTaskQueueConcurrency('999')).toBe(32);
  });

  it('非法值回落默认 8', () => {
    expect(aiTaskQueueConcurrency('abc')).toBe(8);
    expect(aiTaskQueueConcurrency('NaN')).toBe(8);
  });
});
