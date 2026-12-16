import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { nodeDraftClient } from './plot-draft-client';

// W17 T08 节点起草 client：路径、方法、{ taskId } 解析与 404 降级。
// 后端切片由后端工程师承接；本测试锁定设计 §5.2 约定的端点与响应形状。

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';
const taskId = '33333333-3333-4333-8333-333333333333';

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify({ data, request_id: 'req-draft' }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  }));
}

describe('nodeDraftClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('调用节点起草端点并返回 taskId', async () => {
    const fetchMock = vi.fn(async () => respond({ task_id: taskId }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(nodeDraftClient.createNodeDraft(workId, nodeId)).resolves.toEqual({ taskId });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`);
    expect(init.method).toBe('POST');
  });

  it('兼容设计稿 camelCase 的 taskId 响应', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond({ taskId })));

    await expect(nodeDraftClient.createNodeDraft(workId, nodeId)).resolves.toEqual({ taskId });
  });

  it('开关关闭（404 PLOT_NODE_DRAFT_DISABLED）时抛出可识别的 ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.resolve(new Response(JSON.stringify({
      error: { code: 'PLOT_NODE_DRAFT_DISABLED', message: '节点起草未开启' },
      request_id: 'req-draft'
    }), { status: 404, headers: { 'Content-Type': 'application/json' } }))));

    await expect(nodeDraftClient.createNodeDraft(workId, nodeId)).rejects.toMatchObject({
      status: 404,
      code: 'PLOT_NODE_DRAFT_DISABLED'
    });
    await expect(nodeDraftClient.createNodeDraft(workId, nodeId)).rejects.toBeInstanceOf(ApiError);
  });
});
