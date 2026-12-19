import { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { KnowledgeDrawer, type KnowledgeDrawerHandle } from './knowledge-drawer';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

const listEntries = vi.fn() as Mock;
const listTags = vi.fn() as Mock;
const fetchEntry = vi.fn() as Mock;
const createRefs = vi.fn() as Mock;

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listEntries: (...args: unknown[]) => listEntries(...args),
    listTags: (...args: unknown[]) => listTags(...args),
    fetchEntry: (...args: unknown[]) => fetchEntry(...args),
    createRefs: (...args: unknown[]) => createRefs(...args)
  }
}));

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function openDrawer() {
  const ref = createRef<KnowledgeDrawerHandle>();
  render(
    <FeatureSettingsProvider>
      <MemoryRouter>
        <KnowledgeDrawer ref={ref} workId="w1" />
      </MemoryRouter>
    </FeatureSettingsProvider>
  );
  ref.current!.open();
}

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  listEntries.mockResolvedValue({ items: [], next_cursor: null, total: 0 });
  listTags.mockResolvedValue([]);
  window.localStorage.clear();
});

describe('知识抽屉设置接入（W28 T06）', () => {
  it('没有本机拖拽记忆时使用设置面板的默认宽度', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.knowledge_drawer_default_width': 400 })
    );
    openDrawer();

    await waitFor(() => expect(screen.getByRole('dialog')).toHaveStyle({ width: '400px' }));
  });

  it('搜索防抖时长来自 interface.knowledge_search_debounce_ms', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.knowledge_search_debounce_ms': 600 })
    );
    openDrawer();
    await waitFor(() => expect(listEntries).toHaveBeenCalled());

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索知识条目' }), { target: { value: '世界' } });
    await waitFor(() => {
      expect(listEntries).toHaveBeenCalledWith(expect.objectContaining({ keyword: '世界' }));
    }, { timeout: 2000 });
  });
});

describe('知识抽屉列表条数接入（W28 P1）', () => {
  it('没有覆盖时按注册表默认 50 条请求（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    openDrawer();

    await waitFor(() => expect(listEntries).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 })));
  });

  it('作者覆盖 interface.knowledge_list_limit 后按覆盖值请求', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.knowledge_list_limit': 20 })
    );
    openDrawer();

    await waitFor(() => expect(listEntries).toHaveBeenCalledWith(expect.objectContaining({ limit: 20 })));
  });
});
