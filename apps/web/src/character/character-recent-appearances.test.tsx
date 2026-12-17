import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CharacterRecentAppearances } from './character-recent-appearances';

const WORK = '11111111-1111-4111-8111-111111111111';
const CHARACTER = '22222222-2222-4222-8222-222222222222';
const CHAPTER = '33333333-3333-4333-8333-333333333333';

describe('W20 最近出场', () => {
  it('按章序列出出场章与来源，点击可跳转', async () => {
    const onOpenChapter = vi.fn();
    const client = {
      recent: vi.fn().mockResolvedValue({
        character_id: CHARACTER,
        items: [{
          chapter_id: CHAPTER, chapter_title: '第三章', chapter_position: 2,
          source: 'anchor', seen_at: '2026-12-17T00:00:00.000Z'
        }]
      })
    };
    render(
      <CharacterRecentAppearances workId={WORK} characterId={CHARACTER} onOpenChapter={onOpenChapter} client={client} />
    );
    await waitFor(() => expect(screen.getByText('第三章')).toBeTruthy());
    expect(client.recent).toHaveBeenCalledWith(WORK, CHARACTER);
    expect(screen.getByText('锚点')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '第三章' }));
    expect(onOpenChapter).toHaveBeenCalledWith(CHAPTER, CHARACTER);
  });

  it('无记录时给空态，失败时给提示', async () => {
    const empty = { recent: vi.fn().mockResolvedValue({ character_id: CHARACTER, items: [] }) };
    const { unmount } = render(
      <CharacterRecentAppearances workId={WORK} characterId={CHARACTER} client={empty} />
    );
    await waitFor(() => expect(screen.getByText('还没有出场记录')).toBeTruthy());
    unmount();

    const failing = { recent: () => Promise.reject(new Error('x')) };
    render(<CharacterRecentAppearances workId={WORK} characterId={CHARACTER} client={failing} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('最近出场暂不可用'));
  });
});
