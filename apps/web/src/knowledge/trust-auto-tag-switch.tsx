// ============================================================================
// D-6 作者级「信任自动标」开关（接口契约 §5.7.5）
//
// 职责：
//   - 挂载在知识库管理中心「AI 库务任务」面板顶部（不新开页面 / 路由）
//   - 读：GET /api/v1/knowledge/settings → data.trust_auto_tag（缺省 false）
//   - 写：PUT /api/v1/knowledge/settings（body 单字段；apiRequest 自动带 x-csrf-token）
//   - 状态：加载中禁用；保存中禁用；保存失败回滚到服务端已知值并提供「重试」
//
// 边界：作者偏好，不是运行态开关；仅影响 `kb.auto_tag` 任务成功后的自动 apply
//       （只补空标签，不覆盖已有）。设置只读写本人，组件不做跨作者操作。
// ============================================================================

import { useCallback, useEffect, useState, type JSX } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import { ApiError } from '../api/client';
import { knowledgeClient } from './knowledge-client';

/** 开关文案（与卷 G §3.5 冻结口径一致，避免「全权交给 AI」表述） */
export const TRUST_AUTO_TAG_LABEL = '信任自动标';
export const TRUST_AUTO_TAG_HINT = '任务成功后自动应用标签建议（只补空标签，不覆盖已有）';

function settingsErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError && cause.message.length > 0) return cause.message;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return fallback;
}

export function TrustAutoTagSwitch(): JSX.Element {
  /** 当前展示值（保存失败时回滚为 saved） */
  const [enabled, setEnabled] = useState(false);
  /** 服务端已知值：保存失败回滚与重试的目标基线 */
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** 保存失败后待重试的目标值（null = 无待重试写入） */
  const [retryValue, setRetryValue] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await knowledgeClient.fetchSettings();
      setEnabled(response.trust_auto_tag);
      setSaved(response.trust_auto_tag);
      setRetryValue(null);
      setSaveError(null);
    } catch (cause) {
      setLoadError(settingsErrorMessage(cause, '信任自动标设置加载失败，请重试。'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (next: boolean) => {
      setSaving(true);
      setSaveError(null);
      try {
        const response = await knowledgeClient.updateSettings({ trust_auto_tag: next });
        setEnabled(response.trust_auto_tag);
        setSaved(response.trust_auto_tag);
        setRetryValue(null);
      } catch (cause) {
        // 失败回滚到已知服务端值：界面不保留未落库的状态
        setEnabled(saved);
        setSaveError(settingsErrorMessage(cause, '信任自动标设置保存失败，请重试。'));
        setRetryValue(next);
      } finally {
        setSaving(false);
      }
    },
    [saved]
  );

  const busy = loading || saving;

  const handleToggle = useCallback(() => {
    if (busy || loadError !== null) return;
    const next = !enabled;
    setEnabled(next);
    void save(next);
  }, [busy, enabled, loadError, save]);

  const handleRetry = useCallback(() => {
    if (retryValue === null) return;
    setEnabled(retryValue);
    void save(retryValue);
  }, [retryValue, save]);

  const stateText = loading ? '读取中…' : saving ? '保存中…' : enabled ? '已开启' : '已关闭（默认）';

  return (
    <section className="kb-job__settings" aria-label="库务设置" data-testid="trust-auto-tag-settings">
      <div className="kb-job__settings-row">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={TRUST_AUTO_TAG_LABEL}
          className={`kb-job__switch${enabled ? ' kb-job__switch--on' : ''}`}
          onClick={handleToggle}
          disabled={busy || loadError !== null}
          data-testid="trust-auto-tag-switch"
        >
          <span className="kb-job__switch-track" aria-hidden="true">
            <span className="kb-job__switch-thumb" />
          </span>
          <span className="kb-job__switch-label">{TRUST_AUTO_TAG_LABEL}</span>
        </button>
        <span className="kb-job__switch-state" data-testid="trust-auto-tag-state">{stateText}</span>
        {loading && <Spinner size="sm" label="正在读取信任自动标设置…" />}
      </div>

      <p className="kb-job__muted">{TRUST_AUTO_TAG_HINT}</p>
      <p className="kb-job__muted">默认关闭；仅作用于「自动打标」任务成功后的自动应用。</p>

      {loadError !== null && (
        <div className="kb-job__error" role="alert" data-testid="trust-auto-tag-load-error">
          <p>{loadError}</p>
          <Button variant="secondary" size="sm" onClick={() => { void load(); }} loading={loading}>
            重新加载
          </Button>
        </div>
      )}

      {saveError !== null && (
        <div className="kb-job__error" role="alert" data-testid="trust-auto-tag-save-error">
          <p>{saveError}</p>
          <Button variant="secondary" size="sm" onClick={handleRetry} loading={saving} disabled={retryValue === null}>
            重试
          </Button>
        </div>
      )}
    </section>
  );
}
