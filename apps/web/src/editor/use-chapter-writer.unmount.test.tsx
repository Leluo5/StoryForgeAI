import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Fragment, Slice } from 'prosemirror-model';
import { ReplaceStep } from 'prosemirror-transform';
import { applyOperations, canonicalizeContent, createEmptyDocument, schema } from '@storyforge/editor-schema';
import type { Chapter, SaveChangeRequest } from '@storyforge/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WalStore } from '../persistence/wal';
import { useChapterWriter, type WriterLease } from './use-chapter-writer';

// 卸载后是否仍写 React 状态，只能从 setter 的调用侧观测：React 19 对已卸载组件的 setState
// 是静默 no-op，从渲染结果上看不出差别，故在本文件内包一层 useState 记录 setter 调用。
const probe = vi.hoisted(() => ({ armed: false, writes: [] as string[] }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function useState<S>(initial: S | (() => S)): [S, (value: S | ((previous: S) => S)) => void] {
    const [value, setValue] = actual.useState(initial);
    const tracked = (next: S | ((previous: S) => S)) => {
      if (probe.armed) probe.writes.push('setState');
      setValue(next);
    };
    return [value, tracked];
  }
  return { ...actual, useState };
});

const insert = new ReplaceStep(1, 1, new Slice(Fragment.from(schema.text('你')), 0, 0)).toJSON();
const document = applyOperations(createEmptyDocument(), [insert]).toJSON();
const digest = (value: unknown) => createHash('sha256').update(canonicalizeContent(value)).digest('hex');

describe('useChapterWriter 卸载后的异步结算', () => {
  beforeEach(() => {
    probe.armed = false;
    probe.writes = [];
  });

  it('does not write React state when the flush settles after unmount', async () => {
    const workId = crypto.randomUUID();
    const chapterId = crypto.randomUUID();
    const chapter: Chapter = {
      id: chapterId, work_id: workId, volume_id: crypto.randomUUID(), title: '第一章', position: 0,
      version: 0, content_hash: digest(createEmptyDocument()), document: createEmptyDocument()
    };
    const lease: WriterLease = {
      start: vi.fn().mockResolvedValue(true),
      takeover: vi.fn().mockResolvedValue(true),
      stop: vi.fn().mockResolvedValue(undefined),
      canWrite: () => true
    };
    const store = new WalStore();
    const acknowledge = vi.spyOn(store, 'acknowledge');
    // 服务端响应挂在外部：让 flush 在「已发出保存、尚未确认」的时刻跨过 unmount
    let settleSave: (() => void) | undefined;
    const saveChange = vi.fn().mockImplementation(
      (_workId: string, _chapterId: string, input: SaveChangeRequest) =>
        new Promise((resolve) => {
          settleSave = () => resolve({ change_id: input.change_id, server_version: 1, content_hash: digest(document) });
        })
    );
    const config = {
      workId, chapterId, clientId: crypto.randomUUID(), store, lease,
      loadChapter: vi.fn().mockResolvedValue(chapter),
      saveChange
    };

    const { result, unmount } = renderHook(() => useChapterWriter(config));
    await waitFor(() => expect(result.current.status).toBe('synced'));
    await act(() => result.current.append([insert], document));

    const flushing = result.current.flush();
    await waitFor(() => expect(saveChange).toHaveBeenCalledTimes(1));
    unmount();
    probe.armed = true;

    settleSave?.();
    await flushing;

    // 卸载后不写状态，但 WAL acknowledge 与租约逻辑照旧执行
    expect(probe.writes).toEqual([]);
    expect(acknowledge).toHaveBeenCalledWith(expect.any(String), 1, digest(document));
  });
});
