import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlotTextAnchor, ProseMirrorNode } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider } from './plot-workspace';
import { PlotAnchorList, type PlotAnchorClient } from './plot-anchor-list';

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';
const chapterId = '33333333-3333-4333-8333-333333333333';
const pidA = '44444444-4444-4444-8444-444444444444';
const pidB = '55555555-5555-4555-8555-555555555555';
const now = new Date().toISOString();

const document: ProseMirrorNode = {
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: { pid: pidA }, content: [{ type: 'text', text: '第一段正文' }] },
    { type: 'paragraph', attrs: { pid: pidB }, content: [{ type: 'text', text: '第二段正文' }] }
  ]
};

function anchor(overrides: Partial<PlotTextAnchor> & Pick<PlotTextAnchor, 'id' | 'paragraph_pid'>): PlotTextAnchor {
  return {
    node_id: nodeId,
    chapter_id: chapterId,
    excerpt: '摘要',
    status: 'active',
    invalid_reason: null,
    source: 'manual',
    created_at: now,
    ...overrides
  };
}

function storeClient(): PlotClient {
  return {
    fetchTree: vi.fn(async () => ({
      tree: {
        id: '66666666-6666-4666-8666-666666666666', work_id: workId, title: '主线', source: 'manual',
        schema_version: 2, version: 1, created_at: now, updated_at: now
      },
      nodes: [],
      links: [],
      groups: []
    }))
  } as unknown as PlotClient;
}

function makeAnchorClient(overrides: Partial<PlotAnchorClient> = {}): PlotAnchorClient {
  return {
    listAnchors: vi.fn(async () => ({ anchors: [] })),
    createAnchor: vi.fn(async () => ({ anchor: anchor({ id: 'new', paragraph_pid: pidB }), created: true })),
    validateAnchors: vi.fn(async () => ({ anchors: [] })),
    deleteAnchor: vi.fn(async () => ({ deleted: true })),
    ...overrides
  } as PlotAnchorClient;
}

function renderList(client: PlotAnchorClient, onOpenChapter?: (chapterId: string, pid: string) => void) {
  return render(
    <PlotStoreProvider workId={workId} client={storeClient()}>
      <PlotAnchorList
        nodeId={nodeId}
        client={client}
        chapters={[{ id: chapterId, title: '第一章' }]}
        chapterDocumentSource={async () => document}
        onOpenChapter={onOpenChapter}
      />
    </PlotStoreProvider>
  );
}

