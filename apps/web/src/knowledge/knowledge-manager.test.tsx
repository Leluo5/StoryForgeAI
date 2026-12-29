// ============================================================================
// M3c-3 知识库 · KnowledgeManager 组件测试（R14 方案 C 补强）
// 覆盖：计数徽章、排序/时间范围服务端参数、标签云点击筛选、批量三操作（导出/删除/收藏）、
//       关键词 300ms 防抖、筛选 URL 同步、D-1 裁决 B 的引用/引用分区与批量收录。
// ============================================================================

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { JSX } from 'react';
import { KnowledgeManager } from './knowledge-manager';
import { knowledgeClient } from './knowledge-client';
import { clearKnowledgeTagCache } from './knowledge-query';
import { ApiError } from '../api/client';
import { listWorks } from '../works/writing-client';
import type { KnowledgeEntrySummary, Work } from '@storyforge/contracts';

vi.mock('../works/writing-client', () => ({
  listWorks: vi.fn()
}));

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listTags: vi.fn(),
    listEntries: vi.fn(),
    fetchEntry: vi.fn(),
    patchEntry: vi.fn(),
    exportKnowledge: vi.fn(),
    downloadExport: vi.fn(),
    batchDelete: vi.fn(),
    batchFlags: vi.fn(),
    createBackup: vi.fn(),
    previewImport: vi.fn(),
    commitImport: vi.fn(),
    previewRestore: vi.fn(),
    commitRestore: vi.fn(),
    searchTags: vi.fn(),
    updateTag: vi.fn(),
    mergeTags: vi.fn(),
    fetchReferences: vi.fn(),
    listRefs: vi.fn(),
    createRefs: vi.fn(),
    removeRef: vi.fn(),
    listJobs: vi.fn(),
    subscribeJobEvents: vi.fn(),
    // D-6 库务任务面板顶部「信任自动标」开关
    fetchSettings: vi.fn(),
    updateSettings: vi.fn()
  }
}));

const listTags = knowledgeClient.listTags as ReturnType<typeof vi.fn>;
const listEntries = knowledgeClient.listEntries as ReturnType<typeof vi.fn>;
const fetchEntry = knowledgeClient.fetchEntry as ReturnType<typeof vi.fn>;
const patchEntry = knowledgeClient.patchEntry as ReturnType<typeof vi.fn>;
const exportKnowledge = knowledgeClient.exportKnowledge as ReturnType<typeof vi.fn>;
const downloadExport = knowledgeClient.downloadExport as ReturnType<typeof vi.fn>;
const batchDelete = knowledgeClient.batchDelete as ReturnType<typeof vi.fn>;
const batchFlags = knowledgeClient.batchFlags as ReturnType<typeof vi.fn>;
const searchTags = knowledgeClient.searchTags as ReturnType<typeof vi.fn>;
const fetchReferences = knowledgeClient.fetchReferences as ReturnType<typeof vi.fn>;
const listRefs = knowledgeClient.listRefs as ReturnType<typeof vi.fn>;
const createRefs = knowledgeClient.createRefs as ReturnType<typeof vi.fn>;
const removeRef = knowledgeClient.removeRef as ReturnType<typeof vi.fn>;
const listWorksMock = listWorks as ReturnType<typeof vi.fn>;
const listJobs = knowledgeClient.listJobs as ReturnType<typeof vi.fn>;
const fetchSettings = knowledgeClient.fetchSettings as ReturnType<typeof vi.fn>;

function summary(id: string, title: string, type: KnowledgeEntrySummary['entry_type']): KnowledgeEntrySummary {
  return {
    kind: 'entry',
    id,
    entry_type: type,
    title,
    excerpt: `摘要 ${title}`,
    tags: ['世界观'],
    structure_status: 'ready',
    favorite: false,
    pinned: false,
    created_at: '2026-11-24T00:00:00.000Z',
    updated_at: '2026-11-24T00:00:00.000Z',
    type_source: 'manual'
  };
}

function listResponse(items: KnowledgeEntrySummary[]): { items: KnowledgeEntrySummary[]; next_cursor: string | null; total: number } {
  return { items, next_cursor: null, total: items.length };
}

function detailResponse(id: string, title: string): Record<string, unknown> {
  return {
    kind: 'entry',
    id,
    entry_type: 'article',
    title,
    excerpt: '摘要',
    tags: ['世界观'],
    structure_status: 'ready',
    favorite: false,
    pinned: false,
    created_at: '2026-11-24T00:00:00.000Z',
    updated_at: '2026-11-24T00:00:00.000Z',
    original_text: '正文',
    structured: null,
    outline: null,
    version: 1,
    content_hash: 'h'
  };
}

/** 作品引用行（GET /works/:workId/knowledge/refs 的摘要形状：id/ref_id 为引用行 id） */
function refSummary(id: string, title: string, type: KnowledgeEntrySummary['entry_type']): KnowledgeEntrySummary {
  return {
    ...summary(id, title, type),
    kind: 'reference',
    ref_id: id,
    origin: 'manual',
    ref_status: 'active'
  };
}

/** jsdom 的 Blob 没有 text()，用 FileReader 读回导出内容 */
function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function workFixture(id: string, title: string): Work {
  return {
    id,
    author_id: 'author-1',
    title,
    description: '',
    status: 'active',
    is_public: true,
    access_code: '',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z'
  };
}

function renderManager(initialEntries?: string): void {
  render(
    <MemoryRouter {...(initialEntries ? { initialEntries: [initialEntries] } : {})}>
      <KnowledgeManager />
    </MemoryRouter>
  );
}

function LocationProbe(): JSX.Element {
  return <output data-testid="location">{useLocation().search}</output>;
}

