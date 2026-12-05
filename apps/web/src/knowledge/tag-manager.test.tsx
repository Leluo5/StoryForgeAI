// ============================================================================
// M3c-5 T08 · 标签管理面板（TagManager）测试
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.1
// 覆盖：分类分组、搜索防抖、标签表格、合并对话框、禁用确认、系统标签保护、空态。
// ============================================================================

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeTagSearchItem, KnowledgeTagSearchResponse } from '@storyforge/contracts';
import { tagCategorySchema } from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import { TagManager, TAG_CATEGORY_LABELS } from './tag-manager';

// 只 mock 本组件用到的三个方法（搜索 / 更新 / 合并）
vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    searchTags: vi.fn(),
    updateTag: vi.fn(),
    mergeTags: vi.fn()
  }
}));

const searchTags = knowledgeClient.searchTags as ReturnType<typeof vi.fn>;
const updateTag = knowledgeClient.updateTag as ReturnType<typeof vi.fn>;
const mergeTags = knowledgeClient.mergeTags as ReturnType<typeof vi.fn>;

/** 构造标签搜索项；仅覆写差异字段，其余给默认值 */
function tagItem(over: Partial<KnowledgeTagSearchItem> = {}): KnowledgeTagSearchItem {
  return {
    id: 'tag-1',
    name: '标签A',
    slug: 'tag-a',
    scope: 'author',
    work_id: null,
    category: 'theme',
    description: null,
    is_system: false,
    is_pinned: false,
    status: 'active',
    merged_into_id: null,
    usage_count: 0,
    ...over
  };
}

function searchResponse(items: KnowledgeTagSearchItem[]): KnowledgeTagSearchResponse {
  return { items, total: items.length, page: 1, page_size: 50 };
}

function renderManager(over: { scope?: 'global' | 'work'; workId?: string } = {}): void {
  const onTagsChanged = vi.fn();
  render(
    <TagManager
      scope={over.scope ?? 'global'}
      {...(over.workId ? { workId: over.workId } : {})}
      onClose={vi.fn()}
      onTagsChanged={onTagsChanged}
    />
  );
}

describe('TagManager · M3c-5 T08 标签管理面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchTags.mockResolvedValue(
      searchResponse([
        tagItem({ id: 'tag-1', name: '标签A', usage_count: 3 }),
        tagItem({ id: 'tag-2', name: '标签B', category: 'craft', usage_count: 5 })
      ])
    );
    updateTag.mockImplementation(async (tagId: string, body: Record<string, unknown>) =>
      tagItem({ id: tagId, ...body })
    );
    mergeTags.mockResolvedValue({ from_id: 'tag-1', to_id: 'tag-2', moved_links: 3, dropped_links: 0 });
  });

  it('分类中文标签的 key 集合与契约类别枚举一致', () => {
    expect(new Set(Object.keys(TAG_CATEGORY_LABELS))).toEqual(new Set([...tagCategorySchema.options]));
  });

  it('渲染分类导航与标签表格，且 searchTags 携带 scope 与 page_size', async () => {
    renderManager();
    // 七类分类导航 + 「全部」
    expect(await screen.findByRole('button', { name: '主题' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '全部' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '自定义' })).toBeInTheDocument();
    // 表格两行
    expect(await screen.findByText('标签A')).toBeInTheDocument();
    expect(screen.getByText('标签B')).toBeInTheDocument();
    expect(searchTags).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'author', page_size: 50, status: 'all' })
    );
  });

  it('作品域请求携带 work_id', async () => {
    renderManager({ scope: 'work', workId: 'work-1' });
    await screen.findByText('标签A');
    expect(searchTags).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'work', work_id: 'work-1' })
    );
  });

  it('关键词输入经防抖后传给 searchTags 的 q', async () => {
    renderManager();
    await screen.findByText('标签A');
    const input = screen.getByRole('searchbox', { name: '搜索标签' }) as HTMLInputElement;
    await userEvent.type(input, '悬疑');
    await waitFor(() => {
      const calls = searchTags.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.q).toBe('悬疑');
    }, { timeout: 2000 });
  });

  it('切换分类后 searchTags 收到 category', async () => {
    renderManager();
    await screen.findByText('标签A');
    await userEvent.click(screen.getByRole('button', { name: '技法' }));
    await waitFor(() => {
      const calls = searchTags.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.category).toBe('craft');
    });
    // 命中该分类的行仍在表格中
    expect(screen.getByText('标签B')).toBeInTheDocument();
  });

  it('合并流程：选择目标标签并确认后调用 mergeTags 并通知父级刷新', async () => {
    const onTagsChanged = vi.fn();
    render(
      <TagManager
        scope="global"
        onClose={vi.fn()}
        onTagsChanged={onTagsChanged}
      />
    );
    const source = await screen.findByText('标签A');
    const row = source.closest('tr');
    expect(row).not.toBeNull();
    await userEvent.click(within(row as HTMLElement).getByRole('button', { name: '合并 标签A' }));
    // 合并对话框：展示源标签影响条目数（usage_count=3）
    expect(await screen.findByText(/标签A.*影响 3 条/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('选择合并目标标签'), 'tag-2');
    await userEvent.click(screen.getByRole('button', { name: '确认合并' }));
    await waitFor(() => {
      expect(mergeTags).toHaveBeenCalledWith({ from_id: 'tag-1', to_id: 'tag-2' });
    });
    expect(await screen.findByText(/合并完成/)).toBeInTheDocument();
    expect(onTagsChanged).toHaveBeenCalled();
  });

  it('禁用流程：确认后调用 updateTag 传 status: disabled', async () => {
    renderManager();
    await screen.findByText('标签A');
    const row = (await screen.findByText('标签A')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: '禁用 标签A' }));
    // 禁用确认对话框
    expect(await screen.findByText(/确定禁用/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '确认禁用' }));
    await waitFor(() => {
      expect(updateTag).toHaveBeenCalledWith('tag-1', { status: 'disabled' });
    });
  });

  it('已禁用标签提供「启用」入口，调用 updateTag 传 status: active', async () => {
    searchTags.mockResolvedValue(searchResponse([tagItem({ name: '标签C', status: 'disabled' })]));
    renderManager();
    await screen.findByText('标签C');
    const row = (await screen.findByText('标签C')).closest('tr') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: '启用 标签C' }));
    await userEvent.click(await screen.findByRole('button', { name: '确认启用' }));
    await waitFor(() => {
      expect(updateTag).toHaveBeenCalledWith('tag-1', { status: 'active' });
    });
  });

  it('系统标签不暴露「合并」「禁用」入口', async () => {
    searchTags.mockResolvedValue(searchResponse([tagItem({ name: '系统标签', is_system: true })]));
    renderManager();
    const row = (await screen.findByText('系统标签')).closest('tr') as HTMLElement;
    expect(within(row).queryByRole('button', { name: '合并 系统标签' })).toBeNull();
    expect(within(row).queryByRole('button', { name: '禁用 系统标签' })).toBeNull();
  });

  it('结果为空时显示空态文案且不渲染表格行', async () => {
    searchTags.mockResolvedValue(searchResponse([]));
    renderManager();
    expect(await screen.findByText('该分类下暂无标签')).toBeInTheDocument();
    expect(screen.queryByRole('row')).toBeNull();
  });

  it('请求失败时显示错误提示与重试入口', async () => {
    searchTags.mockRejectedValue(new Error('网络异常'));
    renderManager();
    expect(await screen.findByText(/加载失败/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});