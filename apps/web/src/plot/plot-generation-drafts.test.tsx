import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotGenerationDraft, PlotGenerationDraftSummary } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotGenerationDrafts } from './plot-generation-drafts';

// D-4=A（T3.2）：草稿抽屉——倒序与分页、只读重开不写、空态、失败重试、丢弃

const workId = '11111111-1111-4111-8111-111111111111';

function summary(index: number, overrides: Partial<PlotGenerationDraftSummary> = {}): PlotGenerationDraftSummary {
  const createdAt = new Date(Date.UTC(2026, 11, 24, 8, index)).toISOString();
  return {
    id: `draft-${index}`,
    work_id: workId,
    source: index % 2 === 0 ? 'outline' : 'novel_text',
    input_chapter_id: null,
    status: 'succeeded',
    task_id: null,
    node_count: index + 1,
    created_at: createdAt,
    updated_at: createdAt,
    ...overrides
  };
}

/** 倒序夹具：第 1 页 20 条（新 → 旧），第 2 页 5 条 */
const pageOne = Array.from({ length: 20 }, (_, offset) => summary(24 - offset));
const pageTwo = Array.from({ length: 5 }, (_, offset) => summary(4 - offset));

function succeededDraft(): PlotGenerationDraft {
  const createdAt = new Date(Date.UTC(2026, 11, 24, 8, 24)).toISOString();
  return {
    id: 'draft-24',
    work_id: workId,
    source: 'outline',
    input_text: '第一幕：主角回到家乡。第二幕：发现旧案。',
    input_chapter_id: null,
    status: 'succeeded',
    payload: {
      nodes: [
        { title: '返乡', summary: '主角回到家乡', content: '家乡已经物是人非', parent_index: null },
        { title: '旧案', summary: '发现旧案线索', content: '旧案另有隐情', parent_index: 0 }
      ]
    },
    error: null,
    task_id: null,
    created_at: createdAt,
    updated_at: createdAt
  };
}

interface Mocks {
  client: PlotClient;
  listGenerations: ReturnType<typeof vi.fn>;
  getGeneration: ReturnType<typeof vi.fn>;
  updateGeneration: ReturnType<typeof vi.fn>;
  commitGeneration: ReturnType<typeof vi.fn>;
  discardGeneration: ReturnType<typeof vi.fn>;
}

function makeMocks(): Mocks {
  const listGenerations = vi.fn(async (_workId: string, input?: { page?: number }) => ({
    drafts: input?.page === 2 ? pageTwo : pageOne,
    total: 25,
    page: input?.page ?? 1,
    page_size: 20
  }));
  const getGeneration = vi.fn(async () => ({ draft: succeededDraft() }));
  const updateGeneration = vi.fn();
  const commitGeneration = vi.fn();
  const discardGeneration = vi.fn(async () => ({ draft: { ...succeededDraft(), status: 'discarded' } }));
  const base = { listGenerations, getGeneration, updateGeneration, commitGeneration, discardGeneration };
  return {
    client: base as unknown as PlotClient,
    listGenerations,
    getGeneration,
    updateGeneration,
    commitGeneration,
    discardGeneration
  };
}

function renderDrawer(mocks: Mocks): { onClose: ReturnType<typeof vi.fn> } {
  const onClose = vi.fn();
  render(<PlotGenerationDrafts workId={workId} client={mocks.client} onClose={onClose} />);
  return { onClose };
}

