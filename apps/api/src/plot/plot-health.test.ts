import { describe, expect, it } from 'vitest';
import { buildWorkHealthSummary, runWorkHealthCheckup, type WorkHealthInput } from './plot-health';

// W17 T06 四条体检规则（剧情强化设计 §4.1）：纯函数口径，只读计算

function node(id: string, overrides: Partial<WorkHealthInput['nodes'][number]> = {}) {
  return { id, title: id, parent_id: null, branch_id: null, ...overrides };
}

function input(overrides: Partial<WorkHealthInput> = {}): WorkHealthInput {
  return {
    nodes: [],
    links: [],
    branches: [],
    anchors: [],
    chapterOrder: new Map(),
    ...overrides
  };
}

describe('plot work health checkup', () => {
  it('孤立节点：多节点树中既无父子也无连线的节点', () => {
    const issues = runWorkHealthCheckup(
      input({
        nodes: [node('a'), node('b', { parent_id: 'a' }), node('lonely')]
      })
    );
    expect(issues).toEqual([
      {
        id: 'isolated_node:lonely',
        type: 'isolated_node',
        severity: 'warning',
        node_id: 'lonely',
        branch_id: null,
        hint: expect.stringContaining('孤立节点')
      }
    ]);
  });

  it('孤立节点：单节点树或父子/连线已连通的节点不报', () => {
    expect(runWorkHealthCheckup(input({ nodes: [node('only')] }))).toHaveLength(0);
    expect(
      runWorkHealthCheckup(
        input({
          nodes: [node('a'), node('b')],
          links: [{ id: 'l1', source_id: 'a', target_id: 'b', type: 'non_linear' }]
        })
      )
    ).toHaveLength(0);
  });

  it('线性断链：主线单子链父子间缺少线性连线；分叉点或无线树不报', () => {
    const nodes = [node('a'), node('b', { parent_id: 'a' }), node('c', { parent_id: 'b' })];
    const issues = runWorkHealthCheckup(
      input({
        nodes,
        // 树内已有线性连线（a→b 有，b→c 缺）
        links: [{ id: 'l1', source_id: 'a', target_id: 'b', type: 'linear' }]
      })
    );
    expect(issues.map((issue) => issue.id)).toEqual(['linear_broken:c']);

    // 树内没有任何线性连线：不判定，避免新树全量噪音
    expect(runWorkHealthCheckup(input({ nodes }))).toHaveLength(0);

    // 父节点有两个孩子（分叉点）：缺线属预期
    expect(
      runWorkHealthCheckup(
        input({
          nodes: [
            node('a'),
            node('b', { parent_id: 'a' }),
            node('c', { parent_id: 'a' }),
            node('d', { parent_id: 'b' })
          ],
          links: [
            { id: 'l1', source_id: 'a', target_id: 'b', type: 'linear' },
            { id: 'l2', source_id: 'a', target_id: 'c', type: 'linear' },
            { id: 'l3', source_id: 'b', target_id: 'd', type: 'linear' }
          ]
        })
      ).filter((issue) => issue.type === 'linear_broken')
    ).toHaveLength(0);
  });

  it('时间倒挂：线性前置节点最早落笔章节晚于后续节点', () => {
    const order = new Map([
      ['ch1', 0],
      ['ch2', 1]
    ]);
    const issues = runWorkHealthCheckup(
      input({
        nodes: [node('a', { title: '先是' }), node('b', { title: '后是' })],
        links: [{ id: 'l1', source_id: 'a', target_id: 'b', type: 'linear' }],
        anchors: [
          { node_id: 'a', chapter_id: 'ch2', status: 'active' },
          { node_id: 'b', chapter_id: 'ch1', status: 'active' }
        ],
        chapterOrder: order
      })
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      id: 'time_inversion:a',
      type: 'time_inversion',
      severity: 'error',
      node_id: 'a'
    });
    expect(issues[0]!.hint).toContain('第 2 章');

    // 章序未知（章缺卷序）或锚点失效时不判定
    expect(
      runWorkHealthCheckup(
        input({
          nodes: [node('a'), node('b')],
          links: [{ id: 'l1', source_id: 'a', target_id: 'b', type: 'linear' }],
          anchors: [
            { node_id: 'a', chapter_id: 'unknown', status: 'active' },
            { node_id: 'b', chapter_id: 'ch1', status: 'active' }
          ],
          chapterOrder: order
        })
      )
    ).toHaveLength(0);
  });

  it('分支未闭合：分支末端没有汇合回主线/其他分支的出边', () => {
    const nodes = [
      node('root'),
      node('branch-a', { parent_id: 'root', branch_id: 'b1' }),
      node('branch-b', { parent_id: 'branch-a', branch_id: 'b1' })
    ];
    const branches = [{ id: 'b1', name: '支线一', parent_node_id: 'root' }];
    const issues = runWorkHealthCheckup(input({ nodes, branches }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      id: 'branch_unclosed:b1:branch-b',
      type: 'branch_unclosed',
      severity: 'info',
      node_id: 'branch-b',
      branch_id: 'b1'
    });

    // 末端连回主线即视为闭合
    expect(
      runWorkHealthCheckup(
        input({
          nodes,
          branches,
          links: [{ id: 'l1', source_id: 'branch-b', target_id: 'root', type: 'non_linear' }]
        })
      )
    ).toHaveLength(0);
  });

  it('汇总按严重级别计数，问题按错误→警告→提示排序', () => {
    const issues = runWorkHealthCheckup(
      input({
        nodes: [node('a'), node('b', { parent_id: 'a' }), node('lonely')],
        links: [{ id: 'l1', source_id: 'a', target_id: 'b', type: 'linear' }],
        anchors: [
          { node_id: 'a', chapter_id: 'ch2', status: 'active' },
          { node_id: 'b', chapter_id: 'ch1', status: 'active' }
        ],
        chapterOrder: new Map([
          ['ch1', 0],
          ['ch2', 1]
        ])
      })
    );
    expect(issues.map((issue) => issue.severity)).toEqual(['error', 'warning']);
    expect(buildWorkHealthSummary(issues)).toEqual({ total: 2, errors: 1, warnings: 1, infos: 0 });
  });

  // W17 T09 性能基线（移植自 trae/agent-ba2013085ce7dc49）：500 节点线性树全量体检 P95 < 500ms
  it('500 节点线性树体检 P95 < 500ms', () => {
    const nodes = Array.from({ length: 500 }, (_, index) =>
      node(`n${index}`, { parent_id: index === 0 ? null : `n${index - 1}` })
    );
    const links = Array.from({ length: 499 }, (_, index) => ({
      id: `l${index}`,
      source_id: `n${index}`,
      target_id: `n${index + 1}`,
      type: 'linear' as const
    }));
    const chapterOrder = new Map(Array.from({ length: 500 }, (_, index) => [`ch${index}`, index]));
    const anchors = Array.from({ length: 500 }, (_, index) => ({
      node_id: `n${index}`,
      chapter_id: `ch${index}`,
      status: 'active' as const
    }));
    const payload = input({ nodes, links, anchors, chapterOrder });

    const durations: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      const started = performance.now();
      runWorkHealthCheckup(payload);
      durations.push(performance.now() - started);
    }
    durations.sort((left, right) => left - right);
    expect(durations[Math.ceil(durations.length * 0.95) - 1]).toBeLessThan(500);
  });
});
