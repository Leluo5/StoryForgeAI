// M3c-7 · 子图预览客户端单测（URL / 方法 / 载荷契约 / 空值不变 / 契约上限）
import { describe, expect, it, vi } from 'vitest';

// 与 recommendation-client.test.ts 同构：替换 apiRequest，避免 mock fetch 的 Response 类型漂移
const { apiRequestMock } = vi.hoisted(() => ({ apiRequestMock: vi.fn() }));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, apiRequest: apiRequestMock };
});

import type { SubgraphPreviewResponse } from '@storyforge/contracts';
import { previewSubgraph } from './character-subgraph-client';

const workId = '11111111-1111-4111-8111-111111111111';

function makeResult(overrides: Partial<SubgraphPreviewResponse['meta']> = {}): SubgraphPreviewResponse {
  return {
    nodes: [],
    edges: [],
    rendered: '',
    meta: {
      task_type: 'scene_write',
      strategy: 'E',
      seed_ids: [],
      node_count: 0,
      edge_count: 0,
      budget: 600,
      used: 0,
      truncated: false,
      degraded: false,
      reasons: [],
      tag_hits: [],
      extra_focus_ids: [],
      extra_entry_ids: [],
      merged_edges: [],
      missing_relations: [],
      unresolved_targets: [],
      ...overrides
    }
  };
}

describe('previewSubgraph', () => {
  it('POST /works/:workId/subgraph/preview，阵营名去空白并去重', async () => {
    apiRequestMock.mockResolvedValue(makeResult({ strategy: 'D' }));
    await previewSubgraph(workId, {
      task_type: 'scene_write',
      faction_names: [' 青云宗 ', '青云宗', '天机阁']
    });
    const call = apiRequestMock.mock.calls[0]!;
    expect(call[0]).toBe(`/api/v1/works/${workId}/subgraph/preview`);
    expect(call[2].method).toBe('POST');
    expect(JSON.parse(call[2].body)).toMatchObject({
      task_type: 'scene_write',
      faction_names: ['青云宗', '天机阁']
    });
  });

  it('faction_names 为空时载荷与契约缺省一致（不触发 D）', async () => {
    apiRequestMock.mockResolvedValue(makeResult());
    await previewSubgraph(workId, { task_type: 'scene_write', faction_names: [] });
    const body = JSON.parse(apiRequestMock.mock.calls[0]![2].body) as Record<string, unknown>;
    expect(body).toEqual({
      task_type: 'scene_write',
      focus_character_ids: [],
      scene_node_ids: [],
      two_hop: false,
      faction_names: [],
      extra_focus_ids: [],
      extra_entry_ids: []
    });
  });

  it('结果按 subgraphPreviewResponseSchema 解析并原样返回', async () => {
    const result = makeResult({ strategy: 'D', seed_ids: [], reasons: ['no_seed'] });
    apiRequestMock.mockResolvedValue(result);
    const parsed = await previewSubgraph(workId, { task_type: 'scene_write' });
    expect(parsed.meta.strategy).toBe('D');
    expect(parsed.meta.reasons).toEqual(['no_seed']);
  });

  it('超过 3 个阵营名由契约拦截，不向下发请求', () => {
    expect(() => previewSubgraph(workId, {
      task_type: 'scene_write',
      faction_names: ['甲', '乙', '丙', '丁']
    })).toThrow();
    expect(apiRequestMock).not.toHaveBeenCalled();
  });
});
