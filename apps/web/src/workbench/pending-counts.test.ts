import { describe, expect, it } from 'vitest';
import type { WorkNavigationResponse } from '@storyforge/contracts';
import {
  PENDING_COUNTS_TTL_MS,
  loadPendingCounts,
  pendingCountsCacheKey,
  readCachedPendingCounts,
  summarizeNavigation,
  writeCachedPendingCounts
} from './pending-counts';

const WORK = '11111111-1111-4111-8111-111111111111';
const CH1 = '22222222-2222-4222-8222-222222222222';
const CH2 = '33333333-3333-4333-8333-333333333333';

function navigation(): WorkNavigationResponse {
  return {
    work_id: WORK,
    volumes: [
      {
        id: '44444444-4444-4444-8444-444444444444', title: '第一卷', position: 0, chapter_count: 2,
        word_count: 0, word_target: 0,
        chapters: [
          {
            id: CH1, volume_id: '44444444-4444-4444-8444-444444444444', title: '第一章', position: 0,
            stage: 'draft', word_count: 10, word_target: 0,
            pending: { revisions: 2, todos: 1, comments: 3 }, last_edited_at: null
          },
          {
            id: CH2, volume_id: '44444444-4444-4444-8444-444444444444', title: '第二章', position: 1,
            stage: 'draft', word_count: 0, word_target: 0,
            pending: { revisions: 0, todos: 4, comments: 0 }, last_edited_at: null
          }
        ]
      }
    ],
    totals: { chapter_count: 2, word_count: 10, word_target: 0 }
  } as WorkNavigationResponse;
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); }
  };
}

describe('W20 待处理计数', () => {
  it('按当前章汇总，另给全书记数', () => {
    const counts = summarizeNavigation(navigation(), CH1);
    expect(counts).toMatchObject({ revisions: 2, todos: 1, comments: 3, total: 6 });
    expect(counts).toMatchObject({ workRevisions: 2, workTodos: 5, workComments: 3, workTotal: 10 });
  });

  it('章节不在导航里时当前章记 0，不做假数据', () => {
    const counts = summarizeNavigation(navigation(), 'missing');
    expect(counts.total).toBe(0);
    expect(counts.workTotal).toBe(10);
  });

  it('缓存 60 秒内命中，过期后失效', () => {
    const storage = memoryStorage();
    const counts = summarizeNavigation(navigation(), CH1);
    writeCachedPendingCounts(WORK, CH1, counts, storage, 1_000);
    expect(storage.getItem(pendingCountsCacheKey(WORK, CH1))).toContain('total');
    expect(readCachedPendingCounts(WORK, CH1, storage, 2_000)?.total).toBe(6);
    expect(readCachedPendingCounts(WORK, CH1, storage, 1_000 + PENDING_COUNTS_TTL_MS + 1)).toBeNull();
  });

  it('缓存未命中时请求 /navigation 并回写；请求失败返回 null 不抛错', async () => {
    const storage = memoryStorage();
    let calls = 0;
    const counts = await loadPendingCounts(WORK, CH1, {
      storage,
      now: 5_000,
      fetchNavigation: async () => { calls += 1; return navigation(); }
    });
    expect(counts?.total).toBe(6);
    expect(calls).toBe(1);
    // 第二次走缓存，不再请求
    const cached = await loadPendingCounts(WORK, CH1, {
      storage,
      now: 6_000,
      fetchNavigation: async () => { calls += 1; return navigation(); }
    });
    expect(cached?.total).toBe(6);
    expect(calls).toBe(1);

    const failed = await loadPendingCounts(WORK, CH2, {
      storage,
      now: 7_000,
      fetchNavigation: async () => { throw new Error('offline'); }
    });
    expect(failed).toBeNull();
  });
});