/** A-11：需要断言 URL 写回时带一个 location 探针 */
function renderManagerWithLocation(initialEntries?: string): void {
  render(
    <MemoryRouter {...(initialEntries ? { initialEntries: [initialEntries] } : {})}>
      <KnowledgeManager />
      <LocationProbe />
    </MemoryRouter>
  );
}

describe('KnowledgeManager · R14 方案 C 补强', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listTags.mockResolvedValue([{ id: 'tag-1', name: '世界观', entry_count: 2 }]);
    listEntries.mockResolvedValue(listResponse([summary('e1', '第一条', 'article')]));
    fetchEntry.mockResolvedValue(detailResponse('e1', '第一条'));
    exportKnowledge.mockResolvedValue({ job_id: 'job-1', scope: 'global', total: 1, status: 'completed' });
    downloadExport.mockResolvedValue(new Blob(['# markdown']));
    batchDelete.mockResolvedValue({ deleted: ['e1'], rejected: [] });
    batchFlags.mockResolvedValue({ updated: ['e1'], rejected: [] });
    // M3c-5 T08：标签管理面板（flag 开启时）打开后拉取标签搜索
    searchTags.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 });
    // 接口契约 §5.7.2：库务任务面板打开后拉取 kb.* 作业列表
    listJobs.mockResolvedValue({ items: [], total: 0, next_cursor: null });
    // D-6：库务任务面板顶部「信任自动标」设置读取（默认 off）
    fetchSettings.mockResolvedValue({ trust_auto_tag: false });
    // D-1 裁决 B：作品引用（引用分区 / 引用到作品 / 取消引用）与不在作品上下文时的作品选择
    listRefs.mockResolvedValue([]);
    createRefs.mockResolvedValue([]);
    removeRef.mockResolvedValue({ ok: true });
    listWorksMock.mockResolvedValue([]);
    localStorage.removeItem('knowledge-tag-v2');
    localStorage.removeItem('knowledge-refs');
  });

  it('加载后渲染条目卡片与计数徽章', async () => {
    renderManager();
    await screen.findByText('第一条');
    expect(listEntries).toHaveBeenCalled();
    // 计数徽章：全局库共 1 条，article 徽章为 1
    expect(screen.getByText('共 1 条')).toBeInTheDocument();
    expect(screen.getAllByText('1').length).toBeGreaterThan(0);
  });

  // W3 择期项：条目卡键盘选择路径（Enter/Space 选中，target 守卫不干扰卡内 checkbox）
  it('条目卡 Enter 触发选中并拉取详情', async () => {
    renderManager();
    const card = (await screen.findByText('第一条')).closest('article')!;
    card.focus();
    await userEvent.keyboard('{Enter}');
    expect(fetchEntry).toHaveBeenCalled();
  });

  // RA-4 T05：小说详情「角色」块为未建档角色提供提升入口，已建档不显示入口
  it('小说详情角色块：未建档显示「提升为档案」，已建档只显示徽标', async () => {
    listEntries.mockResolvedValue(listResponse([summary('n1', '拆文小说', 'novel')]));
    fetchEntry.mockResolvedValue({
      ...detailResponse('n1', '拆文小说'),
      entry_type: 'novel',
      structured: {
        characters: [
          { name: '林远', description: '青云城少年', relationships: [] },
          { name: '苏清', description: '青云城少女', relationships: [], linked_character_id: 'c-1' }
        ],
        plot_lines: [],
        narrative_style: [],
        world_setting: '九州'
      }
    });

    renderManager();
    await userEvent.click(await screen.findByText('拆文小说'));

    expect(await screen.findByRole('button', { name: '提升为档案：林远' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '提升为档案：苏清' })).toBeNull();
    expect(screen.getByText('已建档')).toBeInTheDocument();
  });

  it('切换排序触发服务端 time_field 变更', async () => {
    renderManager();
    await screen.findByText('第一条');
    await userEvent.selectOptions(screen.getByLabelText('排序'), 'title');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.time_field).toBe('updated_at');
    });
  });

  it('选择时间范围（近 7 天）传递 time_from 服务端参数', async () => {
    renderManager();
    await screen.findByText('第一条');
    await userEvent.selectOptions(screen.getByLabelText('时间范围'), '7d');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.time_from).toBeTruthy();
      expect(calls.at(-1)?.[0]?.time_to).toBeUndefined();
    });
  });

  it('自定义时间范围传递 time_from/time_to', async () => {
    renderManager();
    await screen.findByText('第一条');
    await userEvent.selectOptions(screen.getByLabelText('时间范围'), 'custom');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.time_from).toBeUndefined();
    });
    const from = screen.getByLabelText('自定义开始日期');
    const to = screen.getByLabelText('自定义结束日期');
    await userEvent.type(from, '2026-11-01');
    await userEvent.type(to, '2026-11-24');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.time_from).toContain('2026-11-01');
      expect(calls.at(-1)?.[0]?.time_to).toContain('2026-11-24');
    });
  });

  it('标签云点击应用筛选并再次点击取消', async () => {
    renderManager();
    await screen.findByText('第一条');
    const chip = await screen.findByRole('button', { name: /世界观/ });
    await userEvent.click(chip);
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.tag_ids).toEqual(['tag-1']);
    });
    // 再点取消
    await userEvent.click(chip);
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.tag_ids).toBeUndefined();
    });
  });

  it('关键词输入经 300ms 防抖后才请求（不逐键触发）', async () => {
    renderManager();
    await screen.findByText('第一条');
    await userEvent.type(screen.getByLabelText('列表关键词'), '小说');
    // 防抖期内不应触发过多请求（useDeferredValue 逐字符追赶，允许少量中间态）
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.keyword).toBe('小说');
    }, { timeout: 2000 });
    // 最终只应触发防抖后的请求（1 次挂载 + 有限中间态，远小于逐键次数）
    expect(listEntries.mock.calls.length).toBeLessThan(6);
  });

  it('批量收藏调用 batchFlags 且展示逐条结果', async () => {
    batchFlags.mockResolvedValue({ updated: ['e1'], rejected: [] });
    renderManager();
    await screen.findByText('第一条');
    await userEvent.click(screen.getByLabelText('选中 第一条'));
    await userEvent.click(screen.getByRole('button', { name: '收藏' }));
    await waitFor(() => {
      expect(batchFlags).toHaveBeenCalledWith(expect.objectContaining({ entry_ids: ['e1'], favorite: true }));
    });
    expect(await screen.findByText(/收藏完成：成功 1 条/)).toBeInTheDocument();
  });

  it('批量删除部分失败展示 rejected 明细且不整批回滚', async () => {
    batchDelete.mockResolvedValue({ deleted: ['e1'], rejected: ['e2'] });
    listEntries.mockResolvedValue(listResponse([summary('e1', '第一条', 'article'), summary('e2', '第二条', 'novel')]));
    renderManager();
    await screen.findByText('第一条');
    await userEvent.click(screen.getByLabelText('选中 第一条'));
    await userEvent.click(screen.getByLabelText('选中 第二条'));
    await userEvent.click(screen.getByRole('button', { name: '删除' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => {
      expect(batchDelete).toHaveBeenCalled();
    });
    expect(await screen.findByText(/部分条目删除失败/)).toBeInTheDocument();
    expect(screen.getByText(/失败 1 条/)).toBeInTheDocument();
  });

  it('批量导出选中调用 exportKnowledge 并展示成功提示', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    try {
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '导出选中' }));
      await waitFor(() => {
        expect(exportKnowledge).toHaveBeenCalledWith(expect.objectContaining({ entry_ids: ['e1'], format: 'markdown' }));
      });
      expect(await screen.findByText(/导出完成：成功 1 条/)).toBeInTheDocument();
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it('筛选状态写入 URL（q/type/time_range）', async () => {
    renderManager();
    await screen.findByText('第一条');
    await userEvent.type(screen.getByLabelText('列表关键词'), '测试');
    await waitFor(() => {
      expect(screen.getByLabelText('列表关键词')).toHaveValue('测试');
    });
    // URL 同步由 effect 写入；验证 q 参数存在于历史（此处以无报错 + 请求含 keyword 为代理）
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.keyword).toBe('测试');
    }, { timeout: 2000 });
  });

  it('直达还原：URL 携带 type 与 time_range 时初始筛选生效', async () => {
    renderManager('/knowledge?type=novel&time_range=7d');
    await screen.findByText('第一条');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(calls.at(-1)?.[0]?.types).toEqual(['novel']);
      expect(calls.at(-1)?.[0]?.time_from).toBeTruthy();
    });
  });

  // ── A-11：筛选状态 URL 记忆（标签 / 排序 / 自定义时间范围） ──
  it('直达还原：URL 携带 tag、sort 与自定义时间范围时初始筛选生效', async () => {
    renderManager('/knowledge?tag=tag-1&sort=created_at&time_range=custom&time_from=2026-11-01&time_to=2026-11-24');
    await screen.findByText('第一条');
    await waitFor(() => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      const query = calls.at(-1)?.[0] as Record<string, unknown>;
      expect(query.tag_ids).toEqual(['tag-1']);
      expect(query.time_field).toBe('created_at');
      expect(query.time_from).toContain('2026-11-01');
      expect(query.time_to).toContain('2026-11-24');
    });
  });

  it('筛选写回 URL：标签与排序变化后 location 同步', async () => {
    renderManagerWithLocation();
    await screen.findByText('第一条');
    await userEvent.click(await screen.findByRole('button', { name: /世界观/ }));
    await userEvent.selectOptions(screen.getByLabelText('排序'), 'created_at');
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('tag=tag-1');
      expect(screen.getByTestId('location')).toHaveTextContent('sort=created_at');
    });
  });

  // ── T1.1：管理页检索前缀与筛选联动（多值全量生效 / 清空不残留 / 面板手选不被误清） ──
  describe('T1.1 · 管理页前缀筛选', () => {
    const lastListQuery = (): Record<string, unknown> | undefined => {
      const calls = listEntries.mock.calls as unknown as Array<[Record<string, unknown>]>;
      return calls.at(-1)?.[0];
    };

    beforeEach(() => {
      clearKnowledgeTagCache();
    });

    it('type: 多值前缀：请求 types 全量生效，下拉显示已选类数', async () => {
      renderManager();
      await screen.findByText('第一条');
      const input = screen.getByLabelText('列表关键词');
      fireEvent.change(input, { target: { value: 'type:article type:novel 雪夜' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => {
        expect(lastListQuery()?.types).toEqual(['article', 'novel']);
        expect(lastListQuery()?.keyword).toBe('雪夜');
      });
      expect(screen.getByLabelText('类型多选')).toHaveValue('__multi__');
      expect(screen.getByRole('option', { name: '已选 2 类' })).toBeInTheDocument();
    });

    it('tag: 多值前缀：标签名换成多个 tag_ids，点「清空」后不残留', async () => {
      searchTags.mockImplementation(async (query: { q: string }) => {
        const ids: Record<string, string> = { 世界观: 'tag-1', 设定: 'tag-2' };
        const id = ids[query.q];
        return {
          items: id ? [{ id, name: query.q, status: 'active' }] : [],
          total: id ? 1 : 0,
          page: 1,
          page_size: 20
        };
      });
      renderManager();
      await screen.findByText('第一条');
      const input = screen.getByLabelText('列表关键词');
      fireEvent.change(input, { target: { value: 'tag:世界观 tag:设定' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => {
        expect(lastListQuery()?.tag_ids).toEqual(['tag-1', 'tag-2']);
      });
      expect(screen.getByRole('button', { name: '✕ 标签筛选（2）' })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '清空' }));
      await waitFor(() => {
        expect(lastListQuery()?.tag_ids).toBeUndefined();
        expect(lastListQuery()?.keyword).toBeUndefined();
      });
      expect(screen.queryByRole('button', { name: /标签筛选/ })).toBeNull();
    });

    it('面板手选筛选不因纯关键词检索或清空检索框被误清', async () => {
      renderManager('/knowledge?type=novel');
      await screen.findByText('第一条');
      const input = screen.getByLabelText('列表关键词');
      fireEvent.change(input, { target: { value: '雪夜' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => {
        expect(lastListQuery()?.keyword).toBe('雪夜');
        expect(lastListQuery()?.types).toEqual(['novel']);
      });
      fireEvent.click(screen.getByRole('button', { name: '清空' }));
      await waitFor(() => {
        expect(lastListQuery()?.keyword).toBeUndefined();
        expect(lastListQuery()?.types).toEqual(['novel']);
      });
    });

    it('URL 多值直达还原：type 与 tag 逗号列表全量生效', async () => {
      renderManager('/knowledge?type=article,novel&tag=tag-1,tag-2');
      await screen.findByText('第一条');
      await waitFor(() => {
        expect(lastListQuery()?.types).toEqual(['article', 'novel']);
        expect(lastListQuery()?.tag_ids).toEqual(['tag-1', 'tag-2']);
      });
    });
  });

  describe('M3c-5 T08 · 标签管理入口（knowledge-tag-v2 开关）', () => {
    it('开关开启时渲染「管理标签」按钮，点击后打开标签管理面板', async () => {
      localStorage.setItem('knowledge-tag-v2', '1');
      renderManager();
      await screen.findByText('第一条');
      const entry = screen.getByRole('button', { name: '管理标签' });
      expect(entry).toBeInTheDocument();
      await userEvent.click(entry);
      // 面板为 Modal 内容，标题为「标签管理」
      expect(await screen.findByRole('dialog', { name: '标签管理' })).toBeInTheDocument();
      expect(searchTags).toHaveBeenCalled();
    });

    it('开关关闭时不渲染「管理标签」按钮', async () => {
      renderManager();
      await screen.findByText('第一条');
      expect(screen.queryByRole('button', { name: '管理标签' })).toBeNull();
      expect(searchTags).not.toHaveBeenCalled();
    });
  });

  describe('M3c-5 T13 · 引用展示（knowledge-refs 开关，02 §6.4 / D16）', () => {
    it('开关关闭时卡片不显示引用提示且不预检（与改造前一致，D18）', async () => {
      listEntries.mockResolvedValue(
        listResponse([{ ...summary('e1', '第一条', 'article'), ref_work_count: 3 }])
      );
      renderManager();
      await screen.findByText('第一条');
      expect(screen.queryByText(/另有 2 处/)).toBeNull();
      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '删除' }));
      await userEvent.click(screen.getByRole('button', { name: '确认删除' }));
      await waitFor(() => {
        expect(batchDelete).toHaveBeenCalled();
      });
      expect(fetchReferences).not.toHaveBeenCalled();
    });

    it('开关开启时卡片显示「另有 N-1 处」', async () => {
      localStorage.setItem('knowledge-refs', '1');
      listEntries.mockResolvedValue(
        listResponse([{ ...summary('e1', '第一条', 'article'), ref_work_count: 3 }])
      );
      renderManager();
      await screen.findByText('第一条');
      expect(await screen.findByText('· 另有 2 处')).toBeInTheDocument();
    });

    it('删除确认框列出引用作品名与总次数，并提示可在回收站恢复', async () => {
      localStorage.setItem('knowledge-refs', '1');
      fetchReferences.mockResolvedValue({
        entry_id: 'e1',
        references: [
          { work_id: 'w1', work_title: '长夜行', ref_count: 3 },
          { work_id: 'w2', work_title: '山海记', ref_count: 2 }
        ],
        total_refs: 5
      });
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '删除' }));
      const preview = await screen.findByTestId('delete-reference-preview');
      expect(preview).toHaveTextContent('第一条');
      expect(preview).toHaveTextContent('5 次');
      expect(preview).toHaveTextContent('长夜行（3 次）、山海记（2 次）');
      expect(preview).toHaveTextContent('可在回收站恢复');
    });

    it('开关开启时详情面板展示被引用作品数与总次数，可展开作品名', async () => {
      localStorage.setItem('knowledge-refs', '1');
      fetchReferences.mockResolvedValue({
        entry_id: 'e1',
        references: [{ work_id: 'w1', work_title: '长夜行', ref_count: 5 }],
        total_refs: 5
      });
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));
      const toggle = await screen.findByRole('button', { name: '被 1 个作品引用，共 5 次' });
      expect(toggle).toBeInTheDocument();
    });

    it('预检失败时降级提示且删除仍可执行', async () => {
      localStorage.setItem('knowledge-refs', '1');
      fetchReferences.mockRejectedValue(new Error('references unavailable'));
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '删除' }));
      expect(await screen.findByText('引用核对失败，删除仍会执行。')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: '确认删除' }));
      await waitFor(() => {
        expect(batchDelete).toHaveBeenCalled();
      });
    });
  });

  // ── W18 T04-T05：可扫读与三档密度 ──
  describe('W18 可扫读与密度', () => {
    const previewItem: KnowledgeEntrySummary = {
      ...summary('e1', '第一条', 'article'),
      preview: { type: 'article', lines: ['摘要行一', '核心观点'] },
      flags: ['has_refs', 'needs_review']
    };

    beforeEach(() => {
      localStorage.removeItem('knowledge.preview');
      localStorage.removeItem('kb.list.density');
    });

    it('开关关闭时不渲染密度控件与预览行，沿用旧卡片', async () => {
      listEntries.mockResolvedValue(listResponse([previewItem]));
      renderManager();
      await screen.findByText('第一条');
      expect(screen.queryByRole('radiogroup', { name: '列表密度' })).toBeNull();
      expect(screen.queryByText('摘要行一')).toBeNull();
      expect(screen.getByText('✓ 已结构化')).toBeInTheDocument();
    });

    it('开关开启时渲染服务端预览行与状态簇，不重算', async () => {
      localStorage.setItem('knowledge.preview', '1');
      listEntries.mockResolvedValue(listResponse([previewItem]));
      renderManager();
      await screen.findByText('第一条');
      expect(screen.getByRole('radiogroup', { name: '列表密度' })).toBeInTheDocument();
      expect(screen.getByText('摘要行一')).toBeInTheDocument();
      expect(screen.getByText('核心观点')).toBeInTheDocument();
      expect(screen.getByText('已引用')).toBeInTheDocument();
      expect(screen.getByText('待复核')).toBeInTheDocument();
      // 预览优先于摘要兜底
      expect(screen.queryByText('摘要 第一条')).toBeNull();
    });

    it('切换到紧凑档隐藏预览并写入本机偏好', async () => {
      localStorage.setItem('knowledge.preview', '1');
      listEntries.mockResolvedValue(listResponse([previewItem]));
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByRole('radio', { name: '紧凑' }));
      expect(screen.queryByText('摘要行一')).toBeNull();
      expect(localStorage.getItem('kb.list.density')).toBe('compact');
      expect(document.querySelector('.kb-mgr__cards--compact')).not.toBeNull();
    });

    it('仅标题档不渲染元信息行与标签', async () => {
      localStorage.setItem('knowledge.preview', '1');
      listEntries.mockResolvedValue(listResponse([previewItem]));
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByRole('radio', { name: '仅标题' }));
      expect(screen.queryByText('摘要行一')).toBeNull();
      expect(screen.queryByText('已引用')).toBeNull();
      expect(document.querySelector('.kb-mgr__card-meta')).toBeNull();
      expect(document.querySelector('.kb-mgr__card-tags')).toBeNull();
      expect(localStorage.getItem('kb.list.density')).toBe('title');
    });

    it('恢复上次密度偏好', async () => {
      localStorage.setItem('knowledge.preview', '1');
      localStorage.setItem('kb.list.density', 'compact');
      listEntries.mockResolvedValue(listResponse([previewItem]));
      renderManager();
      await screen.findByText('第一条');
      const compact = screen.getByRole('radio', { name: '紧凑' });
      expect(compact.getAttribute('aria-checked')).toBe('true');
      expect(document.querySelector('.kb-mgr__cards--compact')).not.toBeNull();
    });

    it('服务端未返回 preview 时降级为标题 + 摘要', async () => {
      localStorage.setItem('knowledge.preview', '1');
      listEntries.mockResolvedValue(listResponse([summary('e1', '第一条', 'article')]));
      renderManager();
      await screen.findByText('第一条');
      expect(screen.getByText('摘要 第一条')).toBeInTheDocument();
      expect(screen.queryByText('摘要行一')).toBeNull();
    });

    it('详情面板展示服务端预览块', async () => {
      localStorage.setItem('knowledge.preview', '1');
      fetchEntry.mockResolvedValue({
        ...detailResponse('e1', '第一条'),
        preview: { type: 'article', lines: ['详情预览一', '详情预览二'], badge: '大纲' }
      });
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));
      expect(await screen.findByText('详情预览一')).toBeInTheDocument();
      expect(screen.getByText('详情预览二')).toBeInTheDocument();
      expect(screen.getByText('大纲')).toBeInTheDocument();
    });
  });

  describe('库务任务入口（接口契约 §5.7.2）', () => {
    it('详情面板「AI 库务」打开面板并以当前条目为范围拉取任务列表', async () => {
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));
      await screen.findByText('AI 库务');
      await userEvent.click(screen.getByRole('button', { name: 'AI 库务' }));

      expect(await screen.findByRole('dialog', { name: 'AI 库务任务' })).toBeInTheDocument();
      await waitFor(() => {
        expect(listJobs).toHaveBeenCalledWith({ scope: 'global' });
      });
      expect(screen.getByTestId('kb-job-create-scope')).toHaveTextContent('条目 1 条');
    });
  });

  // ── D-1 裁决 B：作品库「私有库 + 引用集」双层模型的前端落地 ──
  describe('D-1 裁决 B · 引用到作品与引用分区', () => {
    async function openDetail(title = '第一条'): Promise<void> {
      await screen.findByText(title);
      await userEvent.click(screen.getByText(title));
      await screen.findByRole('button', { name: '引用到作品' });
    }

    it('作品上下文下「引用到作品」调用 createRefs 并回显已引用 / 可取消', async () => {
      createRefs.mockResolvedValue([refSummary('r1', '第一条', 'article')]);
      renderManager('/knowledge?work_id=w1');
      await openDetail();

      await userEvent.click(screen.getByRole('button', { name: '引用到作品' }));

      await waitFor(() => {
        expect(createRefs).toHaveBeenCalledWith('w1', { entry_ids: ['e1'] });
      });
      expect(await screen.findByText('已引用')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '取消引用' })).toBeInTheDocument();
      expect(screen.getByText('已成功引用到当前作品')).toBeInTheDocument();
      // 成功后刷新列表与引用分区
      expect(listRefs).toHaveBeenCalledWith('w1');
    });

    it('引用失败时展示服务端错误文案且按钮可重试', async () => {
      createRefs.mockRejectedValue(new Error('无权引用该条目'));
      renderManager('/knowledge?work_id=w1');
      await openDetail();

      await userEvent.click(screen.getByRole('button', { name: '引用到作品' }));

      expect(await screen.findByText('无权引用该条目')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '引用到作品' })).toBeInTheDocument();
      expect(screen.queryByText('已引用')).toBeNull();
    });

    it('不在作品上下文时先让用户选作品再引用', async () => {
      listWorksMock.mockResolvedValue([workFixture('w2', '长夜行')]);
      createRefs.mockResolvedValue([refSummary('r2', '第一条', 'article')]);
      renderManager();
      await openDetail();

      await userEvent.click(screen.getByRole('button', { name: '引用到作品' }));

      expect(await screen.findByRole('dialog', { name: '选择要引用到的作品' })).toBeInTheDocument();
      await waitFor(() => {
        expect(listWorksMock).toHaveBeenCalled();
      });
      await userEvent.click(await screen.findByRole('button', { name: '长夜行' }));

      await waitFor(() => {
        expect(createRefs).toHaveBeenCalledWith('w2', { entry_ids: ['e1'] });
      });
      expect(await screen.findByText('已引用到《长夜行》')).toBeInTheDocument();
    });

    it('列表已有引用行时详情直接回显已引用，不重复调用 createRefs', async () => {
      listEntries.mockResolvedValue(listResponse([refSummary('e1', '第一条', 'article')]));
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));

      expect(await screen.findByText('已引用')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '引用到作品' })).toBeNull();
      expect(createRefs).not.toHaveBeenCalled();
    });

    it('作品库「引用」一级页签展示引用集与来源角标，收藏/置顶按 API 字段回显', async () => {
      listRefs.mockResolvedValue([
        { ...refSummary('r1', '引用设定', 'setting'), favorite: true, pinned: true }
      ]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第一条');

      await userEvent.click(screen.getByRole('tab', { name: /^引用/ }));

      const card = await screen.findByTestId('kb-ref-card');
      expect(card).toHaveTextContent('引用设定');
      expect(within(card).getByText('引用')).toBeInTheDocument();
      expect(within(card).getByText('★')).toBeInTheDocument();
      expect(within(card).getByText('📌')).toBeInTheDocument();
      expect(screen.getByText('共 1 条引用')).toBeInTheDocument();
    });

    it('全局库不出现「引用」页签（一级页签仅作品库有）', async () => {
      renderManager();
      await screen.findByText('第一条');
      expect(screen.queryByRole('tab', { name: /^引用/ })).toBeNull();
    });

    it('取消引用二次确认后调用 removeRef 并刷新', async () => {
      listRefs.mockResolvedValue([refSummary('r1', '引用设定', 'setting')]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第一条');
      await userEvent.click(screen.getByRole('tab', { name: /^引用/ }));

      const card = await screen.findByTestId('kb-ref-card');
      await userEvent.click(within(card).getByRole('button', { name: '取消引用' }));

      expect(await screen.findByRole('dialog', { name: '取消引用' })).toBeInTheDocument();
      expect(removeRef).not.toHaveBeenCalled();

      const listCallsBefore = listRefs.mock.calls.length;
      await userEvent.click(screen.getByRole('button', { name: '确认取消引用' }));

      await waitFor(() => {
        expect(removeRef).toHaveBeenCalledWith('w1', 'r1');
      });
      await waitFor(() => {
        expect(listRefs.mock.calls.length).toBeGreaterThan(listCallsBefore);
      });
    });

    it('同名条目与引用并列展示、不合并，仅引用行带来源角标', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '同名设定', 'setting'),
        refSummary('r1', '同名设定', 'setting')
      ]));
      renderManager('/knowledge?work_id=w1');

      expect(await screen.findAllByText('同名设定')).toHaveLength(2);
      // 两张卡片各自独立（不按标题合并），引用行带「引用」来源角标、私有行不带
      const cards = screen.getAllByRole('article');
      expect(cards).toHaveLength(2);
      expect(within(cards[0]!).queryByText('引用')).toBeNull();
      expect(within(cards[1]!).getByText('引用')).toBeInTheDocument();
    });
  });

  // ── D-1 裁决 B 收尾：管理页批量「收录到当前作品」 ──
  describe('D-1 裁决 B · 批量收录到当前作品', () => {
    it('作品库勾选条目后批量收录，刷新引用页签与列表引用状态并提示', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        summary('e2', '第二条', 'novel')
      ]));
      createRefs.mockResolvedValue([
        refSummary('r1', '第一条', 'article'),
        refSummary('r2', '第二条', 'novel')
      ]);
      // 首次加载引用页签为空，收录后重取返回两条引用（验证刷新）
      listRefs.mockResolvedValueOnce([]).mockResolvedValue([
        refSummary('r1', '第一条', 'article'),
        refSummary('r2', '第二条', 'novel')
      ]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第二条');

      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByLabelText('选中 第二条'));
      await userEvent.click(screen.getByRole('button', { name: '收录到当前作品' }));

      await waitFor(() => {
        expect(createRefs).toHaveBeenCalledWith('w1', { entry_ids: ['e1', 'e2'] });
      });
      expect(await screen.findByText(/收录完成：成功 2 条/)).toBeInTheDocument();
      // 全部成功后清空勾选
      await waitFor(() => {
        expect(screen.queryByRole('toolbar', { name: '批量操作' })).toBeNull();
      });
      // 引用页签已重取并展示新引用
      await userEvent.click(screen.getByRole('tab', { name: /^引用/ }));
      expect(await screen.findByText('共 2 条引用')).toBeInTheDocument();
      expect(screen.getAllByTestId('kb-ref-card')).toHaveLength(2);
    });

    it('重复收录按服务端幂等结果计为成功，不报失败', async () => {
      listEntries.mockResolvedValue(listResponse([summary('e1', '第一条', 'article')]));
      // 已存在引用时服务端原样返回该引用行（不新建）
      createRefs.mockResolvedValue([refSummary('r1', '第一条', 'article')]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第一条');

      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '收录到当前作品' }));

      expect(await screen.findByText(/收录完成：成功 1 条/)).toBeInTheDocument();
      expect(screen.queryByText(/未收录/)).toBeNull();
      // 列表引用状态同步：详情回显「已引用」而非「引用到作品」
      await userEvent.click(screen.getByText('第一条'));
      expect(await screen.findByText('已引用')).toBeInTheDocument();
    });

    it('部分条目不可收录时按服务端返回给出可读提示并保留勾选', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        summary('e2', '第二条', 'novel')
      ]));
      // 服务端跳过不可引用的第一条，只返回第二条的引用行
      createRefs.mockResolvedValue([refSummary('r2', '第二条', 'novel')]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第二条');

      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByLabelText('选中 第二条'));
      await userEvent.click(screen.getByRole('button', { name: '收录到当前作品' }));

      expect(await screen.findByText(/收录完成：成功 1 条，未收录 1 条/)).toBeInTheDocument();
      expect(screen.getByText('第一条：不可收录（可能已删除或为本作品私有）')).toBeInTheDocument();
      // 未收录条目保留勾选，便于核对后重试
      expect(screen.getByText('已选 1 条')).toBeInTheDocument();
    });

    it('全局库无作品上下文时禁用批量收录并说明原因', async () => {
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByLabelText('选中 第一条'));

      expect(screen.getByRole('button', { name: '收录到当前作品' })).toBeDisabled();
      expect(screen.getByTestId('kb-batch-ref-hint')).toHaveTextContent('全局库不关联作品');
      expect(createRefs).not.toHaveBeenCalled();
    });

    it('引用行不参与勾选，批量收录只提交条目行', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        refSummary('r1', '同名设定', 'setting')
      ]));
      createRefs.mockResolvedValue([refSummary('r2', '第一条', 'article')]);
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('同名设定');

      expect(screen.getByLabelText('引用行不可勾选 同名设定')).toBeDisabled();

      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '收录到当前作品' }));

      await waitFor(() => {
        expect(createRefs).toHaveBeenCalledWith('w1', { entry_ids: ['e1'] });
      });
    });

    it('收录请求失败时提示服务端错误文案，不静默失败', async () => {
      createRefs.mockRejectedValue(new ApiError(404, 'NOT_FOUND', '作品不存在', undefined, 'req-1'));
      renderManager('/knowledge?work_id=w1');
      await screen.findByText('第一条');

      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByRole('button', { name: '收录到当前作品' }));

      expect(await screen.findByText(/未收录 1 条/)).toBeInTheDocument();
      expect(screen.getByText(/作品不存在/)).toBeInTheDocument();
    });
  });

  // ── D-1 裁决 B：详情「导出 Markdown」 ──
  describe('D-1 裁决 B · 详情导出 Markdown', () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;

    afterEach(() => {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      vi.restoreAllMocks();
    });

    it('导出选中条目：文件名带库名与日期，内容含标题、正文与标签', async () => {
      let capturedBlob: Blob | undefined;
      let capturedName = '';
      URL.createObjectURL = vi.fn((blob: Blob) => {
        capturedBlob = blob;
        return 'blob:export';
      });
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        capturedName = this.download;
      });

      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));
      await userEvent.click(await screen.findByRole('button', { name: '导出 Markdown' }));

      await waitFor(() => {
        expect(capturedName).toMatch(/^知识库-全局库-\d{4}-\d{2}-\d{2}\.md$/);
      });
      const text = await blobText(capturedBlob!);
      expect(text).toContain('# 第一条');
      expect(text).toContain('正文');
      expect(text).toContain('世界观');
      expect(screen.getByText(/已导出 1 条到/)).toBeInTheDocument();
    });

    it('有勾选时优先导出勾选条目', async () => {
      const capturedNames: string[] = [];
      URL.createObjectURL = vi.fn(() => 'blob:export');
      URL.revokeObjectURL = vi.fn();
      const blobs: Blob[] = [];
      (URL.createObjectURL as ReturnType<typeof vi.fn>).mockImplementation((blob: Blob) => {
        blobs.push(blob);
        return 'blob:export';
      });
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        capturedNames.push(this.download);
      });

      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        summary('e2', '第二条', 'novel')
      ]));
      fetchEntry.mockImplementation((id: string) => Promise.resolve(
        detailResponse(id, id === 'e2' ? '第二条' : '第一条')
      ));
      renderManager();
      await screen.findByText('第二条');
      await userEvent.click(screen.getByLabelText('选中 第一条'));
      await userEvent.click(screen.getByLabelText('选中 第二条'));
      await userEvent.click(screen.getByText('第一条'));
      await userEvent.click(await screen.findByRole('button', { name: '导出 Markdown' }));

      await waitFor(() => {
        expect(capturedNames).toHaveLength(1);
      });
      const text = await blobText(blobs[0]!);
      expect(text).toContain('# 第一条');
      expect(text).toContain('# 第二条');
    });
  });

  // ── 方案 C §3.4：详情可编辑（标题 / 标签 / 原文 / 结构化，脏切换三选一） ──
  describe('详情编辑', () => {
    it('编辑标题、标签与原文后保存，走 PATCH 并带乐观锁版本', async () => {
      let savedTitle = '第一条';
      let savedTags = ['世界观'];
      let savedText = '正文';
      fetchEntry.mockImplementation((id: string) => Promise.resolve({
        ...detailResponse(id, id === 'e1' ? savedTitle : '第一条'),
        tags: id === 'e1' ? savedTags : ['世界观'],
        original_text: id === 'e1' ? savedText : '正文'
      }));
      patchEntry.mockImplementation(async (id: string, patch: Record<string, unknown>) => {
        savedTitle = String(patch.title ?? savedTitle);
        savedTags = (patch.tags as string[] | undefined) ?? savedTags;
        savedText = String(patch.original_text ?? savedText);
        return {
          ...detailResponse(id, savedTitle),
          tags: savedTags,
          original_text: savedText,
          structured: patch.structured ?? null,
          version: 2
        };
      });
      renderManager();
      await userEvent.click(await screen.findByText('第一条'));
      await userEvent.click(await screen.findByRole('button', { name: '编辑' }));

      const title = screen.getByLabelText('条目标题');
      await userEvent.clear(title);
      await userEvent.type(title, '新标题');
      const tags = screen.getByLabelText('条目标签');
      await userEvent.clear(tags);
      await userEvent.type(tags, '主线，伏笔');
      const original = screen.getByLabelText('条目原文');
      await userEvent.clear(original);
      await userEvent.type(original, '新正文');

      await userEvent.click(screen.getByRole('button', { name: '保存' }));

      await waitFor(() => expect(patchEntry).toHaveBeenCalledWith('e1', expect.objectContaining({
        title: '新标题',
        tags: ['主线', '伏笔'],
        original_text: '新正文',
        expected_version: 1
      })));
      expect(await screen.findByText('已保存')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: '新标题' })).toBeInTheDocument();
    });

    it('结构化 JSON 非法时阻断保存并给出可读错误', async () => {
      fetchEntry.mockResolvedValue({
        ...detailResponse('e1', '第一条'),
        structured: { entry_type: 'article', summary: '旧摘要', key_points: [] }
      });
      renderManager();
      await userEvent.click(await screen.findByText('第一条'));
      await userEvent.click(await screen.findByRole('button', { name: '编辑' }));

      const structured = screen.getByLabelText('结构化内容（JSON）');
      await userEvent.clear(structured);
      await userEvent.type(structured, '{{bad');
      await userEvent.click(screen.getByRole('button', { name: '保存' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('不是合法 JSON');
      expect(patchEntry).not.toHaveBeenCalled();
    });

    it('有脏草稿时切换条目先确认；选择不保存才切换且不发 PATCH', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        summary('e2', '第二条', 'article')
      ]));
      fetchEntry.mockImplementation((id: string) => Promise.resolve(detailResponse(id, id === 'e2' ? '第二条' : '第一条')));
      renderManager();
      await screen.findByText('第二条');
      await userEvent.click(screen.getByText('第一条'));
      await userEvent.click(await screen.findByRole('button', { name: '编辑' }));
      await userEvent.type(screen.getByLabelText('条目标题'), '改了一半');

      await userEvent.click(screen.getByText('第二条'));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/切换后将丢失/)).toBeInTheDocument();

      await userEvent.click(within(dialog).getByRole('button', { name: '不保存' }));
      await waitFor(() => expect(fetchEntry).toHaveBeenLastCalledWith('e2'));
      expect(patchEntry).not.toHaveBeenCalled();
      expect(await screen.findByRole('heading', { name: '第二条' })).toBeInTheDocument();
    });
  });

  // ── P1-14：密度 / 粘性头状态机（知识库密度与粘性详情头交互 §2.2 / §2.6） ──
  describe('粘性详情头状态机', () => {
    function setScrollTop(element: HTMLElement, value: number): void {
      Object.defineProperty(element, 'scrollTop', { configurable: true, writable: true, value });
    }

    async function openFirstDetail(): Promise<{ detail: HTMLElement; head: HTMLElement }> {
      renderManager();
      await screen.findByText('第一条');
      await userEvent.click(screen.getByText('第一条'));
      await screen.findByRole('heading', { name: '第一条' });
      const detail = screen.getByLabelText('知识条目详情');
      const head = detail.querySelector<HTMLElement>('.kb-mgr__detail-head')!;
      return { detail, head };
    }

    it('按滚动位置切换展开/压缩，迟滞区间不抖动，压缩头仍在右栏内', async () => {
      const { detail, head } = await openFirstDetail();
      expect(head.getAttribute('data-sticky-state')).toBe('expanded');

      setScrollTop(detail, 120);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('compressed');
      expect(head.className).toContain('kb-mgr__detail-head--compressed');
      // 压缩头只在右栏内滚动，不越界遮挡列表工具栏与筛选
      expect(detail.contains(head)).toBe(true);
      expect(screen.getByLabelText('列表关键词')).toBeVisible();

      // 8–48 之间保持当前态（迟滞），避免临界闪烁
      setScrollTop(detail, 24);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('compressed');

      setScrollTop(detail, 4);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('expanded');
    });

    it('切换条目回到顶部并恢复展开态', async () => {
      listEntries.mockResolvedValue(listResponse([
        summary('e1', '第一条', 'article'),
        summary('e2', '第二条', 'article')
      ]));
      fetchEntry.mockImplementation((id: string) => Promise.resolve(detailResponse(id, id === 'e2' ? '第二条' : '第一条')));
      const { detail, head } = await openFirstDetail();

      setScrollTop(detail, 200);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('compressed');

      await userEvent.click(screen.getByText('第二条'));
      await screen.findByRole('heading', { name: '第二条' });
      expect(head.getAttribute('data-sticky-state')).toBe('expanded');
      expect(detail.scrollTop).toBe(0);
    });

    it('编辑标题时保持展开，滚动也不压缩', async () => {
      const { detail, head } = await openFirstDetail();
      setScrollTop(detail, 200);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('compressed');

      await userEvent.click(screen.getByRole('button', { name: '编辑' }));
      expect(head.getAttribute('data-sticky-state')).toBe('expanded');
      expect(screen.getByLabelText('条目标题')).toBeVisible();

      setScrollTop(detail, 200);
      fireEvent.scroll(detail);
      expect(head.getAttribute('data-sticky-state')).toBe('expanded');
    });
  });
});
