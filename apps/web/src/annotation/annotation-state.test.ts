import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChapterAnnotationsResponse } from '@storyforge/contracts';
import { ChapterAnnotationCache, useChapterAnnotations } from './annotation-state';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';

function response(version: number, chapter = chapterId): ChapterAnnotationsResponse {
  return { chapter_id: chapter, chapter_version: version, partial: false, truncated: false, annotations: [] };
}

describe('ChapterAnnotationCache', () => {
  it('only hits when chapter version matches', () => {
    const cache = new ChapterAnnotationCache();
    cache.set(response(2));
    expect(cache.get(chapterId, 2)?.chapter_version).toBe(2);
    expect(cache.get(chapterId, 3)).toBeUndefined();
    expect(cache.get('other', 2)).toBeUndefined();
    cache.delete(chapterId);
    expect(cache.size).toBe(0);
  });
});

describe('useChapterAnnotations', () => {
  it('does not request anything while editor.annotationLayer is off', async () => {
    const load = vi.fn(async () => response(1));
    const { result } = renderHook(() =>
      useChapterAnnotations({ workId, chapterId, version: 1, enabled: false, load })
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(load).not.toHaveBeenCalled();
    expect(result.current.response).toBeNull();
  });

  it('loads once per chapter version and reuses the cache', async () => {
    const load = vi.fn(async (_workId: string, _chapterId: string) => response(4));
    const { result, rerender } = renderHook(
      ({ version, enabled }: { version: number; enabled: boolean }) =>
        useChapterAnnotations({ workId, chapterId, version, enabled, load }),
      { initialProps: { version: 4, enabled: true } }
    );
    await waitFor(() => expect(result.current.response?.chapter_version).toBe(4));
    expect(load).toHaveBeenCalledTimes(1);

    // 同一版本重渲染命中缓存，不再请求
    rerender({ version: 4, enabled: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(load).toHaveBeenCalledTimes(1);

    // 版本推进后缓存失效，重新读取
    load.mockResolvedValue(response(5));
    rerender({ version: 5, enabled: true });
    await waitFor(() => expect(result.current.response?.chapter_version).toBe(5));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reload forces a fresh read even when the version is unchanged', async () => {
    const load = vi.fn(async (_workId: string, _chapterId: string) => response(2));
    const { result } = renderHook(() =>
      useChapterAnnotations({ workId, chapterId, version: 2, enabled: true, load })
    );
    await waitFor(() => expect(result.current.response?.chapter_version).toBe(2));
    expect(load).toHaveBeenCalledTimes(1);

    act(() => result.current.reload());
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('turns the switch off without issuing a new request', async () => {
    const load = vi.fn(async (_workId: string, _chapterId: string) => response(1));
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChapterAnnotations({ workId, chapterId, version: 1, enabled, load }),
      { initialProps: { enabled: true } }
    );
    await waitFor(() => expect(result.current.response).not.toBeNull());
    rerender({ enabled: false });
    await waitFor(() => expect(result.current.response).toBeNull());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('surfaces a readable error without clearing the chapter', async () => {
    const load = vi.fn(async () => {
      throw new Error('网络断开');
    });
    const { result } = renderHook(() =>
      useChapterAnnotations({ workId, chapterId, version: 1, enabled: true, load })
    );
    await waitFor(() => expect(result.current.error).toBe('网络断开'));
    expect(result.current.response).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});
