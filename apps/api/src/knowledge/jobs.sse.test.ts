// 知识库作业 SSE 帧序列化单测（M3c-3 技术方案 §4.5 / 契约 §5.7.2、knowledgeJobEventSchema）
// 断言：event:/id: 行、data 顶层 type / job_id / progress，且重放顺序与 after_seq 语义不变。
import { KnowledgeJobEventBus, KnowledgeJobSseService, type SseSink } from './jobs.sse';
import type { DataSource } from 'typeorm';

const JOB_ID = '11111111-1111-4111-8111-111111111111';

function fakeDataSource(events: Array<{ event_seq: number; type: string; payload: unknown; created_at: Date }>): DataSource {
  return {
    getRepository: (entity: unknown) => {
      const name = (entity as { name?: string }).name;
      if (name === 'KnowledgeJobEntity') {
        return {
          findOneBy: async () => ({
            id: JOB_ID,
            status: 'succeeded',
            event_seq: events.length,
            result: {},
            created_at: new Date('2026-12-20T00:00:00.000Z')
          })
        };
      }
      return { find: async () => events };
    }
  } as unknown as DataSource;
}

function collect(): { sink: SseSink; frames: string[]; closed: () => boolean } {
  const frames: string[] = [];
  let closed = false;
  return {
    frames,
    sink: {
      write: (data: string) => {
        frames.push(data);
      },
      close: () => {
        closed = true;
      }
    },
    closed: () => closed
  };
}

describe('KnowledgeJobSseService · 帧格式', () => {
  it('输出 event:/id: 行，data 顶层含 type/job_id/progress，顺序与 seq 不变', async () => {
    const events = [
      { event_seq: 1, type: 'queued', payload: { kind: 'kb.type_detect' }, created_at: new Date('2026-12-20T00:00:01.000Z') },
      {
        event_seq: 2,
        type: 'progress',
        payload: { progress: { stage: 'kb.type_detect', processed: 1, total: 2, percent: 50 } },
        created_at: new Date('2026-12-20T00:00:02.000Z')
      }
    ];
    const { sink, frames, closed } = collect();
    const service = new KnowledgeJobSseService(fakeDataSource(events), new KnowledgeJobEventBus());

    await service.streamEvents(JOB_ID, 0, sink);

    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatch(/^event: queued\nid: 1\ndata: /);
    expect(frames[1]).toMatch(/^event: progress\nid: 2\ndata: /);

    const queued = JSON.parse(frames[0]!.split('\ndata: ')[1]!);
    expect(queued).toMatchObject({ seq: 1, type: 'queued', job_id: JOB_ID, payload: { kind: 'kb.type_detect' } });

    const progress = JSON.parse(frames[1]!.split('\ndata: ')[1]!);
    expect(progress).toMatchObject({
      seq: 2,
      type: 'progress',
      job_id: JOB_ID,
      progress: { stage: 'kb.type_detect', processed: 1, total: 2, percent: 50 }
    });
    expect(progress.at).toBe('2026-12-20T00:00:02.000Z');
    expect(closed()).toBe(true);
  });

  it('after_seq 重放只输出后续事件，id 与 seq 对齐', async () => {
    const events = [
      { event_seq: 1, type: 'queued', payload: {}, created_at: new Date('2026-12-20T00:00:01.000Z') },
      { event_seq: 2, type: 'running', payload: {}, created_at: new Date('2026-12-20T00:00:02.000Z') },
      { event_seq: 3, type: 'succeeded', payload: { result: {} }, created_at: new Date('2026-12-20T00:00:03.000Z') }
    ];
    const { sink, frames } = collect();
    const service = new KnowledgeJobSseService(fakeDataSource(events), new KnowledgeJobEventBus());

    await service.streamEvents(JOB_ID, 1, sink);

    expect(frames.map((frame) => frame.split('\n')[1])).toEqual(['id: 2', 'id: 3']);
    expect(frames[1]).toContain('event: succeeded\nid: 3\n');
  });
});
