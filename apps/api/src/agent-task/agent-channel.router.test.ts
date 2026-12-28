import { describe, expect, it } from 'vitest';
import { AGENT_TASK_ERROR_CODES, type AgentTaskError } from '@storyforge/contracts';
import {
  AgentChannelRouter,
  buildFallbackUnavailableError,
  resolveManualSwitchState
} from './agent-channel.router';

const router = new AgentChannelRouter();

function platformError(code: string, extra: Partial<AgentTaskError> = {}): AgentTaskError {
  return { code, message: '平台错误', channel: 'platform', ...extra };
}

describe('AgentChannelRouter（P1-3 五条路径）', () => {
  it('路径 1：新会话默认平台通道 default_platform', () => {
    expect(router.initialChannel()).toEqual({
      channel: 'platform',
      channel_source: 'default_platform'
    });
    expect(router.resolveTurn('platform')).toEqual({ channel: 'platform' });
  });

  it('路径 2：作者手动选择模型通道 manual_model', () => {
    const state = router.manualSwitch('model');
    expect(state).toEqual({ channel: 'model', channel_source: 'manual_model' });
    expect(resolveManualSwitchState('model')).toEqual(state);
    expect(router.resolveTurn(state.channel)).toEqual({ channel: 'model' });
  });

  it('路径 3：作者手动切回平台通道 manual_platform', () => {
    expect(router.manualSwitch('platform')).toEqual({
      channel: 'platform',
      channel_source: 'manual_platform'
    });
    expect(router.shouldResetPlatformSession('model', 'platform')).toBe(true);
    expect(router.shouldResetPlatformSession('platform', 'platform')).toBe(false);
    expect(router.shouldResetPlatformSession('platform', 'model')).toBe(false);
  });

  it('路径 4：仅平台用量限制触发回退，当前轮改走模型且后续固定模型', () => {
    const decision = router.decidePlatformFailure(
      platformError(AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED, {
        upstream_status: 429,
        retry_after: 12
      })
    );
    expect(decision).toMatchObject({
      action: 'fallback',
      from: 'platform',
      to: 'model',
      channel_source: 'quota_fallback',
      reason: { code: 'PLATFORM_USAGE_LIMITED', retry_after: 12 }
    });
    const sessionState = router.sessionAfterFallback();
    expect(sessionState).toEqual({ channel: 'model', channel_source: 'quota_fallback' });
    // 后续轮次按会话当前通道执行（固定模型）
    expect(router.resolveTurn(sessionState.channel)).toEqual({ channel: 'model' });
  });

  it('路径 5：回退后手动切回平台，再次限额可再次回退', () => {
    const manualBack = router.manualSwitch('platform');
    expect(manualBack).toEqual({ channel: 'platform', channel_source: 'manual_platform' });
    const again = router.decidePlatformFailure(
      platformError(AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED)
    );
    expect(again.action).toBe('fallback');
    expect(router.sessionAfterFallback()).toEqual({
      channel: 'model',
      channel_source: 'quota_fallback'
    });
  });

  it('只有 PLATFORM_USAGE_LIMITED 触发回退，其余平台错误保持平台通道并失败', () => {
    for (const code of [
      AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED,
      AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT,
      AGENT_TASK_ERROR_CODES.PLATFORM_NETWORK,
      AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM,
      'UNKNOWN_ERROR'
    ]) {
      const decision = router.decidePlatformFailure(platformError(code));
      expect(decision).toMatchObject({ action: 'fail', next_channel: 'platform' });
      if (decision.action === 'fail') {
        expect(decision.error.code).toBe(code);
      }
    }
  });

  it('模型通道自身失败不回退平台', () => {
    const decision = router.decideModelFailure({
      code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
      message: '模型上游失败',
      channel: 'model'
    });
    expect(decision).toEqual({
      action: 'fail',
      next_channel: 'model',
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
        message: '模型上游失败',
        channel: 'model'
      }
    });
  });

  it('回退无可用模型时返回 AGENT_MODEL_FALLBACK_UNAVAILABLE 摘要', () => {
    const error = buildFallbackUnavailableError({
      code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
      message: '未配置可用模型',
      channel: 'model'
    });
    expect(error.code).toBe(AGENT_TASK_ERROR_CODES.MODEL_FALLBACK_UNAVAILABLE);
    expect(error.message).toContain('未配置可用模型');
    expect(error.channel).toBe('platform');
  });
});
