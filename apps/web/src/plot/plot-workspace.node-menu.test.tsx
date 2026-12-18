import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotGroup, PlotLink, PlotNode, PlotTree } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider, PlotWorkspace } from './plot-workspace';

const workId = '11111111-1111-4111-8111-111111111111';
const treeId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

const tree: PlotTree = {
  id: treeId, work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

function node(id: string, title: string): PlotNode {
  return {
    id, title, tree_id: treeId, parent_id: null, sibling_order: 0, summary: null, content: '',
    attributes: {}, position: { x: 40, y: 40 }, group_id: null, origin: 'manual',
    created_at: now, updated_at: now
  };
}

function makeClient(nodes: PlotNode[]): PlotClient {
  return {
    fetchTree: vi.fn(async () => ({ tree, nodes, links: [] as PlotLink[], groups: [] as PlotGroup[] })),
    listAnchors: vi.fn(async () => ({ anchors: [] })),
    updatePositions: vi.fn(async () => ({ updated: 0 }))
  } as unknown as PlotClient;
}

function renderWorkspace(client: PlotClient, props: { onDraftChapter?: (nodeId: string) => Promise<void> } = {}) {
  return render(
    <PlotStoreProvider workId={workId} client={client}>
      <PlotWorkspace nodeMenuEnabled {...props} />
    </PlotStoreProvider>
  );
}

describe('W22 剧情节点右键菜单', () => {
  it('右键节点显示推衍起点 / 起草本章 / 查看锚点，并标注耗时', async () => {
    const client = makeClient([node('n1', '雨夜相遇')]);
    renderWorkspace(client, { onDraftChapter: vi.fn(async () => undefined) });

    const target = await screen.findByRole('button', { name: /雨夜相遇/ });
    fireEvent.contextMenu(target);
    const menu = await screen.findByRole('menu', { name: '剧情节点操作' });
    expect(menu).toBeVisible();
    expect(screen.getByRole('menuitem', { name: /作为推衍起点/ })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: /起草本章/ })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: /查看锚点/ })).toBeEnabled();
  });

  it('未接线起草本章时该项禁用（不臆造链路）', async () => {
    const client = makeClient([node('n1', '雨夜相遇')]);
    renderWorkspace(client);

    fireEvent.contextMenu(await screen.findByRole('button', { name: /雨夜相遇/ }));
    expect(await screen.findByRole('menuitem', { name: /起草本章/ })).toBeDisabled();
  });

  it('作为推衍起点 / 查看锚点选中节点并给出提示', async () => {
    const client = makeClient([node('n1', '雨夜相遇')]);
    renderWorkspace(client, { onDraftChapter: vi.fn(async () => undefined) });

    const target = await screen.findByRole('button', { name: /雨夜相遇/ });
    fireEvent.contextMenu(target);
    await userEvent.click(await screen.findByRole('menuitem', { name: /作为推衍起点/ }));
    expect(await screen.findByText(/设为推衍起点/)).toBeVisible();

    fireEvent.contextMenu(target);
    await userEvent.click(await screen.findByRole('menuitem', { name: /查看锚点/ }));
    expect(await screen.findByText(/已在检查器展示节点关联段落/)).toBeVisible();
  });

  it('起草本章把节点 id 交给宿主，并提示结果进入修订集', async () => {
    const created: string[] = [];
    const client = makeClient([node('n1', '雨夜相遇')]);
    renderWorkspace(client, {
      onDraftChapter: async (nodeId) => { created.push(nodeId); }
    });

    fireEvent.contextMenu(await screen.findByRole('button', { name: /雨夜相遇/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /起草本章/ }));
    await waitFor(() => expect(created).toEqual(['n1']));
    expect(await screen.findByText(/起草任务已创建，结果将进入修订集/)).toBeVisible();
  });
});
