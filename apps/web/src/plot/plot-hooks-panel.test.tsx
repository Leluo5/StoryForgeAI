import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChapterHook } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { PlotHooksPanel } from './plot-hooks-panel';
import type { PlotHooksClient } from './plot-hooks-client';

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => key === 'plot.hooks'
  };
});

void readFeatureFlag;

const workId = '11111111-1111-4111-8111-111111111111';
const now = new Date().toISOString();

function hook(overrides: Partial<ChapterHook> = {}): ChapterHook {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    chapter_id: '22222222-2222-4222-8222-222222222222',
    slot: 1,
    hook_type: 'info_gap',
    strength: 2,
    status: 'planned',
    payoff_chapter_id: null,
    note: '',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

const chapters: Record<string, string> = {
  '22222222-2222-4222-8222-222222222222': '第一章 风起',
  '55555555-5555-4555-8555-555555555555': '第五章 回收'
};

interface Mocks {
  client: PlotHooksClient;
  listWorkHooks: ReturnType<typeof vi.fn>;
  checkupWorkHooks: ReturnType<typeof vi.fn>;
}

function makeMocks(hooks: ChapterHook[]): Mocks {
  const listWorkHooks = vi.fn(async () => ({ hooks }));
  const checkupWorkHooks = vi.fn(async () => ({
    issues: [
      {
        code: 'HK-02', severity: 'warning',
        chapter_id: '22222222-2222-4222-8222-222222222222', hook_id: null,
        message: '存在未回收的强钩子'
      }
    ],
    summary: { total: 1, errors: 0, warnings: 1, infos: 0 }
  }));
  return { client: { listWorkHooks, checkupWorkHooks } as unknown as PlotHooksClient, listWorkHooks, checkupWorkHooks };
}

function renderPanel(hooks: ChapterHook[], onOpenChapter = vi.fn()) {
  const mocks = makeMocks(hooks);
  render(
    <PlotHooksPanel
      workId={workId}
      client={mocks.client}
      chapters={chapters}
      onOpenChapter={onOpenChapter}
    />
  );
  return { mocks, onOpenChapter };
}

describe('PlotHooksPanel', () => {
  it('renders hooks grouped by chapter with titles from the tree', async () => {
    const { mocks } = renderPanel([
      hook({ id: '1', chapter_id: '22222222-2222-4222-8222-222222222222', status: 'planted' }),
      hook({
        id: '2', chapter_id: '55555555-5555-4555-8555-555555555555', hook_type: 'twist',
        status: 'paid', payoff_chapter_id: '55555555-5555-4555-8555-555555555555', strength: 3
      })
    ]);
    const list = await screen.findByLabelText('作品钩子列表');
    expect(within(list).getByText('第一章 风起')).toBeVisible();
    expect(within(list).getByText('第五章 回收')).toBeVisible();
    expect(within(list).getByText('信息差')).toBeVisible();
    expect(within(list).getByText('反转')).toBeVisible();
    expect(within(list).getByText('回收于「第五章 回收」')).toBeVisible();
    expect(within(list).getAllByText('1 个')).toHaveLength(2);
    expect(mocks.listWorkHooks).toHaveBeenCalledWith(workId);
  });

  it('shows checkup summary counts and lets the user jump to the chapter', async () => {
    const { onOpenChapter } = renderPanel([hook()]);
    await waitFor(() => expect(screen.getByText('错误 0')).toBeInTheDocument());
    expect(screen.getByText('警告 1')).toBeInTheDocument();
    expect(screen.getByText('存在未回收的强钩子')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '跳章' }));
    expect(onOpenChapter).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222');
  });

  it('filters by status and hides non-matching hooks', async () => {
    renderPanel([
      hook({ id: '1', status: 'planned' }),
      hook({ id: '2', status: 'paid' })
    ]);
    const list = await screen.findByLabelText('作品钩子列表');
    expect(within(list).getByText('计划中')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('状态'), 'paid');
    await waitFor(() => {
      const updated = screen.getByLabelText('作品钩子列表');
      expect(within(updated).queryByText('计划中')).not.toBeInTheDocument();
      expect(within(updated).getByText('已回收')).toBeInTheDocument();
    });
  });

  it('shows an empty hint when there are no hooks', async () => {
    renderPanel([]);
    expect(await screen.findByText('暂无钩子，可在章节编辑器的「本章钩子」面板新建。')).toBeVisible();
  });
});
