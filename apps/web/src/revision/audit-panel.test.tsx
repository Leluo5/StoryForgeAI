import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuditLog } from '@storyforge/contracts';
import { AuditPanel } from './audit-panel';
import { listAuditLogs } from './revision-client';

vi.mock('./revision-client', () => ({ listAuditLogs: vi.fn() }));

const WORK = '11111111-1111-4111-8111-111111111111';

const LOG: AuditLog = {
  id: '77777777-7777-4777-8777-777777777777',
  actor_id: '33333333-3333-4333-8333-333333333333',
  action: 'todo_create',
  target_type: 'todo',
  target_id: '44444444-4444-4444-8444-444444444444',
  work_id: WORK,
  detail: { title: '校对角色口吻', work_id: WORK },
  created_at: '2026-12-24T10:00:00.000Z'
};

function mockPage(logs: AuditLog[], total = logs.length): void {
  vi.mocked(listAuditLogs).mockResolvedValue({ audit_logs: logs, total, page: 1, page_size: 20 });
}

beforeEach(() => {
  vi.mocked(listAuditLogs).mockReset();
  mockPage([LOG]);
});

describe('AuditPanel 只读审计（批次 2 T2.4）', () => {
  it('按时间倒序展示操作人 / 对象 / 明细，且没有任何写入口', async () => {
    render(<AuditPanel workId={WORK} />);
    await waitFor(() => expect(listAuditLogs).toHaveBeenCalledWith(WORK, { page: 1, page_size: 20 }));

    expect(screen.getByText('创建待办')).toBeTruthy();
    expect(screen.getByText(/本人（33333333）/)).toBeTruthy();
    expect(screen.getByText(/对象：todo#/)).toBeTruthy();
    expect(screen.getByText(/title: 校对角色口吻/)).toBeTruthy();
    // 只读：面板内只有筛选 / 重试 / 翻页按钮，没有写审计或修改历史的入口
    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels).toEqual(['筛选', '重置', '上一页', '下一页']);
  });

  it('空态提示暂无审计记录', async () => {
    mockPage([]);
    render(<AuditPanel workId={WORK} />);
    expect(await screen.findByText('暂无审计记录')).toBeTruthy();
  });

  it('筛选按动作 / 对象类型 / 时间范围请求，并把本地时间转成 ISO', async () => {
    const user = userEvent.setup();
    render(<AuditPanel workId={WORK} />);
    await waitFor(() => expect(listAuditLogs).toHaveBeenCalledTimes(1));

    await user.type(screen.getByLabelText('动作'), 'todo_status');
    await user.type(screen.getByLabelText('对象类型'), 'todo');
    await user.type(screen.getByLabelText('开始时间'), '2026-12-01T08:00');
    await user.click(screen.getByRole('button', { name: '筛选' }));

    await waitFor(() => expect(listAuditLogs).toHaveBeenLastCalledWith(WORK, expect.objectContaining({
      action: 'todo_status',
      target_type: 'todo',
      page: 1,
      page_size: 20
    })));
    const lastQuery = vi.mocked(listAuditLogs).mock.calls.at(-1)?.[1];
    expect(lastQuery?.from).toMatch(/^2026-12-01T/);
    expect(lastQuery?.from).toMatch(/Z$/);
  });

  it('翻页沿用已生效筛选，页码边界按钮置灰', async () => {
    mockPage([LOG], 45);
    const user = userEvent.setup();
    render(<AuditPanel workId={WORK} />);
    await waitFor(() => expect(screen.getByText(/第 1 \/ 3 页/)).toBeTruthy());
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '下一页' }));
    await waitFor(() => expect(listAuditLogs).toHaveBeenLastCalledWith(WORK, { page: 2, page_size: 20 }));
    await waitFor(() => expect(screen.getByText(/第 2 \/ 3 页/)).toBeTruthy());
  });

  it('加载失败给出可重试的错误提示', async () => {
    vi.mocked(listAuditLogs).mockRejectedValueOnce(new Error('网络异常'));
    const user = userEvent.setup();
    render(<AuditPanel workId={WORK} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('网络异常');
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.getByText('创建待办')).toBeTruthy());
  });
});
