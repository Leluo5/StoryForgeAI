import { describe, expect, it } from 'vitest';
import {
  buildCausalCheckupResponse,
  runCausalCheckup,
  type CausalLinkInput,
  type CausalNodeInput
} from './plot-causal-checkup';

// M3c-6 T11 因果体检纯函数单测（因果链体检设计 §6.1/§6.2，验收 G-01–G-14 结构部分）。

let seq = 0;
function node(id: string, overrides: Partial<CausalNodeInput> = {}): CausalNodeInput {
  return {
    id,
    branch_id: null,
    content: '已落笔正文',
    causal_role: 'none',
    has_active_anchor: false,
    ...overrides
  };
}

function link(
  source: string,
  target: string,
  causal: CausalLinkInput['causal_type'],
  overrides: Partial<CausalLinkInput> = {}
): CausalLinkInput {
  seq += 1;
  return {
    id: `link-${seq}`,
    source_id: source,
    target_id: target,
    type: 'linear',
    causal_type: causal,
    ...overrides
  };
}

function codes(groups: ReturnType<typeof runCausalCheckup>): string[] {
  return groups.flatMap((group) => group.issues.map((issue) => issue.code));
}

describe('runCausalCheckup', () => {
  it('G-01：A cause B 且 B cause A 报 C-01', () => {
    const groups = runCausalCheckup({
      nodes: [node('A'), node('B')],
      links: [link('A', 'B', 'cause'), link('B', 'A', 'cause')]
    });
    expect(codes(groups)).toContain('C-01');
    expect(groups[0]?.branch_id).toBeNull();
    expect(groups[0]?.issues.filter((issue) => issue.code === 'C-01')).toHaveLength(2);
  });

  it('G-02：因果方向与线性顺序相反时报 C-02，且不误报非线性路径', () => {
    const inverted = runCausalCheckup({
      nodes: [node('A'), node('B')],
      // A cause B，但线性边是 B → A
      links: [link('A', 'B', 'cause'), link('B', 'A', null)]
    });
    expect(codes(inverted)).toContain('C-02');

    const nonLinear = runCausalCheckup({
      nodes: [node('A'), node('B')],
      links: [link('A', 'B', 'cause'), link('B', 'A', null, { type: 'non_linear' })]
    });
    expect(codes(nonLinear)).not.toContain('C-02');
  });

  it('G-03：effect 无 cause/precondition 入边报 C-03，block 入边不算前因', () => {
    const effect = node('A', { causal_role: 'effect' });
    const noCause = runCausalCheckup({ nodes: [effect, node('B')], links: [] });
    expect(codes(noCause)).toContain('C-03');

    const blockOnly = runCausalCheckup({
      nodes: [effect, node('B')],
      links: [link('B', 'A', 'block')]
    });
    expect(codes(blockOnly)).toContain('C-03');

    const withCause = runCausalCheckup({
      nodes: [effect, node('B')],
      links: [link('B', 'A', 'precondition')]
    });
    expect(codes(withCause)).not.toContain('C-03');
  });

  it('G-04：源未落笔、目标已落笔报 C-04，并按正文推断标记 inferred', () => {
    const groups = runCausalCheckup({
      nodes: [node('A', { content: '' }), node('B', { content: '结果正文' })],
      links: [link('A', 'B', 'cause')]
    });
    const issue = groups[0]?.issues.find((item) => item.code === 'C-04');
    expect(issue).toBeDefined();
    expect(issue?.inferred).toBe(true);
    expect(issue?.node_id).toBe('A');
  });

  it('G-05：block 两端都已落笔报 C-05', () => {
    const groups = runCausalCheckup({
      nodes: [node('A'), node('B')],
      links: [link('A', 'B', 'block')]
    });
    const issue = groups[0]?.issues.find((item) => item.code === 'C-05');
    expect(issue).toBeDefined();
    // 两端都有正文、无锚点 → 落笔按正文推断
    expect(issue?.inferred).toBe(true);
  });

  it('G-07：未标注因果的连线不参与任何检查', () => {
    const groups = runCausalCheckup({
      nodes: [node('A', { content: '' }), node('B'), node('C')],
      links: [link('A', 'B', null), link('B', 'C', null)]
    });
    expect(groups).toEqual([]);
  });

  it('G-10：主线与分支同名节点按分支隔离，不误报环', () => {
    const groups = runCausalCheckup({
      nodes: [node('A', { branch_id: null }), node('B', { branch_id: null }), node('A2', { branch_id: 'branch-1' }), node('B2', { branch_id: 'branch-1' })],
      links: [
        link('A', 'B', 'cause'),
        // 分支内只有反向因果，主线不受影响
        link('B2', 'A2', 'cause')
      ]
    });
    // 两个分支各自独立，均无环
    expect(groups).toEqual([]);
  });

  it('G-11：未传 branch_id 时默认覆盖全部分支', () => {
    const nodes = [node('A', { branch_id: 'branch-1' }), node('B', { branch_id: 'branch-1' })];
    const links = [link('A', 'B', 'cause'), link('B', 'A', 'cause')];
    const all = runCausalCheckup({ nodes, links });
    expect(all).toHaveLength(1);
    expect(all[0]?.branch_id).toBe('branch-1');
    expect(all[0]?.issues.some((issue) => issue.code === 'C-01')).toBe(true);

    // 指定主线时不含该分支问题
    expect(runCausalCheckup({ nodes, links, branch_id: null })).toEqual([]);
    expect(runCausalCheckup({ nodes, links, branch_id: 'branch-1' })[0]?.branch_id).toBe('branch-1');
  });

  it('G-12：节点有 active 锚点且 content 为空时按锚点判为已落笔，不报 C-04', () => {
    const groups = runCausalCheckup({
      nodes: [node('A', { content: '', has_active_anchor: true }), node('B')],
      links: [link('A', 'B', 'cause')]
    });
    expect(codes(groups)).not.toContain('C-04');
  });

  it('跨分支因果连线不参与检查（创建时已拒绝，体检防御性跳过）', () => {
    const groups = runCausalCheckup({
      nodes: [node('A'), node('B', { branch_id: 'branch-1' })],
      links: [link('A', 'B', 'cause'), link('B', 'A', 'cause')]
    });
    expect(groups).toEqual([]);
  });

  it('汇总按严重度计数，并将问题按分支分组', () => {
    const groups = runCausalCheckup({
      nodes: [node('A', { content: '' }), node('B'), node('C', { causal_role: 'effect', branch_id: 'branch-1' })],
      links: [link('A', 'B', 'cause')]
    });
    const response = buildCausalCheckupResponse(groups);
    expect(response.summary.total).toBe(2);
    expect(response.summary.warnings).toBe(1);
    expect(response.summary.errors).toBe(1);
    expect(response.groups.map((group) => group.branch_id)).toEqual([null, 'branch-1']);
  });
});
