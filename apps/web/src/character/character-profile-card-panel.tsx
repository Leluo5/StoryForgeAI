import { useCallback, useEffect, useState, type JSX } from 'react';
import type { CharacterCard } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { characterClient } from './character-client';
import { characterErrorMessage } from './character-state';
import './character-profile-card-panel.css';

// RA-1 T06 前端人设卡面板（技术方案 §4.2）
// - 详情入口：显示卡片预览、来源徽标、截断提示，支持手动重建
// - 与 GET 单卡共用同一契约；预览端点返回 preview:true（技术方案 §4.1）
// - CHARACTER_PROFILE_CARD 关闭（503 CHARACTER_PROFILE_CARD_DISABLED）时优雅降级为「未启用」
// - 版图入口（characterId 多选注入）首版顺延，见任务卡 T06 注

interface Props {
  workId: string;
  characterId: string;
  variant?: 'normal' | 'focus';
  client?: CharacterClient;
}

interface SourceBadge {
  text: string;
  tone: 'normal' | 'warn';
}

function sourceBadge(card: CharacterCard): SourceBadge {
  const source = card.profile_source;
  if (source.mode === 'linked') {
    if (source.stale) return { text: `来源已失效（${source.source_title ?? '未知'}）`, tone: 'warn' };
    return { text: `来源：${source.source_title ?? '角色档案'}`, tone: 'normal' };
  }
  return { text: '本地档案', tone: 'normal' };
}

export function CharacterProfileCardPanel({ workId, characterId, variant, client = characterClient }: Props): JSX.Element {
  const [card, setCard] = useState<CharacterCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setDisabled(false);
    try {
      const result = await client.previewProfileCard(workId, characterId, variant);
      setCard(result.card);
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && (cause as { code: string }).code === 'CHARACTER_PROFILE_CARD_DISABLED') {
        setDisabled(true);
      } else {
        setError(characterErrorMessage(cause));
      }
    } finally {
      setLoading(false);
    }
  }, [client, workId, characterId, variant]);

  useEffect(() => {
    void load();
  }, [load]);

  const rebuild = useCallback(async () => {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const rebuilt = await client.rebuildProfileCard(workId, characterId, variant);
      setCard(rebuilt);
      setNotice('卡片已重建');
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [client, workId, characterId, variant]);

  if (disabled) {
    return (
      <section className="profile-card-panel profile-card-disabled" aria-label="人设压缩卡">
        <h3 className="profile-card-title">人设压缩卡</h3>
        <p className="profile-card-hint">人设压缩卡未启用，可在服务端开启后刷新。</p>
      </section>
    );
  }

  const badge = card ? sourceBadge(card) : null;

  return (
    <section className="profile-card-panel" aria-label="人设压缩卡">
      <h3 className="profile-card-title">人设压缩卡</h3>

      {loading && <p className="profile-card-hint">加载中…</p>}

      {error && <p className="profile-card-error" role="alert">{error}</p>}
      {notice && <p className="profile-card-notice" role="status">{notice}</p>}

      {card && (
        <>
          <div className="profile-card-body">
            <p className="profile-card-content">{card.content}</p>
            <div className="profile-card-meta">
              <span className="profile-card-version">版本 {card.card_version}</span>
              {badge && (
                <span className={`profile-card-source profile-card-source-${badge.tone}`} title={badge.text}>
                  {badge.text}
                </span>
              )}
              <span className="profile-card-length">{card.length} 字</span>
            </div>
          </div>

          {card.meta.truncated_fields.length > 0 && (
            <p className="profile-card-truncated">部分字段已截断：{card.meta.truncated_fields.join('、')}</p>
          )}

          {card.fallback && (
            <p className="profile-card-fallback">本次为兜底卡片，未持久化。</p>
          )}

          <button
            type="button"
            className="profile-card-rebuild"
            onClick={rebuild}
            disabled={busy}
          >
            {busy ? '重建中…' : '重建卡片'}
          </button>
        </>
      )}
    </section>
  );
}
