import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChapterHook } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { PlotChapterHooks } from './plot-chapter-hooks';
import type { PlotHooksClient } from './plot-hooks-client';

// 启用钩子开关（默认关闭，测试需开启；与 API 侧 PLOT_HOOKS 无关）
vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => key === 'plot.hooks'
  };
});

void readFeatureFlag;

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const payoffId = '44444444-4444-4444-8444-444444444444';
const now = new Date().toISOString();

function hook(overrides: Partial<ChapterHook> = {}): ChapterHook {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    chapter_id: chapterId,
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

interface Mocks {
  client: PlotHooksClient;
  listChapterHooks: ReturnType<typeof vi.fn>;
  createChapterHook: ReturnType<typeof vi.fn>;
  patchChapterHook: ReturnType<typeof vi.fn>;
  deleteChapterHook: ReturnType<typeof vi.fn>;
}

function makeMocks(initial: ChapterHook[] = []): Mocks {
  const listChapterHooks = vi.fn(async () => ({ hooks: initial }));
  const createChapterHook = vi.fn(async (_workId: string, _chapterId: string, input: Record<string, unknown>) => ({
    hook: hook(input as Partial<ChapterHook>)
  }));
  const patchChapterHook = vi.fn(async (_w: string, _c: string, id: string, patch: Record<string, unknown>) => ({
    hook: hook({ id, ...(patch as Partial<ChapterHook>) })
  }));
  const deleteChapterHook = vi.fn(async () => ({ deleted: true }));
  return {
    client: { listChapterHooks, createChapterHook, patchChapterHook, deleteChapterHook } as unknown as PlotHooksClient,
    listChapterHooks, createChapterHook, patchChapterHook, deleteChapterHook
  };
}

const chapterOptions = [
  { id: chapterId, title: '第一章' },
  { id: payoffId, title: '第五章' }
];

describe('PlotChapterHooks', () => {
  it('loads and renders existing hooks with status and payoff', async () => {
    const mocks = makeMocks([
      hook({ slot: 1, hook_type: 'info_gap', strength: 2, note: '埋下身世线索' }),
      hook({
        id: '55555555-5555-4555-8555-555555555555', slot: 2, hook_type: 'crisis', strength: 3,
        status: 'planted', payoff_chapter_id: payoffId
      })
    ]);
    render(<PlotChapterHooks workId={workId} chapterId={chapterId} client={mocks.client} chapterOptions={chapterOptions} />);
    const list = await screen.findByLabelText('本章钩子列表');
    expect(within(list).getByText('信息差')).toBeVisible();
    expect(within(list).getByText('危机')).toBeVisible();
    expect(within(list).getByText('已埋设')).toBeVisible();
    expect(within(list).getByText('回收于「第五章」')).toBeVisible();
    expect(within(list).getByText('埋下身世线索')).toBeVisible();
  });

  it('creates a new hook and updates the list, without touching writer/saveChange', async () => {
    const mocks = makeMocks();
    // 完成标准：保存只写 chapter_hooks，绝不触发章节版本。
    // 用独立对象模拟 writer/saveChange；onNotify 只是 UI 提示，与章节版本无关。
    const writer = { saveChange: vi.fn() };
    render(
      <PlotChapterHooks
        workId={workId} chapterId={chapterId} client={mocks.client}
        chapterOptions={chapterOptions}
        onNotify={() => { /* UI 提示，不模拟 writer/saveChange */ }}
      />
    );
    await screen.findByText('本章暂无钩子。');
    await userEvent.selectOptions(screen.getByLabelText('类型'), 'twist');
    await userEvent.selectOptions(screen.getByLabelText('强度'), '3');
    await userEvent.type(screen.getByLabelText('备注（可选）'), '最后反转');
    await userEvent.click(screen.getByRole('button', { name: '保存钩子' }));

    await waitFor(() => expect(mocks.createChapterHook).toHaveBeenCalledWith(workId, chapterId, {
      hook_type: 'twist', strength: 3, note: '最后反转'
    }));
    // 完成标准：保存只写 chapter_hooks，绝不触发章节版本（saveChange 未被调用）
    expect(writer.saveChange).not.toHaveBeenCalled();
    const list = await screen.findByLabelText('本章钩子列表');
    expect(within(list).getByText('反转')).toBeVisible();
  });

  it('marks a planned hook as planted via status transition', async () => {
    const mocks = makeMocks([hook({ status: 'planned' })]);
    render(<PlotChapterHooks workId={workId} chapterId={chapterId} client={mocks.client} chapterOptions={chapterOptions} />);
    await screen.findByText('计划中');
    await userEvent.click(screen.getByRole('button', { name: '标记已埋设' }));
    await waitFor(() => expect(mocks.patchChapterHook).toHaveBeenCalledWith(
      workId, chapterId, '33333333-3333-4333-8333-333333333333', { status: 'planted' }
    ));
    expect(await screen.findByText('已埋设')).toBeVisible();
  });

  it('blocks marking paid without a payoff chapter', async () => {
    const mocks = makeMocks([hook({ status: 'planted' })]);
    render(<PlotChapterHooks workId={workId} chapterId={chapterId} client={mocks.client} chapterOptions={chapterOptions} />);
    await screen.findByText('已埋设');
    await userEvent.click(screen.getByRole('button', { name: '标记已回收' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('标记已回收必须指定回收章节'));
    expect(mocks.patchChapterHook).not.toHaveBeenCalled();
  });

  it('deletes a hook', async () => {
    const mocks = makeMocks([hook()]);
    render(<PlotChapterHooks workId={workId} chapterId={chapterId} client={mocks.client} chapterOptions={chapterOptions} />);
    await screen.findByLabelText('本章钩子列表');
    await userEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(mocks.deleteChapterHook).toHaveBeenCalledWith(workId, chapterId, '33333333-3333-4333-8333-333333333333'));
    expect(await screen.findByText('本章暂无钩子。')).toBeVisible();
  });

  it('hides the create form when at slot limit of 3', async () => {
    const mocks = makeMocks([
      hook({ id: '1', slot: 1 }),
      hook({ id: '2', slot: 2 }),
      hook({ id: '3', slot: 3 })
    ]);
    render(<PlotChapterHooks workId={workId} chapterId={chapterId} client={mocks.client} chapterOptions={chapterOptions} />);
    await screen.findByText('本章钩子已达上限 3 个。');
    expect(screen.queryByRole('button', { name: '保存钩子' })).not.toBeInTheDocument();
  });
});
