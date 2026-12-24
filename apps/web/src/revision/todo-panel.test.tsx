import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TodoPanel } from './todo-panel';
import { createTodo, listTodos } from './collab-client';
import { getSession } from '../auth/auth-client';

vi.mock('./collab-client', () => ({
  createTodo: vi.fn(),
  listTodos: vi.fn(),
  updateTodoStatus: vi.fn()
}));
vi.mock('../auth/auth-client', () => ({ getSession: vi.fn() }));

const WORK = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '33333333-3333-4333-8333-333333333333';

const session = { author: { id: AUTHOR, display_name: '乐洛', email: 'a@example.com' }, csrf_token: 'c'.repeat(32) };

beforeEach(() => {
  vi.mocked(createTodo).mockReset();
  vi.mocked(listTodos).mockReset();
  vi.mocked(getSession).mockReset();
  vi.mocked(listTodos).mockResolvedValue({ todos: [], total: 0 });
  vi.mocked(getSession).mockResolvedValue(session as never);
});

describe('TodoPanel 负责人指派（批次 2 T2.3）', () => {
  it('负责人候选来自会话，创建时带 assignee_id 并提示已通知', async () => {
    vi.mocked(createTodo).mockResolvedValue({
      todo: {
        id: '44444444-4444-4444-8444-444444444444',
        work_id: WORK,
        chapter_id: null,
        comment_id: null,
        revision_set_id: null,
        title: '校对角色口吻',
        description: null,
        assignee_id: AUTHOR,
        status: 'open',
        created_at: '2026-12-24T10:00:00.000Z',
        updated_at: '2026-12-24T10:00:00.000Z'
      }
    } as never);
    const user = userEvent.setup();
    render(<TodoPanel workId={WORK} />);

    const select = await screen.findByLabelText('负责人');
    // 等会话返回后出现「我（显示名）」候选
    await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(2));
    await user.type(screen.getByLabelText('标题'), '校对角色口吻');
    await user.selectOptions(select, AUTHOR);
    await user.click(screen.getByRole('button', { name: '创建待办' }));

    await waitFor(() => expect(createTodo).toHaveBeenCalledWith(WORK, expect.objectContaining({
      title: '校对角色口吻',
      assignee_id: AUTHOR
    })));
    expect(await screen.findByText('已创建并通知负责人')).toBeTruthy();
  });

  it('不指派时提交体不含 assignee_id，只提示已创建', async () => {
    vi.mocked(createTodo).mockResolvedValue({ todo: {} } as never);
    const user = userEvent.setup();
    render(<TodoPanel workId={WORK} />);

    await user.type(await screen.findByLabelText('标题'), '整理伏笔清单');
    await user.click(screen.getByRole('button', { name: '创建待办' }));

    await waitFor(() => expect(createTodo).toHaveBeenCalledWith(WORK, { title: '整理伏笔清单' }));
    expect(screen.getByText('已创建待办')).toBeTruthy();
  });

  it('会话拉取失败时只保留「不指派」，待办主流程不受影响', async () => {
    vi.mocked(getSession).mockRejectedValue(new Error('offline'));
    vi.mocked(createTodo).mockResolvedValue({ todo: {} } as never);
    const user = userEvent.setup();
    render(<TodoPanel workId={WORK} />);

    const select = await screen.findByLabelText('负责人');
    await waitFor(() => expect(select.querySelectorAll('option')).toHaveLength(1));
    await user.type(screen.getByLabelText('标题'), '无会话也能建待办');
    await user.click(screen.getByRole('button', { name: '创建待办' }));

    await waitFor(() => expect(createTodo).toHaveBeenCalledWith(WORK, { title: '无会话也能建待办' }));
    expect(screen.getByText('已创建待办')).toBeTruthy();
  });
});
