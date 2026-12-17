// M-Ed-6 T10 批注层灰度策略单测（设计 02 §十）
// 口径：总开关开 → 全量；关闭 → 作者/作品白名单命中才放行；都未命中 503 ANNOTATION_LAYER_DISABLED。
import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_LAYER_DISABLED,
  assertAnnotationLayerAllowed,
  isAnnotationLayerAllowed,
  type AnnotationLayerConfig
} from './annotation-layer.policy';

const SUBJECT = { authorId: 'author-1', workId: 'work-1' };

function config(overrides: Partial<AnnotationLayerConfig> = {}): AnnotationLayerConfig {
  return {
    ANNOTATION_LAYER: false,
    ANNOTATION_LAYER_AUTHOR_WHITELIST: [],
    ANNOTATION_LAYER_WORK_WHITELIST: [],
    ...overrides
  };
}

describe('批注层灰度策略', () => {
  it('总开关开启：全量放行（白名单不再参与）', () => {
    expect(isAnnotationLayerAllowed(config({ ANNOTATION_LAYER: true }), SUBJECT)).toBe(true);
    expect(() =>
      assertAnnotationLayerAllowed(SUBJECT, config({ ANNOTATION_LAYER: true }))
    ).not.toThrow();
  });

  it('关闭且无白名单：503 ANNOTATION_LAYER_DISABLED', () => {
    expect(isAnnotationLayerAllowed(config(), SUBJECT)).toBe(false);
    try {
      assertAnnotationLayerAllowed(SUBJECT, config());
      throw new Error('应当抛出 503');
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect((err as ServiceUnavailableException).getResponse()).toMatchObject({
        code: ANNOTATION_LAYER_DISABLED
      });
    }
  });

  it('关闭：作者命中白名单放行', () => {
    expect(
      isAnnotationLayerAllowed(config({ ANNOTATION_LAYER_AUTHOR_WHITELIST: ['author-1'] }), SUBJECT)
    ).toBe(true);
  });

  it('关闭：作品命中白名单放行', () => {
    expect(
      isAnnotationLayerAllowed(config({ ANNOTATION_LAYER_WORK_WHITELIST: ['work-1'] }), SUBJECT)
    ).toBe(true);
  });

  it('关闭：白名单未命中（作者/作品都不在）拦截', () => {
    expect(
      isAnnotationLayerAllowed(
        config({
          ANNOTATION_LAYER_AUTHOR_WHITELIST: ['author-2'],
          ANNOTATION_LAYER_WORK_WHITELIST: ['work-2']
        }),
        SUBJECT
      )
    ).toBe(false);
  });
});
