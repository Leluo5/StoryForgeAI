import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider } from './plot-workspace';
import { PlotNodeRefs } from './plot-node-refs';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const pid = '33333333-3333-4333-8333-333333333333';
const nodeId = '44444444-4444-4444-8444-444444444444';
const now = new Date().toISOString();

const storeClient = {
  fetchTree: vi.fn(async () => ({
    tree: {
      id: '55555555-5555-4555-8555-555555555555', work_id: workId, title: '主线', source: 'manual',
      schema_version: 2, version: 1, created_at: now, updated_at: now
    },
    nodes: [],
    links: [],
    groups: []
  }))
} as unknown as PlotClient;

function renderRefs(client: Pick<PlotClient, 'listChapterRefs'>, onLocate = vi.fn()) {
  const onClose = vi.fn();
  render(
    <PlotStoreProvider workId={workId} client={storeClient}>
      <PlotNodeRefs
        payload={{ chapterId, paragraphPid: pid }}
        client={client}
        onLocate={onLocate}
        onClose={onClose}
      />
    </PlotStoreProvider>
  );
  return { onLocate, onClose };
}

describe('PlotNodeRefs', () => {
  it('按段落 pid 列出引用节点，点击后定位并关闭', async () => {
    const listChapterRefs = vi.fn(async () => ({
      chapter_id: chapterId,
      refs: [
        { paragraph_pid: pid, excerpt: '选中的段落', status: 'active' as const, nodes: [{ node_id: nodeId, title: '开端' }] },
        { paragraph_pid: 'other', excerpt: '其他段落', status: 'active' as const, nodes: [{ node_id: 'x', title: '无关节点' }] }
      ]
    }));
    const { onLocate, onClose } = renderRefs({ listChapterRefs });

    expect(await screen.findByText(/选中的段落/)).toBeVisible();
    expect(screen.getByRole('button', { name: '开端' })).toBeVisible();
    expect(screen.queryByText('无关节点')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '开端' }));
    await waitFor(() => expect(onLocate).toHaveBeenCalledWith(nodeId));
    expect(onClose).toHaveBeenCalled();
  });

  it('段落未关联时给出空态提示', async () => {
    const listChapterRefs = vi.fn(async () => ({ chapter_id: chapterId, refs: [] }));
    renderRefs({ listChapterRefs });
    expect(await screen.findByText('该段落尚未关联剧情节点。')).toBeVisible();
  });
});
