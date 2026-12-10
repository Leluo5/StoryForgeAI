import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  CharacterCard,
  CharacterCardPreviewResponse
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import { CharacterProfileCardPanel } from './character-profile-card-panel';

const workId = '11111111-1111-4111-8111-111111111111';
const characterId = '22222222-2222-4222-8222-222222222222';

function makeCard(overrides: Partial<CharacterCard> = {}): CharacterCard {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    character_id: characterId,
    variant: 'normal',
    card_version: 'v3',
    content: '林墨，雪夜拔剑的剑客，性格冷峻，师承云岚剑派。',
    length: 28,
    meta: {
      fields_used: ['name', 'personality', 'origin'],
      truncated_fields: [],
      template_version: 't1',
      relation_ids: []
    },
    profile_source: { mode: 'linked', source_character_id: null, source_title: '角色档案 · 卷一', source_version: null, has_overrides: false, stale: false, truncated_fields: [] },
    fallback: false,
    generated_at: '2026-12-01T00:00:00.000Z',
    ...overrides
  };
}

function makePreview(card: CharacterCard): CharacterCardPreviewResponse {
  return { preview: true, card };
}

function makeClient(overrides: Partial<CharacterClient> = {}): CharacterClient {
  return {
    previewProfileCard: vi.fn().mockResolvedValue(makePreview(makeCard())),
    rebuildProfileCard: vi.fn().mockResolvedValue(makeCard({ card_version: 'v4' })),
    ...overrides
  } as CharacterClient;
}

describe('CharacterProfileCardPanel', () => {
  it('挂载时调用 previewProfileCard 并渲染卡片正文与版本', async () => {
    const client = makeClient();
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    expect(screen.getByText('人设压缩卡')).toBeInTheDocument();
    await waitFor(() => {
      expect(client.previewProfileCard).toHaveBeenCalledWith(workId, characterId, undefined);
    });
    expect(screen.getByText(/林墨，雪夜拔剑的剑客/)).toBeInTheDocument();
    expect(screen.getByText(/v3/)).toBeInTheDocument();
  });

  it('来源徽标：linked 且非 stale 显示来源标题', async () => {
    const client = makeClient();
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/来源：角色档案 · 卷一/)).toBeInTheDocument());
  });

  it('来源徽标：linked 且 stale 显示已失效提示', async () => {
    const card = makeCard({
      profile_source: { mode: 'linked', source_character_id: null, source_title: '旧档案', source_version: null, has_overrides: false, stale: true, truncated_fields: [] }
    });
    const client = makeClient({ previewProfileCard: vi.fn().mockResolvedValue(makePreview(card)) });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/来源已失效/)).toBeInTheDocument());
  });

  it('来源徽标：detached 显示本地档案', async () => {
    const card = makeCard({
      profile_source: { mode: 'detached', source_character_id: null, source_title: null, source_version: null, has_overrides: false, stale: false, truncated_fields: [] }
    });
    const client = makeClient({ previewProfileCard: vi.fn().mockResolvedValue(makePreview(card)) });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/本地档案/)).toBeInTheDocument());
  });

  it('截断提示：meta.truncated_fields 非空时展示字段名', async () => {
    const card = makeCard({
      meta: { fields_used: ['name'], truncated_fields: ['backstory', 'weapon'], template_version: 't1', relation_ids: [] }
    });
    const client = makeClient({ previewProfileCard: vi.fn().mockResolvedValue(makePreview(card)) });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/已截断：backstory、weapon/)).toBeInTheDocument());
  });

  it('fallback 卡片提示未持久化', async () => {
    const card = makeCard({ fallback: true, id: '' });
    const client = makeClient({ previewProfileCard: vi.fn().mockResolvedValue(makePreview(card)) });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/兜底卡片，未持久化/)).toBeInTheDocument());
  });

  it('重建按钮：调用 rebuildProfileCard 并展示重建结果', async () => {
    const rebuilt = makeCard({ card_version: 'v4' });
    const previewMock = vi.fn().mockResolvedValue(makePreview(makeCard({ card_version: 'v3' })));
    const rebuildMock = vi.fn().mockResolvedValue(rebuilt);
    const client = makeClient({ previewProfileCard: previewMock, rebuildProfileCard: rebuildMock });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/v3/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /重建卡片/ }));

    await waitFor(() => {
      expect(rebuildMock).toHaveBeenCalledWith(workId, characterId, undefined);
      expect(screen.getByText(/v4/)).toBeInTheDocument();
    });
  });

  it('503 开关关闭时显示降级提示且不报错', async () => {
    const client = makeClient({
      previewProfileCard: vi.fn().mockRejectedValue(new ApiError(503, 'CHARACTER_PROFILE_CARD_DISABLED', '人设压缩卡未启用', {}, 'req-1'))
    });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/人设压缩卡未启用/)).toBeInTheDocument());
  });

  it('普通错误显示错误信息', async () => {
    const client = makeClient({
      previewProfileCard: vi.fn().mockRejectedValue(new ApiError(404, 'NOT_FOUND', '角色卡片不存在', {}, 'req-2'))
    });
    render(<CharacterProfileCardPanel workId={workId} characterId={characterId} client={client} />);

    await waitFor(() => expect(screen.getByText(/角色卡片不存在/)).toBeInTheDocument());
  });
});