function draftRowIds(): Array<string | null> {
  const list = screen.getByRole('list', { name: '草稿列表' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.getAttribute('data-draft-id'));
}

describe('PlotGenerationDrafts', () => {
  it('按契约状态与分页拉取，按服务端倒序渲染并支持加载更多', async () => {
    const mocks = makeMocks();
    renderDrawer(mocks);

    await waitFor(() => expect(draftRowIds()).toHaveLength(20));
    expect(mocks.listGenerations).toHaveBeenNthCalledWith(1, workId, {
      status: ['pending', 'succeeded'],
      page: 1,
      page_size: 20
    });
    // 服务端 created_at 倒序，前端不再二次排序
    expect(draftRowIds()).toEqual(pageOne.map((draft) => draft.id));
    expect(draftRowIds()[0]).toBe('draft-24');
    expect(screen.getByText('共 25 条，已显示 20 条。')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '加载更多（已显示 20 / 25）' }));

    await waitFor(() => expect(draftRowIds()).toHaveLength(25));
    expect(mocks.listGenerations).toHaveBeenNthCalledWith(2, workId, {
      status: ['pending', 'succeeded'],
      page: 2,
      page_size: 20
    });
    expect(draftRowIds().slice(20)).toEqual(pageTwo.map((draft) => draft.id));
    expect(screen.queryByRole('button', { name: /加载更多/ })).toBeNull();
    expect(screen.getByText('共 25 条，已显示 25 条。')).toBeVisible();
  });

  it('只读重开只读取草稿内容，不写草稿也不提交到剧情树', async () => {
    const mocks = makeMocks();
    renderDrawer(mocks);
    await waitFor(() => expect(draftRowIds()).toHaveLength(20));

    await userEvent.click(within(screen.getByRole('list', { name: '草稿列表' })).getAllByRole('button', { name: '只读重开' })[0]!);

    expect(await screen.findByRole('region', { name: '草稿只读预览' })).toBeVisible();
    await waitFor(() => expect(mocks.getGeneration).toHaveBeenCalledWith(workId, 'draft-24'));
    const nodes = within(screen.getByRole('list', { name: '草稿内容' })).getAllByRole('listitem');
    expect(nodes).toHaveLength(2);
    expect(nodes[0]).toHaveTextContent('返乡');
    expect(nodes[1]).toHaveTextContent('旧案');
    expect(nodes[1]).toHaveAttribute('data-depth', '1');
    expect(screen.getByText('只读：可查看草稿内容，不会写入剧情树，也不会修改草稿。')).toBeVisible();

    expect(mocks.updateGeneration).not.toHaveBeenCalled();
    expect(mocks.commitGeneration).not.toHaveBeenCalled();
    expect(mocks.discardGeneration).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '提交到剧情树' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull();
  });

  it('空列表显示空态且不渲染加载更多', async () => {
    const mocks = makeMocks();
    mocks.listGenerations.mockResolvedValueOnce({ drafts: [], total: 0, page: 1, page_size: 20 });
    renderDrawer(mocks);

    expect(await screen.findByText('暂无草稿，发起一次自动建树后可在草稿抽屉里重开。')).toBeVisible();
    expect(screen.queryByRole('list', { name: '草稿列表' })).toBeNull();
    expect(screen.queryByRole('button', { name: /加载更多/ })).toBeNull();
  });

  it('加载失败显示错误并可重试', async () => {
    const mocks = makeMocks();
    mocks.listGenerations.mockRejectedValueOnce(new Error('网络错误'));
    renderDrawer(mocks);

    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');

    await userEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(draftRowIds()).toHaveLength(20));
    expect(mocks.listGenerations).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('丢弃调用既有 discard 端点并从列表移除，不提交剧情树', async () => {
    const mocks = makeMocks();
    renderDrawer(mocks);
    await waitFor(() => expect(draftRowIds()).toHaveLength(20));

    await userEvent.click(within(screen.getByRole('list', { name: '草稿列表' })).getAllByRole('button', { name: '丢弃' })[0]!);

    await waitFor(() => expect(mocks.discardGeneration).toHaveBeenCalledWith(workId, 'draft-24'));
    await waitFor(() => expect(draftRowIds()).toHaveLength(19));
    expect(draftRowIds()).not.toContain('draft-24');
    expect(screen.getByText('草稿已丢弃，剧情树未改动')).toBeVisible();
    expect(screen.getByText('共 24 条，已显示 19 条。')).toBeVisible();
    expect(mocks.commitGeneration).not.toHaveBeenCalled();
  });
});
