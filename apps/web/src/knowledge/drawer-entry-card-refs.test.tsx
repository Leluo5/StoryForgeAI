// ============================================================================
// M3c-5 T13 · 抽屉引用展示（02 §6.4 / D18）
// 覆盖：紧凑卡片在 knowledge-refs 开关开启且 ref_work_count > 1 时显示「另有 N-1 处」；
//       简易详情 meta 行显示「被 N 个作品引用」；开关关闭时均不渲染（行为与改造前一致）。
// ============================================================================

import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { KnowledgeEntryDetail, KnowledgeEntrySummary } from '@storyforge/contracts';
import { DrawerEntryCard } from './drawer-entry-card';
import { DrawerEntryPreview } from './drawer-entry-preview';

const entry = (overrides: Partial<KnowledgeEntrySummary> = {}): KnowledgeEntrySummary => ({
  kind: 'entry',
  id: 'e1',
  entry_type: 'article',
  title: '第一条',
  excerpt: '摘要',
  tags: ['世界观'],
  structure_status: 'ready',
  type_source: 'manual',
  favorite: false,
  pinned: false,
  created_at: '2026-11-24T00:00:00.000Z',
  updated_at: '2026-11-24T00:00:00.000Z',
  ...overrides
});

const detail = (overrides: Partial<KnowledgeEntryDetail> = {}): KnowledgeEntryDetail => ({
  ...entry(overrides),
  kind: 'entry',
  original_text: '正文第一行\n正文第二行',
  structure_status: 'ready',
  structured: null,
  outline: null,
  version: 1,
  content_hash: 'h',
  ref_status: 'active'
});

function renderCard(item: KnowledgeEntrySummary): void {
  render(
    <DrawerEntryCard entry={item} current={false} referenced={false}
      onSelect={() => {}} onReference={() => {}} />
  );
}

function renderPreview(item: KnowledgeEntryDetail): void {
  render(
    <DrawerEntryPreview detail={item} loading={false} error={null} canReference
      referencing={false} onClose={() => {}} onReference={() => {}}
      onOpenFull={() => {}} onEdit={() => {}} />
  );
}

describe('M3c-5 T13 · 抽屉引用展示（knowledge-refs 开关）', () => {
  beforeEach(() => {
    window.localStorage.removeItem('knowledge-refs');
  });

  it('卡片：开关开启且 ref_work_count > 1 时显示「另有 N-1 处」', () => {
    window.localStorage.setItem('knowledge-refs', '1');
    renderCard(entry({ ref_work_count: 3 }));
    expect(screen.getByText('另有 2 处')).toHaveClass('kb-drawer__card-refs');
  });

  it('卡片：开关关闭或引用计数 ≤1 时不渲染提示', () => {
    window.localStorage.setItem('knowledge-refs', '1');
    renderCard(entry({ ref_work_count: 1 }));
    expect(screen.queryByText(/另有/)).toBeNull();
  });

  it('卡片：开关关闭时即使计数为 3 也不渲染提示（D18）', () => {
    renderCard(entry({ ref_work_count: 3 }));
    expect(screen.queryByText(/另有/)).toBeNull();
  });

  it('详情：开关开启时 meta 行显示「被 N 个作品引用」', () => {
    window.localStorage.setItem('knowledge-refs', '1');
    renderPreview(detail({ ref_work_count: 2 }));
    expect(screen.getByText('被 2 个作品引用')).toBeInTheDocument();
  });

  it('详情：开关关闭或未引用时不显示引用计数', () => {
    window.localStorage.setItem('knowledge-refs', '1');
    renderPreview(detail());
    expect(screen.queryByText(/个作品引用/)).toBeNull();
  });
});
