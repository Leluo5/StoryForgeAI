// M-Rec-1 T01 推荐行为事件存储单测
// 口径：批量落库显式 id；存储失败整批可丢（D10）；近 24h cite/add_gen 记正反馈、7 天 dismiss 屏蔽（D03/D02）。

import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RecommendationEventsService } from './recommendation-events.service';
import { RecommendationEventEntity } from '../../database/recommendation-event.entity';

describe('RecommendationEventsService', () => {
  const AUTHOR = randomUUID();
  const WORK = randomUUID();
  const repo = { insert: vi.fn(), find: vi.fn() } as unknown as Repository<RecommendationEventEntity>;
  const ds = { getRepository: vi.fn(() => repo) } as unknown as DataSource;
  const service = new RecommendationEventsService(ds);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('空事件不写库，也不报错', async () => {
    const outcome = await service.record(AUTHOR, WORK, []);
    expect(outcome).toEqual({ recorded: 0, rejected: 0, degraded: false });
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('批量落库：显式 id、缺省 chapter/position 归一为 null，request_id 透传', async () => {
    (repo.insert as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({});
    const entryId = randomUUID();
    const chapterId = randomUUID();

    const outcome = await service.record(
      AUTHOR,
      WORK,
      [
        { type: 'cite', entry_id: entryId, chapter_id: chapterId, ts: 1_732_000_000_000 },
        { type: 'impress', entry_id: entryId, position: 2 }
      ],
      'req-1'
    );

    expect(outcome).toEqual({ recorded: 2, rejected: 0, degraded: false });
    const rows = (repo.insert as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      author_id: AUTHOR,
      work_id: WORK,
      entry_id: entryId,
      event_type: 'cite',
      chapter_id: chapterId,
      request_id: 'req-1',
      position: null
    });
    expect(rows[1]).toMatchObject({
      event_type: 'impress',
      chapter_id: null,
      position: 2
    });
    for (const row of rows) {
      expect(typeof row.id).toBe('string');
      expect((row.id as string).length).toBe(36);
    }
  });

  it('存储失败 → 整批丢弃并标记 degraded，不抛错（D10）', async () => {
    (repo.insert as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('pg down'));

    const outcome = await service.record(AUTHOR, WORK, [{ type: 'cite', entry_id: randomUUID() }]);

    expect(outcome).toEqual({ recorded: 0, rejected: 1, degraded: true });
  });

  it('信号：近 24h cite/add_gen 记正反馈，7 天 dismiss 屏蔽，过期别名不计', async () => {
    const now = new Date('2026-12-12T00:00:00.000Z');
    const fresh = new Date('2026-12-11T23:00:00.000Z').getTime();
    const stale = new Date('2026-12-09T00:00:00.000Z').getTime();
    const recent = new Date('2026-12-10T00:00:00.000Z').getTime();
    const rows = [
      { entry_id: 'a', event_type: 'cite', created_at: new Date(fresh) },
      { entry_id: 'b', event_type: 'add_gen', created_at: new Date(fresh) },
      { entry_id: 'c', event_type: 'cite', created_at: new Date(stale) },
      { entry_id: 'd', event_type: 'dismiss', created_at: new Date(recent) },
      { entry_id: 'e', event_type: 'open', created_at: new Date(fresh) }
    ];
    (repo.find as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(rows);

    const signals = await service.loadSignals(AUTHOR, WORK, now);

    expect(signals.degraded).toBe(false);
    expect(signals.recent_positive_ids.sort()).toEqual(['a', 'b']);
    expect(signals.blocked_ids).toEqual(['d']);
  });

  it('信号读取失败 → 返回空信号 + degraded，不阻断推荐（D02）', async () => {
    (repo.find as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('pg down'));

    const signals = await service.loadSignals(AUTHOR, WORK);

    expect(signals).toEqual({ recent_positive_ids: [], blocked_ids: [], degraded: true });
  });
});
