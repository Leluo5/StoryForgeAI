import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Character } from '@storyforge/contracts';
import { CharacterHoverCard } from './character-hover-card';

const character: Character = {
  id: 'c1', work_id: 'w', name: '林墨', aliases: ['墨哥'], identity: '客栈伙计',
  age: null, gender: null, personality: '', experience: '', country_region: null, faith: null,
  faction: '青帮', race: null, occupation: null, age_band: null, attributes: {},
  avatar_asset_id: null, status: 'active', merged_into_id: null, archived_at: null,
  origin: 'manual', version: 1, created_at: '', updated_at: ''
} as Character;

describe('CharacterHoverCard (W3 6c)', () => {
  it('shows name, aliases, identity, faction and status', () => {
    render(
      <CharacterHoverCard workId="w" character={character} rect={{ left: 10, top: 10, bottom: 30 }}
        pinned={false} onPin={vi.fn()} onClose={vi.fn()} onOpen={vi.fn()} />
    );
    expect(screen.getByRole('dialog', { name: '角色 林墨' })).toBeInTheDocument();
    expect(screen.getByText('别名：墨哥')).toBeInTheDocument();
    expect(screen.getByText('客栈伙计')).toBeInTheDocument();
    expect(screen.getByText('青帮')).toBeInTheDocument();
    expect(screen.getByText('活跃')).toBeInTheDocument();
  });

  it('opens the profile, pins and closes', async () => {
    const onOpen = vi.fn();
    const onPin = vi.fn();
    const onClose = vi.fn();
    render(
      <CharacterHoverCard workId="w" character={character} rect={{ left: 10, top: 10, bottom: 30 }}
        pinned={false} onPin={onPin} onClose={onClose} onOpen={onOpen} />
    );
    await userEvent.click(screen.getByRole('button', { name: '打开档案' }));
    await userEvent.click(screen.getByRole('button', { name: '固定' }));
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onOpen).toHaveBeenCalled();
    expect(onPin).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
