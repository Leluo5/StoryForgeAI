import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Foreshadow } from '@storyforge/contracts';
import { ForeshadowPanel } from './foreshadow-panel';
import type { ForeshadowClient } from './foreshadow-client';

// W25a F1 §2.8 伏笔面板：逾期文字、状态徽标、标记伏笔、500 上限提示与回收动作。

const workId = 'work-1';
const now = new Date().toISOString();
const chapters = [
  { id: 'c1', title: '第一章' },
  { id: 'c2', title: '第二章' }
];

function foreshadow(overrides: Partial<Foreshadow> = {}): Foreshadow {
  return {
    id: 'f1',
    work_id: workId,
    node_id: null,
    title: '断剑',
    summary: '',
    importance: 'P1',
    status: 'planted',
    expected_payoff_chapter_id: 'c2',
    expected_payoff_chapter_title: '第二章',
    overdue: true,
    overdue_chapters: 2,
    created_by: 'a1',
    version: 1,
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

function makeClient(items: Foreshadow[], total = items.length) {
  const list = vi.fn(async () => ({ foreshadows: items, total, limit: 500 }));
  const create = vi.fn(async () => ({ foreshadow: foreshadow({ id: 'f2', title: '旧信' }), event: {} as never }));
  const addEvent = vi.fn(async () => ({ foreshadow: foreshadow(), event: {} as never }));
  const remove = vi.fn(async () => ({ deleted: true }));
  const patch = vi.fn(async () => ({ foreshadow: foreshadow() }));
  return { client: { list, create, addEvent, remove, patch, listEvents: vi.fn() } as unknown as ForeshadowClient, list, create, addEvent };
}

describe('ForeshadowPanel', () => {
  it('展示状态徽标与「已逾期 N 章」', async () => {
    const mocks = makeClient([foreshadow()]);
    render(<ForeshadowPanel workId={workId} client={mocks.client} chapters={chapters} />);
    expect(await screen.findByText('断剑')).toBeInTheDocument();
    expect(screen.getAllByText('未回收').length).toBeGreaterThan(0);
    expect(screen.getByText('已逾期 2 章')).toBeInTheDocument();
    expect(screen.getByText('计划回收：第二章')).toBeInTheDocument();
  });

  it('标记伏笔带上当前章与节点上下文', async () => {
    const mocks = makeClient([]);
    render(
      <ForeshadowPanel
        workId={workId}
        client={mocks.client}
        chapters={chapters}
        currentChapterId="c1"
        nodeId="n1"
      />
    );
    await userEvent.type(screen.getByLabelText('伏笔名'), '密令');
    await userEvent.click(screen.getByRole('button', { name: '标记伏笔' }));
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(workId, expect.objectContaining({ title: '密令', chapter_id: 'c1', node_id: 'n1' }))
    );
  });

  it('达到 500 条上限时禁用新增并提示清理', async () => {
    const mocks = makeClient([foreshadow()], 500);
    render(<ForeshadowPanel workId={workId} client={mocks.client} chapters={chapters} />);
    expect(await screen.findByText(/已达到 500 条上限/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('伏笔名'), '新的');
    expect(screen.getByRole('button', { name: '标记伏笔' })).toBeDisabled();
  });

  it('标记回收调用追加事件（paid_off）', async () => {
    const mocks = makeClient([foreshadow()]);
    render(<ForeshadowPanel workId={workId} client={mocks.client} chapters={chapters} />);
    await screen.findByText('断剑');
    await userEvent.click(screen.getByRole('button', { name: '标记回收' }));
    await waitFor(() =>
      expect(mocks.addEvent).toHaveBeenCalledWith(workId, 'f1', expect.objectContaining({ kind: 'paid_off' }))
    );
  });
});
