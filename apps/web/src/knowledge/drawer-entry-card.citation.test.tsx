import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { KnowledgeEntrySummary } from '@storyforge/contracts';
import { describe, expect, it, vi } from 'vitest';
import { DrawerEntryCard } from './drawer-entry-card';

const ENTRY = {
  kind: 'entry',
  id: 'e1',
  entry_type: 'article',
  title: '世界观速记',
  excerpt: '一段摘要',
  tags: [],
  structure_status: 'ready',
  favorite: false,
  pinned: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z'
} as unknown as KnowledgeEntrySummary;

describe('DrawerEntryCard · M-Ed-6 正文引用入口', () => {
  it('keeps the original reference button when no citation target is provided', async () => {
    const onReference = vi.fn();
    render(<DrawerEntryCard entry={ENTRY} current={false} referenced={false}
      onSelect={vi.fn()} onReference={onReference} />);
    await userEvent.click(screen.getByRole('button', { name: '引用' }));
    expect(onReference).toHaveBeenCalledWith('e1');
    expect(screen.queryByRole('button', { name: '引用到当前段落' })).toBeNull();
  });

  it('creates a body citation instead of a work reference when a target is provided', async () => {
    const onReference = vi.fn();
    const onCitation = vi.fn();
    render(<DrawerEntryCard entry={ENTRY} current={false} referenced={false}
      onSelect={vi.fn()} onReference={onReference} onCitation={onCitation} citing />);
    const button = screen.getByRole('button', { name: '引用到当前段落' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '引用到当前段落');
  });

  it('invokes the citation callback and never the work reference callback', async () => {
    const onReference = vi.fn();
    const onCitation = vi.fn();
    render(<DrawerEntryCard entry={ENTRY} current={false} referenced={false}
      onSelect={vi.fn()} onReference={onReference} onCitation={onCitation} />);
    await userEvent.click(screen.getByRole('button', { name: '引用到当前段落' }));
    expect(onCitation).toHaveBeenCalledWith('e1');
    expect(onReference).not.toHaveBeenCalled();
  });
});
