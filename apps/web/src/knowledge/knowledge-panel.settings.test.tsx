import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgePanel } from './knowledge-panel';
import { searchEntries } from './knowledge-client';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

vi.mock('./knowledge-client', () => ({
  createEntryPreview: vi.fn(),
  commitEntry: vi.fn(),
  searchEntries: vi.fn(),
  getEntry: vi.fn(),
  updateEntry: vi.fn(),
  deleteEntry: vi.fn(),
  linkEntry: vi.fn(),
  extractOutline: vi.fn(),
  exportMarkdown: vi.fn(),
  importPreview: vi.fn(),
  importMarkdown: vi.fn(),
  validateMarkdown: vi.fn()
}));

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(searchEntries).mockResolvedValue({ total: 0, items: [] } as never);
});

describe('知识检索每页条数（W28 T06）', () => {
  it('检索请求使用设置面板的 writing.knowledge_page_size', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.knowledge_page_size': 50 })
    );
    render(<FeatureSettingsProvider><KnowledgePanel /></FeatureSettingsProvider>);

    fireEvent.click(screen.getByRole('tab', { name: '检索' }));
    await waitFor(() => {
      expect(searchEntries).toHaveBeenCalledWith(expect.objectContaining({ page_size: 50 }));
    });
  });

  it('设置加载完成前按默认 20 条发起检索', async () => {
    vi.mocked(getFeatureSettings).mockReturnValue(new Promise(() => undefined));
    render(<FeatureSettingsProvider><KnowledgePanel /></FeatureSettingsProvider>);

    fireEvent.click(screen.getByRole('tab', { name: '检索' }));
    await waitFor(() => {
      expect(searchEntries).toHaveBeenCalledWith(expect.objectContaining({ page_size: 20 }));
    });
  });
});