describe('PlotAnchorList', () => {
  it('按章分组展示关联段落，失效项灰显并保留摘要', async () => {
    const client = makeAnchorClient({
      listAnchors: vi.fn(async () => ({
        anchors: [
          anchor({ id: 'a1', paragraph_pid: pidA, excerpt: '第一段摘要' }),
          anchor({
            id: 'a2', paragraph_pid: pidB, excerpt: '已被删除的段落', status: 'invalid',
            invalid_reason: 'paragraph_missing'
          })
        ]
      }))
    });
    renderList(client);

    expect(await screen.findByText('第一章')).toBeVisible();
    expect(screen.getByText('第一段摘要')).toBeVisible();
    expect(screen.getByText('已被删除的段落')).toBeVisible();
    expect(screen.getByText('段落已删除')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    // 失效项可读且提供重新关联入口（D19/D22）
    expect(screen.getByRole('button', { name: '重新关联' })).toBeVisible();
    expect(screen.getByRole('button', { name: '移除关联段落 已被删除的段落' })).toBeVisible();
  });

  it('点击关联段落触发正文跳转并回传 pid 与章节', async () => {
    const onOpenChapter = vi.fn();
    const client = makeAnchorClient({
      listAnchors: vi.fn(async () => ({ anchors: [anchor({ id: 'a1', paragraph_pid: pidA, excerpt: '第一段摘要' })] }))
    });
    renderList(client, onOpenChapter);

    fireEvent.click(await screen.findByRole('button', { name: '第一段摘要' }));
    expect(onOpenChapter).toHaveBeenCalledWith(chapterId, pidA);
  });

  it('添加关联段落：选章选段后建立关联并刷新列表', async () => {
    const created = anchor({ id: 'new', paragraph_pid: pidB, excerpt: '第二段正文' });
    const listAnchors = vi.fn(async () => ({ anchors: [created] }));
    listAnchors.mockResolvedValueOnce({ anchors: [] });
    const createAnchor = vi.fn(async () => ({ anchor: created, created: true }));
    renderList(makeAnchorClient({ listAnchors, createAnchor }));

    fireEvent.click(await screen.findByRole('button', { name: '添加关联段落' }));
    const paragraphSelect = await screen.findByLabelText('段落');
    await screen.findByRole('option', { name: /第 2 段：第二段正文/ });
    fireEvent.change(paragraphSelect, { target: { value: pidB } });
    fireEvent.click(screen.getByRole('button', { name: '建立关联' }));

    await waitFor(() => {
      expect(createAnchor).toHaveBeenCalledWith(workId, nodeId, {
        chapter_id: chapterId,
        paragraph_pid: pidB,
        excerpt: '第二段正文'
      });
    });
    expect(await screen.findByText('第二段正文')).toBeVisible();
  });

  it('重新关联失效项：先建新关联再删旧关联，失败不丢原关联', async () => {
    const invalid = anchor({
      id: 'old', paragraph_pid: pidA, excerpt: '旧摘要', status: 'invalid', invalid_reason: 'paragraph_missing'
    });
    const listAnchors = vi.fn(async () => ({ anchors: [anchor({ id: 'new', paragraph_pid: pidB })] }));
    listAnchors.mockResolvedValueOnce({ anchors: [invalid] });
    const createAnchor = vi.fn(async () => ({ anchor: anchor({ id: 'new', paragraph_pid: pidB }), created: true }));
    const deleteAnchor = vi.fn(async () => ({ deleted: true }));
    renderList(makeAnchorClient({ listAnchors, createAnchor, deleteAnchor }));

    fireEvent.click(await screen.findByRole('button', { name: '重新关联' }));
    const paragraphSelect = await screen.findByLabelText('段落');
    await screen.findByRole('option', { name: /第 2 段/ });
    fireEvent.change(paragraphSelect, { target: { value: pidB } });
    fireEvent.click(screen.getByRole('button', { name: '确认重新关联' }));

    await waitFor(() => expect(deleteAnchor).toHaveBeenCalledWith(workId, nodeId, 'old'));
    expect(createAnchor.mock.invocationCallOrder[0]!)
      .toBeLessThan(deleteAnchor.mock.invocationCallOrder[0]!);
  });

  it('移除关联段落：调用解除接口并从列表删除', async () => {
    const target = anchor({ id: 'a1', paragraph_pid: pidA, excerpt: '第一段摘要' });
    const deleteAnchor = vi.fn(async () => ({ deleted: true }));
    // 解除成功后组件会 notifyAnchorsChanged 并重新 listAnchors；第二次必须返回已删除后的列表，
    // 否则刷新会把被删锚点重新灌回列表（表现为“移除后仍在”的时序抖动）。
    const listAnchors = vi.fn(async () => ({ anchors: [] as PlotTextAnchor[] }));
    listAnchors.mockResolvedValueOnce({ anchors: [target] });
    renderList(makeAnchorClient({ listAnchors, deleteAnchor }));

    const excerpt = await screen.findByText('第一段摘要');
    fireEvent.click(await screen.findByRole('button', { name: '移除关联段落 第一段摘要' }));
    // 解除接口 resolve 后组件才过滤列表：先等请求完成，再等这个列表项真正离开 DOM。
    // 不要在点击后同步断言移除结果（CI 慢机下请求/状态更新尚未完成会抖动）。
    await waitFor(() => expect(deleteAnchor).toHaveBeenCalledWith(workId, nodeId, 'a1'));
    await waitFor(() => {
      expect(excerpt).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '移除关联段落 第一段摘要' })).toBeNull();
    });
  });
});
