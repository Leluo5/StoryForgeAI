import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../revision/revision-panel', () => ({ RevisionPanel: () => <div>修订面板</div> }));
vi.mock('../revision/version-panel', () => ({ VersionPanel: () => <div>版本面板</div> }));
vi.mock('../revision/comment-panel', () => ({ CommentPanel: () => <div>评论面板</div> }));
vi.mock('../revision/todo-panel', () => ({ TodoPanel: () => <div>待办面板</div> }));
vi.mock('../revision/audit-panel', () => ({ AuditPanel: () => <div>审计面板</div> }));

import { PendingPanel } from './pending-panel';

const WORK = '11111111-1111-4111-8111-111111111111';
const CHAPTER = '22222222-2222-4222-8222-222222222222';

describe('W20 待处理面板', () => {
  it('五个分组都渲染，并显示本章与全书计数', () => {
    render(
      <PendingPanel
        workId={WORK}
        chapterId={CHAPTER}
        counts={{
          revisions: 1, todos: 2, comments: 3, total: 6,
          workRevisions: 4, workTodos: 5, workComments: 6, workTotal: 15
        }}
      />
    );
    expect(screen.getByRole('tabpanel', { name: '待处理' })).toBeTruthy();
    expect(screen.getByText(/本章待处理 6 条/)).toBeTruthy();
    expect(screen.getByText(/全书 15 条/)).toBeTruthy();
    expect(screen.getByText('修订')).toBeTruthy();
    expect(screen.getByText('版本')).toBeTruthy();
    expect(screen.getByText('评论')).toBeTruthy();
    expect(screen.getByText('待办')).toBeTruthy();
    expect(screen.getByText('审计')).toBeTruthy();
    expect(screen.getByText('修订面板')).toBeTruthy();
    expect(screen.getByText('版本面板')).toBeTruthy();
    expect(screen.getByText('审计面板')).toBeTruthy();
  });

  it('计数不可用时给出降级提示，不显示 0 假数据', () => {
    render(<PendingPanel workId={WORK} chapterId={CHAPTER} counts={null} />);
    expect(screen.getByText(/待处理计数暂不可用/)).toBeTruthy();
    expect(screen.queryByText(/本章待处理/)).toBeNull();
  });

  it('未选章节时分组内提示先选章节', () => {
    render(<PendingPanel workId={WORK} chapterId="" counts={null} />);
    expect(screen.getAllByText('先选择一个章节').length).toBe(5);
    expect(screen.queryByText('修订面板')).toBeNull();
  });
});
