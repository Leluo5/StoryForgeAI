// ============================================================================
// D-6 信任自动标开关测试（接口契约 §5.7.5）
//
// 覆盖：
//   - 默认 off（服务端缺省 false）
//   - 读取已有值（on / off）
//   - 开关写入（PUT 单字段）
//   - 保存失败回滚 + 「重试」成功后落位
//   - 加载失败 + 「重新加载」
// ============================================================================

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '../api/client';
import { TrustAutoTagSwitch } from './trust-auto-tag-switch';

const fetchSettings = vi.fn() as Mock;
const updateSettings = vi.fn() as Mock;

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    fetchSettings: (...args: unknown[]) => fetchSettings(...args),
    updateSettings: (...args: unknown[]) => updateSettings(...args)
  }
}));

beforeEach(() => {
  vi.clearAllMocks();
  fetchSettings.mockResolvedValue({ trust_auto_tag: false });
  updateSettings.mockImplementation(async (input: { trust_auto_tag: boolean }) => ({ trust_auto_tag: input.trust_auto_tag }));
});

describe('TrustAutoTagSwitch · 读写', () => {
  it('默认 off：开关关闭并说明只补空标签、不覆盖已有', async () => {
    render(<TrustAutoTagSwitch />);
    const toggle = await screen.findByRole('switch', { name: '信任自动标' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('trust-auto-tag-state')).toHaveTextContent('已关闭（默认）');
    expect(
      screen.getByText('任务成功后自动应用标签建议（只补空标签，不覆盖已有）')
    ).toBeInTheDocument();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('读取已有值 on：开关打开', async () => {
    fetchSettings.mockResolvedValue({ trust_auto_tag: true });
    render(<TrustAutoTagSwitch />);
    const toggle = await screen.findByRole('switch', { name: '信任自动标' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByTestId('trust-auto-tag-state')).toHaveTextContent('已开启');
  });

  it('打开开关写 PUT { trust_auto_tag: true }', async () => {
    const user = userEvent.setup();
    render(<TrustAutoTagSwitch />);
    const toggle = await screen.findByRole('switch', { name: '信任自动标' });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);

    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({ trust_auto_tag: true });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('trust-auto-tag-state')).toHaveTextContent('已开启');
    expect(screen.queryByTestId('trust-auto-tag-save-error')).not.toBeInTheDocument();
  });

  it('保存失败：回滚为已知值、提示错误，可重试成功', async () => {
    updateSettings.mockRejectedValueOnce(new ApiError(500, 'INTERNAL', '保存失败：数据库不可用', undefined, 'req-1'));
    const user = userEvent.setup();
    render(<TrustAutoTagSwitch />);
    const toggle = await screen.findByRole('switch', { name: '信任自动标' });
    await waitFor(() => expect(toggle).toBeEnabled());
    await user.click(toggle);

    const error = await screen.findByTestId('trust-auto-tag-save-error');
    expect(error).toHaveTextContent('保存失败：数据库不可用');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('trust-auto-tag-state')).toHaveTextContent('已关闭（默认）');

    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
    expect(updateSettings).toHaveBeenLastCalledWith({ trust_auto_tag: true });
    await waitFor(() => {
      expect(screen.queryByTestId('trust-auto-tag-save-error')).not.toBeInTheDocument();
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('加载失败：提示错误并可重新加载', async () => {
    fetchSettings.mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE', '设置服务暂不可用', undefined, 'req-2'));
    const user = userEvent.setup();
    render(<TrustAutoTagSwitch />);

    const error = await screen.findByTestId('trust-auto-tag-load-error');
    expect(error).toHaveTextContent('设置服务暂不可用');
    expect(screen.getByRole('switch', { name: '信任自动标' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(fetchSettings).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.queryByTestId('trust-auto-tag-load-error')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('switch', { name: '信任自动标' })).toBeEnabled();
  });
});
