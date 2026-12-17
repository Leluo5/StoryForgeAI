import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { Fragment, Slice } from 'prosemirror-model';
import { ReplaceStep } from 'prosemirror-transform';
import { applyOperations, canonicalizeContent, createEmptyDocument, schema } from '@storyforge/editor-schema';
import type { Chapter, SaveChangeRequest } from '@storyforge/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WalStore } from '../persistence/wal';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';
import { useChapterWriter, type WriterLease } from './use-chapter-writer';

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const insert = new ReplaceStep(1, 1, new Slice(Fragment.from(schema.text('你')), 0, 0)).toJSON();
const document = applyOperations(createEmptyDocument(), [insert]).toJSON();
const digest = (value: unknown) => createHash('sha256').update(canonicalizeContent(value)).digest('hex');

function options(save: (input: SaveChangeRequest) => Promise<{ change_id: string; server_version: number; content_hash: string }>) {
  const workId = crypto.randomUUID();
  const chapterId = crypto.randomUUID();
  const chapter: Chapter = {
    id: chapterId, work_id: workId, volume_id: crypto.randomUUID(), title: '第一章', position: 0,
    version: 0, content_hash: digest(createEmptyDocument()), document: createEmptyDocument()
  };
  const lease: WriterLease = {
    start: vi.fn().mockResolvedValue(true),
    takeover: vi.fn().mockResolvedValue(true),
    stop: vi.fn().mockResolvedValue(undefined),
    canWrite: () => true
  };
  return {
    chapter, workId, chapterId, clientId: crypto.randomUUID(), store: new WalStore(), lease,
    loadChapter: vi.fn().mockResolvedValue(chapter),
    saveChange: vi.fn().mockImplementation((_workId: string, _chapterId: string, input: SaveChangeRequest) => save(input))
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('自动保存延迟设置接入（W28 T06）', () => {
  it('停止输入后按 writing.autosave_delay_ms 的延迟触发同步', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'writing.autosave_delay_ms': 1200 })
    );
    const config = options(async (input) => ({
      change_id: input.change_id, server_version: 1, content_hash: digest(document)
    }));
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <FeatureSettingsProvider>{children}</FeatureSettingsProvider>
    );
    const { result } = renderHook(() => useChapterWriter(config), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('synced'));
    // 等设置上下文完成一次提交，确保读取到 1200ms 而非首屏默认 300ms
    await waitFor(() => expect(getFeatureSettings).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    await act(() => result.current.append([insert], document));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(config.saveChange).not.toHaveBeenCalled();

    await waitFor(() => expect(config.saveChange).toHaveBeenCalledTimes(1), { timeout: 3000 });
    // 等保存链路回到 synced，避免测试环境拆除后仍有 setStatus 的异步回调（全量并行时偶发）
    await waitFor(() => expect(result.current.status).toBe('synced'), { timeout: 3000 });
  });
});
