import { Injectable } from '@nestjs/common';
import type { AnnotationRef } from '@storyforge/contracts';
import type { AnnotationAdapter } from './annotation.types';

// M-Ed-6 T03 剧情锚点适配器占位（设计 02 §4.3）
// M3c-4 剧情锚点尚未验收（plot_node_text_anchors 未落地），本期固定返回空数组：
// 不伪造数据、不产生 partial 警告；M3c-4 验收后在此接入查询与映射。
@Injectable()
export class PlotAnchorAdapter implements AnnotationAdapter {
  readonly name = 'plot_anchor';
  readonly kinds = ['plot_anchor'] as const;

  async load(): Promise<AnnotationRef[]> {
    return [];
  }
}
