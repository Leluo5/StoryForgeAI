import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotTextAnchor, ProseMirrorNode } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider } from './plot-workspace';
import { PlotAnchorList, type PlotAnchorClient } from './plot-anchor-list';
import type { PlotAnchorLifecycleClient } from './plot-anchor-lifecycle-client';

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

function renderList(client: PlotAnchorClient, lifecycle: PlotAnchorLifecycleClient) {
  return render(
    <PlotStoreProvider workId={workId} client={storeClient()}>
      <PlotAnchorList
        nodeId={nodeId}
        client={client}
        lifecycleClient={lifecycle}
        chapters={[{ id: chapterId, title: '第一章' }]}
        chapterDocumentSource={async () => document}
      />
    </PlotStoreProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe('PlotAnchorList · W25b 生命周期', () => {
  it('开关打开：失效项重挂走 rebind，不建新删旧', async () => {
    localStorage.setItem('plot.anchorLifecycle', '1');
    const invalid = anchor({ id: crypto.randomUUID(), paragraph_pid: pidA, status: 'invalid', invalid_reason: 'paragraph_missing' });
    const client = {
      listAnchors: vi.fn(async () => ({ anchors: [invalid] })),
      createAnchor: vi.fn(),
      validateAnchors: vi.fn(async () => ({ anchors: [invalid] })),
      deleteAnchor: vi.fn()
    } as unknown as PlotAnchorClient;
    const lifecycle = {
      list: vi.fn(),
      rebind: vi.fn(async () => ({ anchor: { ...invalid, status: 'active' }, event: {} })),
      detach: vi.fn(),
      batch: vi.fn()
    } as unknown as PlotAnchorLifecycleClient;

    renderList(client, lifecycle);
    fireEvent.click(await screen.findByRole('button', { name: '重新关联' }));
    const select = await screen.findByLabelText('段落');
    await waitFor(() => expect(screen.getByRole('option', { name: /第二段正文/ })).toBeTruthy());
    fireEvent.change(select, { target: { value: pidB } });
    fireEvent.click(screen.getByRole('button', { name: '确认重新关联' }));

    await waitFor(() =>
      expect(lifecycle.rebind).toHaveBeenCalledWith(workId, invalid.id, {
        chapter_id: chapterId,
        paragraph_pid: pidB,
        excerpt: '第二段正文'
      })
    );
    expect(client.createAnchor).not.toHaveBeenCalled();
    expect(client.deleteAnchor).not.toHaveBeenCalled();
  });

  it('开关打开：移除走 detach 保留记录', async () => {
    localStorage.setItem('plot.anchorLifecycle', '1');
    const active = anchor({ id: crypto.randomUUID(), paragraph_pid: pidA });
    const client = {
      listAnchors: vi.fn(async () => ({ anchors: [active] })),
      createAnchor: vi.fn(),
      validateAnchors: vi.fn(async () => ({ anchors: [active] })),
      deleteAnchor: vi.fn()
    } as unknown as PlotAnchorClient;
    const lifecycle = {
      list: vi.fn(),
      rebind: vi.fn(),
      detach: vi.fn(async () => ({ anchor: { ...active, status: 'invalid' }, event: {} })),
      batch: vi.fn()
    } as unknown as PlotAnchorLifecycleClient;

    renderList(client, lifecycle);
    fireEvent.click(await screen.findByRole('button', { name: /移除关联段落/ }));
    await waitFor(() => expect(lifecycle.detach).toHaveBeenCalledWith(workId, active.id));
    expect(client.deleteAnchor).not.toHaveBeenCalled();
  });

  it('开关关闭：保持旧「先建新再删旧」路径', async () => {
    const invalid = anchor({ id: crypto.randomUUID(), paragraph_pid: pidA, status: 'invalid', invalid_reason: 'paragraph_missing' });
    const client = {
      listAnchors: vi.fn(async () => ({ anchors: [invalid] })),
      createAnchor: vi.fn(async () => ({ anchor: { ...invalid, paragraph_pid: pidB }, created: true })),
      validateAnchors: vi.fn(async () => ({ anchors: [invalid] })),
      deleteAnchor: vi.fn(async () => ({ deleted: true }))
    } as unknown as PlotAnchorClient;
    const lifecycle = { list: vi.fn(), rebind: vi.fn(), detach: vi.fn(), batch: vi.fn() } as unknown as PlotAnchorLifecycleClient;

    renderList(client, lifecycle);
    fireEvent.click(await screen.findByRole('button', { name: '重新关联' }));
    const select = await screen.findByLabelText('段落');
    await waitFor(() => expect(screen.getByRole('option', { name: /第二段正文/ })).toBeTruthy());
    fireEvent.change(select, { target: { value: pidB } });
    fireEvent.click(screen.getByRole('button', { name: '确认重新关联' }));

    await waitFor(() => expect(client.createAnchor).toHaveBeenCalled());
    expect(client.deleteAnchor).toHaveBeenCalledWith(workId, nodeId, invalid.id);
    expect(lifecycle.rebind).not.toHaveBeenCalled();
  });
});
