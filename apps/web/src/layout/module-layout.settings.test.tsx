import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModuleLayout } from './module-layout';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function renderLayout() {
  return render(
    <FeatureSettingsProvider>
      <MemoryRouter initialEntries={['/works']}>
        <Routes>
          <Route element={<ModuleLayout />}>
            <Route path="/works" element={<div>模块内容</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </FeatureSettingsProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ModuleLayout 侧栏默认展开（W28 T06）', () => {
  it('设置为展开时，加载完成后侧栏默认展开', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.sidebar_default_expanded': true })
    );
    renderLayout();

    await waitFor(() => {
      expect(screen.getByRole('complementary', { name: '功能导航' })).toHaveAttribute('aria-expanded', 'true');
    });
  });

  it('设置为关闭时保持收起', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    renderLayout();

    await waitFor(() => expect(getFeatureSettings).toHaveBeenCalled());
    expect(screen.getByRole('complementary', { name: '功能导航' })).toHaveAttribute('aria-expanded', 'false');
  });
});
