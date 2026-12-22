import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CharacterToolbar } from './character-toolbar';
import type { CharacterClient } from './character-client';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：角色包导入体积上限读运行时生效值（character.import_max_mb）

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const JOB_ID = '33333333-3333-4333-8333-333333333333';

const emptyFilters = {
  country_region: 'all',
  faith: 'all',
  faction: 'all',
  race: 'all',
  occupation: 'all',
  age_band: 'all'
} as const;

const dimensionOptions = {
  country_region: [],
  faith: [],
  faction: [],
  race: [],
  occupation: [],
  age_band: []
};

const importPayload = {
  schema_version: 1,
  work: { id: WORK_ID, title: '测试作品' },
  characters: [],
  relation_types: [],
  relations: [],
  growth_events: [],
  views: []
};

function makeClient(): CharacterClient {
  return {
    previewImport: vi.fn(async () => ({
      preview_job_id: JOB_ID,
      summary: { characters: 0, relations: 0, growth_events: 0, views: 0, conflicts: 0 },
      conflicts: []
    })),
    exportFile: vi.fn(),
    commitImport: vi.fn()
  } as unknown as CharacterClient;
}

function renderToolbar(client: CharacterClient): void {
  render(
    <FeatureSettingsProvider>
      <CharacterToolbar
        view="canvas"
        onView={() => {}}
        workId={WORK_ID}
        client={client}
        zoom={1}
        onZoomIn={() => {}}
        onZoomOut={() => {}}
        onFit={() => {}}
        onReset={() => {}}
        keyword=""
        onKeyword={() => {}}
        filters={emptyFilters}
        dimensionOptions={dimensionOptions}
        onDimensionChange={() => {}}
        tagOptions={[]}
        onTagAdd={() => {}}
        onTagRemove={() => {}}
        onTagModeChange={() => {}}
        onProtectNeighborsChange={() => {}}
        onClearTags={() => {}}
        resultCount={0}
        busy={false}
        onOpenMapAi={() => {}}
        viewControls={{
          views: [
            { id: WORK_ID, work_id: WORK_ID, name: '默认视图', is_default: true, filters: {}, version: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
          ],
          viewId: WORK_ID,
          memberCount: 0,
          busy: false,
          onSwitch: () => {},
          onOpenManager: () => {}
        }}
      />
    </FeatureSettingsProvider>
  );
}

function jsonFile(sizeBytes: number): File {
  const file = new File([JSON.stringify(importPayload)], 'characters.json', { type: 'application/json' });
  Object.defineProperty(file, 'size', { value: sizeBytes });
  Object.defineProperty(file, 'text', { value: async () => JSON.stringify(importPayload) });
  return file;
}

async function upload(client: CharacterClient, sizeBytes: number): Promise<void> {
  renderToolbar(client);
  await waitFor(() => expect(screen.getByLabelText('导入角色')).toBeEnabled());
  await userEvent.upload(screen.getByLabelText('导入角色'), jsonFile(sizeBytes));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('角色工具栏设置接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 5 MB 校验（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    const client = makeClient();

    await upload(client, 6 * 1024 * 1024);

    expect(await screen.findByRole('alert')).toHaveTextContent('导入文件超过 5 MB 上限');
    expect(client.previewImport).not.toHaveBeenCalled();
  });

  it('作者覆盖 character.import_max_mb 后按覆盖值校验', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'character.import_max_mb': 10 })
    );
    const client = makeClient();

    // 6 MB 在默认值下会被拒，覆盖到 10 MB 后应通过本地校验进入预览
    await upload(client, 6 * 1024 * 1024);

    await waitFor(() => expect(client.previewImport).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('导入文件超过 5 MB 上限')).not.toBeInTheDocument();
  });

  it('覆盖值小于原常量时收紧校验', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'character.import_max_mb': 2 })
    );
    const client = makeClient();

    await upload(client, 3 * 1024 * 1024);

    expect(await screen.findByRole('alert')).toHaveTextContent('导入文件超过 2 MB 上限');
    expect(client.previewImport).not.toHaveBeenCalled();
  });
});
