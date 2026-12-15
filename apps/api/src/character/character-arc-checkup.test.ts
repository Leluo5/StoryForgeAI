import { describe, expect, it } from 'vitest';
import { runArcCheckup, summarizeArcIssues, type ArcCheckupEvent, type ArcCheckupInput } from './character-arc-checkup';

// M3c-6 T15 角色弧光体检纯函数（角色弧光绑定设计 §6.3 A-01–A-05）。

const arcId = 'arc-1';
const characterId = 'char-1';
const stages = [1, 2, 3, 4, 5].map((position) => ({
  id: `stage-${position}`,
  name: `阶段${position}`,
  position
}));

function event(id: string, stagePosition: number, overrides: Partial<ArcCheckupEvent> = {}): ArcCheckupEvent {
  return {
    id,
    title: `事件${id}`,
    arc_stage_id: `stage-${stagePosition}`,
    chapter_id: 'ch-1',
    plot_node_id: 'node-1',
    ...overrides
  };
}

function run(events: ArcCheckupEvent[], chapterOrder: Map<string, number> = new Map([['ch-1', 0]])): ArcCheckupInput {
  return { arc_id: arcId, character_id: characterId, stages, events, chapterOrder };
}

const codes = (input: ArcCheckupInput) => runArcCheckup(input).map((issue) => issue.code);

describe('A-01 阶段断档', () => {
  it('没有事件的阶段报 A-01，最后阶段在已有事件时报 A-04', () => {
    const result = runArcCheckup(run([event('e1', 1)]));
    expect(result.filter((issue) => issue.code === 'A-01')).toHaveLength(3);
    expect(result.filter((issue) => issue.code === 'A-04')).toHaveLength(1);
    expect(result.find((issue) => issue.code === 'A-04')?.stage_id).toBe('stage-5');
  });

  it('一条事件都没有时五个阶段都报 A-01，不报 A-04', () => {
    const result = runArcCheckup(run([]));
    expect(result.filter((issue) => issue.code === 'A-01')).toHaveLength(5);
    expect(result.some((issue) => issue.code === 'A-04')).toBe(false);
  });
});

describe('A-02 阶段倒置', () => {
  it('后章事件绑定更靠前的阶段报 A-02', () => {
    const chapterOrder = new Map([['ch-1', 0], ['ch-2', 1]]);
    const result = runArcCheckup(
      run([event('e1', 4), event('e2', 2, { chapter_id: 'ch-2' })], chapterOrder)
    );
    const issue = result.find((item) => item.code === 'A-02');
    expect(issue?.severity).toBe('error');
    expect(issue?.event_id).toBe('e2');
    expect(issue?.stage_id).toBe('stage-2');
  });

  it('同章事件无序，不报 A-02/A-03', () => {
    const result = runArcCheckup(run([event('e1', 4), event('e2', 1)]));
    expect(result.some((item) => item.code === 'A-02' || item.code === 'A-03')).toBe(false);
  });

  it('缺章序（unknown）的事件不参与顺序判断', () => {
    const result = runArcCheckup(
      run([event('e1', 4), event('e2', 1)], new Map([['ch-1', 0]]))
    );
    expect(result.some((item) => item.code === 'A-02' || item.code === 'A-03')).toBe(false);
  });
});

describe('A-03 阶段跳跃', () => {
  it('相邻事件阶段跨度大于 1 报 A-03', () => {
    const chapterOrder = new Map([['ch-1', 0], ['ch-2', 1]]);
    const result = runArcCheckup(
      run([event('e1', 1), event('e2', 4, { chapter_id: 'ch-2' })], chapterOrder)
    );
    const issue = result.find((item) => item.code === 'A-03');
    expect(issue?.severity).toBe('warning');
    expect(issue?.event_id).toBe('e2');
  });

  it('相邻阶段跨度 1 不报 A-03', () => {
    const chapterOrder = new Map([['ch-1', 0], ['ch-2', 1]]);
    const result = runArcCheckup(
      run([event('e1', 1), event('e2', 2, { chapter_id: 'ch-2' })], chapterOrder)
    );
    expect(result.some((item) => item.code === 'A-03')).toBe(false);
  });
});

describe('A-04 未完成', () => {
  it('最后一个阶段无事件且前面已有事件时返回 A-04', () => {
    const result = runArcCheckup(run([event('e1', 1), event('e2', 2)]));
    const issue = result.find((item) => item.code === 'A-04');
    expect(issue?.severity).toBe('info');
    expect(issue?.stage_id).toBe('stage-5');
  });

  it('最后阶段已有事件时不报 A-04', () => {
    const result = runArcCheckup(run([event('e1', 1), event('e2', 5)]));
    expect(result.some((item) => item.code === 'A-04')).toBe(false);
  });
});

describe('A-05 未落点', () => {
  it('缺章节或缺节点的事件各自报 A-05', () => {
    const result = runArcCheckup(
      run([event('e1', 1, { chapter_id: null }), event('e2', 2, { plot_node_id: null })])
    );
    expect(result.filter((item) => item.code === 'A-05')).toHaveLength(2);
    expect(result.filter((item) => item.code === 'A-05').every((item) => item.severity === 'info')).toBe(true);
  });
});

describe('summarizeArcIssues', () => {
  it('按严重度计数并给出总数', () => {
    const chapterOrder = new Map([['ch-1', 0], ['ch-2', 1]]);
    const result = runArcCheckup(
      run([event('e1', 4), event('e2', 2, { chapter_id: 'ch-2' })], chapterOrder)
    );
    const summary = summarizeArcIssues(result);
    expect(summary.total).toBe(result.length);
    expect(summary.errors + summary.warnings + summary.infos).toBe(result.length);
    expect(summary.errors).toBeGreaterThanOrEqual(1);
  });

  it('空列表返回全 0', () => {
    expect(summarizeArcIssues([])).toEqual({ total: 0, errors: 0, warnings: 0, infos: 0 });
    expect(codes(run([])).length).toBeGreaterThan(0);
  });
});
