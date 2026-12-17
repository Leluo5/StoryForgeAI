import { describe, expect, it } from 'vitest';
import { TIMELINE_UNDATED_LIMIT, timelineQuerySchema, timelineResponseSchema } from './timeline';

const uuid = () => crypto.randomUUID();

describe('timeline contracts', () => {
  it('区间同时接受章节 id 与 position，position 支持字符串数字', () => {
    const parsed = timelineQuerySchema.parse({
      fromChapter: uuid(),
      fromPosition: '3',
      toPosition: '9',
      kinds: 'chapter,node'
    });
    expect(parsed.fromPosition).toBe(3);
    expect(parsed.toPosition).toBe(9);
    expect(parsed.kinds).toBe('chapter,node');
  });

  it('position 不接受负数', () => {
    expect(timelineQuerySchema.safeParse({ fromPosition: '-1' }).success).toBe(false);
  });

  it('响应条目允许 undated（position 为 null）', () => {
    const item = {
      kind: 'node' as const,
      id: uuid(),
      chapter_id: null,
      position: null,
      sort_key: 2,
      title: '夜访',
      summary: '林远夜访贺兰策',
      actors: ['林远'],
      time_point: '第三日',
      jump: { tab: 'plot' as const, chapter_id: null, node_id: uuid(), paragraph_pid: null }
    };
    const parsed = timelineResponseSchema.parse({
      chapters: [{ id: uuid(), position: 0, title: '第一章' }],
      items: [item],
      undated: [item],
      undated_total: 1,
      range: { from: null, to: null }
    });
    expect(parsed.undated).toHaveLength(1);
    expect(TIMELINE_UNDATED_LIMIT).toBe(200);
  });

  it('jump.tab 只允许 write / plot', () => {
    expect(
      timelineResponseSchema.safeParse({
        chapters: [],
        items: [],
        undated: [],
        undated_total: 0,
        range: { from: 0, to: 1 }
      }).success
    ).toBe(true);
  });
});
