import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Notification } from '@storyforge/contracts';
import { NotificationCenter } from './notification-center';
import { listNotifications, markAllRead, unreadCount } from './collab-client';

vi.mock('./collab-client', () => ({
  listNotifications: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  unreadCount: vi.fn()
}));

const ASSIGN: Notification = {
  id: '55555555-5555-4555-8555-555555555555',
  recipient_id: '33333333-3333-4333-8333-333333333333',
  type: 'assign',
  linked_object: { kind: 'todo', id: 'todo-1', label: '校对角色口吻' },
  content: '你被指派了待办「校对角色口吻」',
  read_at: null,
  created_at: '2026-12-24T10:00:00.000Z'
};

const SYSTEM: Notification = {
  ...ASSIGN,
  id: '66666666-6666-4666-8666-666666666666',
  type: 'system',
  linked_object: null,
  content: '自动注册成功：账号 a@example.com'
};

function mockList(notifications: Notification[]): void {
  vi.mocked(listNotifications).mockResolvedValue({
    notifications,
    total: notifications.length,
    page: 1,
    page_size: 20
  });
}

beforeEach(() => {
  vi.mocked(listNotifications).mockReset();
  vi.mocked(unreadCount).mockReset();
  vi.mocked(markAllRead).mockReset();
  vi.mocked(unreadCount).mockResolvedValue({ unread: 1 });
  vi.mocked(markAllRead).mockResolvedValue({ updated: 1 });
  mockList([ASSIGN, SYSTEM]);
});

describe('NotificationCenter 未读与类型筛选（批次 2 T2.3）', () => {
  it('缺省请求不带 unread_only / type，按类型渲染标签', async () => {
    render(<NotificationCenter />);
    await waitFor(() => expect(listNotifications).toHaveBeenCalledWith({}));
    const tags = [...document.querySelectorAll('.notice-type')].map((element) => element.textContent);
    expect(tags).toEqual(['指派', '系统']);
  });

  it('勾选只看未读走服务端过滤', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);
    await waitFor(() => expect(listNotifications).toHaveBeenCalledWith({}));

    await user.click(screen.getByLabelText('只看未读'));
    await waitFor(() => expect(listNotifications).toHaveBeenLastCalledWith({ unreadOnly: true }));
  });

  it('类型筛选只请求选中类型，切回全部时不再带 type', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);
    await waitFor(() => expect(listNotifications).toHaveBeenCalledWith({}));

    await user.selectOptions(screen.getByLabelText('通知类型筛选'), 'assign');
    await waitFor(() => expect(listNotifications).toHaveBeenLastCalledWith({ type: 'assign' }));

    await user.selectOptions(screen.getByLabelText('通知类型筛选'), 'all');
    await waitFor(() => expect(listNotifications).toHaveBeenLastCalledWith({}));
  });

  it('筛选结果为空时给出空态提示', async () => {
    mockList([]);
    render(<NotificationCenter />);
    expect(await screen.findByText('暂无通知')).toBeTruthy();
  });

  it('全部已读后角标归零', async () => {
    const user = userEvent.setup();
    render(<NotificationCenter />);
    await waitFor(() => expect(screen.getByLabelText('1 条未读')).toBeTruthy());

    vi.mocked(unreadCount).mockResolvedValue({ unread: 0 });
    mockList([{ ...ASSIGN, read_at: '2026-12-24T11:00:00.000Z' }, SYSTEM]);
    await user.click(screen.getByRole('button', { name: '全部已读' }));

    await waitFor(() => expect(markAllRead).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('0 条未读')).toBeTruthy());
  });
});
