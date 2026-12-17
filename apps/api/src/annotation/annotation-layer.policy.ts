// M-Ed-6 T10 批注层灰度策略（设计 02 §十：按作者/作品白名单开启；回滚只关开关，数据保留）
// 口径：
//   - ANNOTATION_LAYER=true：全量放行（白名单失效，可直接下线配置）；
//   - ANNOTATION_LAYER=false（生产默认）：作者命中 AUTHOR_WHITELIST 或作品命中 WORK_WHITELIST 才放行；
//     两者均未命中 → 503 `ANNOTATION_LAYER_DISABLED`（与 CHARACTER_PROFILE_CARD 关闭态一致）；
//   - 关闭只停用读取与写入入口，不删任何数据（评论/角色锚点/引用全部保留），重新打开即恢复。
import { ServiceUnavailableException } from '@nestjs/common';
import { env } from '../config/env';

export const ANNOTATION_LAYER_DISABLED = 'ANNOTATION_LAYER_DISABLED';

export interface AnnotationLayerConfig {
  ANNOTATION_LAYER: boolean;
  ANNOTATION_LAYER_AUTHOR_WHITELIST: string[];
  ANNOTATION_LAYER_WORK_WHITELIST: string[];
}

export interface AnnotationLayerSubject {
  authorId: string;
  workId: string;
}

/** 是否放行：总开关开 → 全量；否则按作者/作品白名单命中 */
export function isAnnotationLayerAllowed(
  config: AnnotationLayerConfig,
  subject: AnnotationLayerSubject
): boolean {
  if (config.ANNOTATION_LAYER) return true;
  return (
    config.ANNOTATION_LAYER_AUTHOR_WHITELIST.includes(subject.authorId) ||
    config.ANNOTATION_LAYER_WORK_WHITELIST.includes(subject.workId)
  );
}

/** 未放行统一 503；错误码落在 HTTP `error.details.code` */
export function assertAnnotationLayerAllowed(
  subject: AnnotationLayerSubject,
  config: AnnotationLayerConfig = env
): void {
  if (isAnnotationLayerAllowed(config, subject)) return;
  throw new ServiceUnavailableException({
    code: ANNOTATION_LAYER_DISABLED,
    message: '正文批注层未启用'
  });
}
