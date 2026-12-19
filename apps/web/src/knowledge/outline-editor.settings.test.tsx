import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeEntryOutline } from '@storyforge/contracts';
import { OutlineEditor } from './outline-editor';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：大纲摘要上限读运行时生效值（writing.outline_summary_max）

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const outline: KnowledgeEntryOutline = {
  chapters: [{ title: '第一章', summary: '开篇' }],
  plot_nodes: [],
  character_relations: [],
  story_lines: []
};

function renderEditor(): void {
  render(
    <FeatureSettingsProvider>
      <OutlineEditor outline={outline} version={1} />
    </FeatureSettingsProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('大纲摘要上限接入（W28 P1）', () => {
  it('没有覆盖时仍用注册表默认 20000 字（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    renderEditor();

    expect(await screen.findByLabelText('章节 1 摘要')).toHaveAttribute('maxLength', '20000');
  });

  it('作者覆盖 writing.outline_summary_max 后按覆盖值限制', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.outline_summary_max': 5000 })
    );
    renderEditor();

    await waitFor(() => expect(screen.getByLabelText('章节 1 摘要')).toHaveAttribute('maxLength', '5000'));
  });
});
