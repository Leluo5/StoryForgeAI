import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntryCreate } from './entry-create';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：知识录入正文上限读运行时生效值（writing.entry_text_max）

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    createEntry: vi.fn(),
    detectType: vi.fn()
  }
}));

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function renderForm(): void {
  render(
    <FeatureSettingsProvider>
      <EntryCreate scope="global" />
    </FeatureSettingsProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('知识录入正文字数上限接入（W28 P1）', () => {
  it('没有覆盖时仍用注册表默认 20000 字（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    renderForm();

    expect(await screen.findByText('0 / 20,000 字')).toBeVisible();
    expect(screen.getByLabelText('正文')).toHaveAttribute('maxLength', '20000');
  });

  it('作者覆盖 writing.entry_text_max 后上限与计数器同步收紧', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.entry_text_max': 1000 })
    );
    renderForm();

    await waitFor(() => expect(screen.getByText('0 / 1,000 字')).toBeVisible());
    expect(screen.getByLabelText('正文')).toHaveAttribute('maxLength', '1000');
  });
});
