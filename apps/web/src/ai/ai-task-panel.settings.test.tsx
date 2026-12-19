import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTaskPanel } from './ai-task-panel';
import { listAiTasks, subscribeTaskEvents } from './ai-client';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：AI 任务面板每页条数读运行时生效值（interface.ai_task_page_size）

vi.mock('./ai-client', () => ({
  createAiTask: vi.fn(),
  listAiTasks: vi.fn(),
  cancelAiTask: vi.fn(),
  retryAiTask: vi.fn(),
  subscribeTaskEvents: vi.fn()
}));

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const workId = crypto.randomUUID();
const chapterId = crypto.randomUUID();

function renderPanel(): void {
  render(
    <FeatureSettingsProvider>
      <AiTaskPanel workId={workId} chapterId={chapterId} />
    </FeatureSettingsProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listAiTasks).mockResolvedValue({ tasks: [], total: 0, page: 1, page_size: 50 });
  vi.mocked(subscribeTaskEvents).mockReturnValue({ close: vi.fn(), getState: vi.fn().mockReturnValue('open') } as never);
});

describe('AI 任务面板每页条数接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 50 条请求（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    renderPanel();

    await waitFor(() =>
      expect(listAiTasks).toHaveBeenCalledWith(workId, chapterId, { page: 1, page_size: 50 })
    );
  });

  it('作者覆盖 interface.ai_task_page_size 后按覆盖值请求', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.ai_task_page_size': 20 })
    );
    renderPanel();

    await waitFor(() =>
      expect(listAiTasks).toHaveBeenCalledWith(workId, chapterId, { page: 1, page_size: 20 })
    );
  });
});
