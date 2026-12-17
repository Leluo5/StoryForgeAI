import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeSummaryPanel } from './knowledge-summary-panel';

const WORK = '11111111-1111-4111-8111-111111111111';

describe('W20 知识面板', () => {
  it('展示作品与全库摘要，编辑入口回抽屉', async () => {
    const onOpenDrawer = vi.fn();
    const fetchSummary = vi.fn().mockResolvedValue({
      global: { entries: 12, trash: 1, references: 3 },
      work: { entries: 4, trash: 0, references: 2 }
    });
    render(<KnowledgeSummaryPanel workId={WORK} onOpenDrawer={onOpenDrawer} fetchSummary={fetchSummary} />);
    await waitFor(() => expect(screen.getByText('本作品条目')).toBeTruthy());
    expect(fetchSummary).toHaveBeenCalledWith({ work_id: WORK });
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '打开知识库' }));
    expect(onOpenDrawer).toHaveBeenCalled();
  });

  it('摘要失败时只提示，不阻塞面板', async () => {
    render(
      <KnowledgeSummaryPanel workId={WORK} onOpenDrawer={() => {}} fetchSummary={() => Promise.reject(new Error('x'))} />
    );
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('知识摘要暂不可用'));
  });
});
