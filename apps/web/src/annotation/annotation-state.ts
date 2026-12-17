// M-Ed-6 T06：批注聚合读取的前端状态与按章缓存。
// 真源：02-技术方案 §4.2 规则 5 / §7.1、03-任务规划 T06。
// 口径：
//   - 前端按 chapter_version 缓存；版本变化才重新读取；
//   - 本端创建/解除引用后调用 reload() 主动刷新（不做轮询）；
//   - editor.annotationLayer 关闭时不发任何请求，返回空状态（D04/D17）。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChapterAnnotationsResponse } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { fetchChapterAnnotations } from './annotation-client';

export interface ChapterAnnotationCacheEntry {
  response: ChapterAnnotationsResponse;
}

/** 单章缓存：同章同版本命中；版本推进后视为失效 */
export class ChapterAnnotationCache {
  private readonly entries = new Map<string, ChapterAnnotationCacheEntry>();

  get(chapterId: string, version: number): ChapterAnnotationsResponse | undefined {
    const entry = this.entries.get(chapterId);
    if (!entry) return undefined;
    return entry.response.chapter_version === version ? entry.response : undefined;
  }

  set(response: ChapterAnnotationsResponse): void {
    this.entries.set(response.chapter_id, { response });
  }

  delete(chapterId: string): void {
    this.entries.delete(chapterId);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

const ERROR_LABEL: Record<string, string> = {
  ANNOTATION_CHAPTER_NOT_FOUND: '章节不存在或无权限',
  FORBIDDEN: '没有权限读取本章批注'
};

/** 把接口错误翻译为可读提示（失败不阻塞写作） */
export function annotationErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    return ERROR_LABEL[cause.code] ?? cause.message ?? '批注加载失败';
  }
  if (cause instanceof Error && cause.message) return cause.message;
  return '批注加载失败';
}

export interface ChapterAnnotationsState {
  response: ChapterAnnotationsResponse | null;
  loading: boolean;
  error: string;
  /** 主动刷新：忽略缓存重新读取（本端创建/解除引用后调用） */
  reload: () => void;
}

export interface UseChapterAnnotationsOptions {
  workId: string;
  chapterId: string;
  /** 当前权威章节版本；变化时重新读取 */
  version: number;
  /** editor.annotationLayer：关闭时不请求接口 */
  enabled: boolean;
  /** 可注入的缓存（测试/多面板共享）；缺省每个 hook 实例自建 */
  cache?: ChapterAnnotationCache | undefined;
  /** 可注入的读取实现（测试用）；缺省走 annotation-client */
  load?: ((workId: string, chapterId: string) => Promise<ChapterAnnotationsResponse>) | undefined;
}

/**
 * 本章批注读取 hook：开关关闭 → 不发请求、返回空状态；
 * 开关开启 → 先查缓存，未命中才请求；版本变化/主动刷新触发重读。
 */
export function useChapterAnnotations(options: UseChapterAnnotationsOptions): ChapterAnnotationsState {
  const { workId, chapterId, version, enabled } = options;
  const cacheRef = useRef<ChapterAnnotationCache | undefined>(undefined);
  if (!cacheRef.current) cacheRef.current = options.cache ?? new ChapterAnnotationCache();
  const cache = cacheRef.current;
  const loadRef = useRef(options.load);
  loadRef.current = options.load;
  const [response, setResponse] = useState<ChapterAnnotationsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // reload 令牌：递增即强制重读（忽略缓存）
  const [reloadToken, setReloadToken] = useState(0);
  const forceRef = useRef(false);
  // 章节切换时先清空上一章的聚合，避免新章节渲染前闪现旧批注
  const chapterRef = useRef('');

  const reload = useCallback((): void => {
    forceRef.current = true;
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    if (!enabled || !workId || !chapterId) {
      setResponse(null);
      setLoading(false);
      setError('');
      return;
    }
    const forced = forceRef.current;
    forceRef.current = false;
    if (chapterRef.current !== chapterId) {
      chapterRef.current = chapterId;
      setResponse(null);
    }
    if (!forced) {
      const cached = cache.get(chapterId, version);
      if (cached) {
        setResponse(cached);
        setLoading(false);
        setError('');
        return;
      }
    }
    let cancelled = false;
    const loader = loadRef.current ?? fetchChapterAnnotations;
    setLoading(true);
    setError('');
    loader(workId, chapterId)
      .then((next) => {
        if (cancelled) return;
        cache.set(next);
        setResponse(next);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setResponse(null);
        setError(annotationErrorMessage(cause));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cache, chapterId, enabled, reloadToken, version, workId]);

  return { response, loading, error, reload };
}
