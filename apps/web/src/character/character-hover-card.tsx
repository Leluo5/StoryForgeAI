import type { Character } from '@storyforge/contracts';
import { characterClient } from './character-client';
import './character-hover.css';

// W3 · 6c 悬停角色卡：只读展示角色档案摘要，不写正文、不改变选区。
// 打开档案复用现有右侧角色入口；最近出场章节依赖的接口不在本期契约内，暂不展示。

export interface CharacterHoverCardProps {
  workId: string;
  character: Character;
  /** 命中词在视口中的位置 */
  rect: { left: number; top: number; bottom: number };
  pinned: boolean;
  onPin(): void;
  onClose(): void;
  onOpen(): void;
  onHoverEnter?(): void;
  onHoverLeave?(): void;
}

const STATUS_LABEL: Record<Character['status'], string> = {
  active: '活跃',
  archived: '已归档',
  merged: '已合并'
};

export function CharacterHoverCard(props: CharacterHoverCardProps) {
  const { workId, character, rect, pinned, onPin, onClose, onOpen, onHoverEnter, onHoverLeave } = props;
  const avatarUrl = character.avatar_asset_id
    ? characterClient.getAvatarContentUrl(workId, character.id, character.avatar_asset_id)
    : null;
  const left = Math.max(8, Math.min(rect.left, (typeof window === 'undefined' ? 1024 : window.innerWidth) - 300));
  const top = rect.bottom + 8;

  return (
    <div
      className="character-hover-card"
      role="dialog"
      aria-label={`角色 ${character.name}`}
      style={{ left, top }}
      onMouseEnter={(event) => { event.stopPropagation(); onHoverEnter?.(); }}
      onMouseLeave={() => { onHoverLeave?.(); if (!pinned) onClose(); }}
    >
      <div className="character-hover-card__head">
        {avatarUrl ? (
          <img className="character-hover-card__avatar" src={avatarUrl} alt="" />
        ) : (
          <span className="character-hover-card__avatar character-hover-card__avatar--fallback" aria-hidden="true">
            {character.name.slice(0, 1)}
          </span>
        )}
        <div>
          <strong>{character.name}</strong>
          <p className="character-hover-card__aliases">
            {character.aliases.length > 0 ? `别名：${character.aliases.join('、')}` : '暂无别名'}
          </p>
        </div>
        <span className={`character-hover-card__status is-${character.status}`}>{STATUS_LABEL[character.status]}</span>
      </div>
      <dl className="character-hover-card__rows">
        <dt>身份</dt><dd>{character.identity || '未填写'}</dd>
        <dt>阵营</dt><dd>{character.faction || '未填写'}</dd>
      </dl>
      <div className="character-hover-card__actions">
        <button type="button" onClick={onOpen}>打开档案</button>
        <button type="button" aria-pressed={pinned} onClick={onPin}>{pinned ? '取消固定' : '固定'}</button>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    </div>
  );
}
