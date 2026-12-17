import type { AnnotationKind, AnnotationRef, AnnotationState } from '@storyforge/contracts';

// M-Ed-6 T03 批注聚合读取的内部契约（设计 02 §四）
// 边界：适配器只查当前章、只做行级映射；位置解析与段落计数一律在客户端。
export interface AnnotationQueryContext {
  authorId: string;
  workId: string;
  chapterId: string;
  /** 本次需要聚合的 kind（服务端已按白名单解析） */
  kinds: Set<AnnotationKind>;
  /** state 过滤；null 表示默认口径（排除 hidden/detached/invalid） */
  states: Set<AnnotationState> | null;
  /** 是否包含已解决评论（默认 false） */
  includeResolved: boolean;
}

export interface AnnotationAdapter {
  /** 警告前缀（partial 时写入 warnings） */
  readonly name: string;
  /** 该适配器覆盖的 kind；service 只调用命中的适配器 */
  readonly kinds: readonly AnnotationKind[];
  load(context: AnnotationQueryContext): Promise<AnnotationRef[]>;
}
