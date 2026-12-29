import { useState } from 'react';
import type { PasteSanitizeMode } from './paste-sanitize';
import './paste-sanitize.css';

// W1 · E1 首次粘贴富文本的选择框。只在本次会话记忆，不写服务端设置。

export interface PasteSanitizeDialogProps {
  onChoose(mode: PasteSanitizeMode, remember: boolean): void;
  onCancel(): void;
}

const OPTIONS: { mode: PasteSanitizeMode; label: string; hint: string }[] = [
  { mode: 'text', label: '仅文本', hint: '移除所有格式，只保留文字' },
  { mode: 'basic', label: '保留基本格式', hint: '加粗/斜体/标题/列表，去掉颜色、字体与图片' },
  { mode: 'full', label: '保留更多结构', hint: '在基本格式上保留链接与引用块' }
];

export function PasteSanitizeDialog({ onChoose, onCancel }: PasteSanitizeDialogProps) {
  const [mode, setMode] = useState<PasteSanitizeMode>('basic');
  const [remember, setRemember] = useState(true);

  return (
    <div className="paste-dialog-backdrop">
      <div className="paste-dialog" role="dialog" aria-modal="true" aria-label="选择粘贴格式">
        <h2 className="paste-dialog__title">选择粘贴格式</h2>
        <p className="paste-dialog__desc">检测到富文本内容。为保持正文样式一致，请选择粘贴方式。</p>
        <fieldset className="paste-dialog__options">
          <legend>粘贴方式</legend>
          {OPTIONS.map((option) => (
            <label key={option.mode} className="paste-dialog__option" htmlFor={`paste-mode-${option.mode}`}>
              <input
                id={`paste-mode-${option.mode}`}
                type="radio"
                name="paste-mode"
                value={option.mode}
                checked={mode === option.mode}
                onChange={() => setMode(option.mode)}
              />
              <span>
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="paste-dialog__remember">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          本次会话不再询问
        </label>
        <div className="paste-dialog__actions">
          <button type="button" onClick={onCancel}>取消</button>
          <button type="button" onClick={() => onChoose(mode, remember)}>粘贴</button>
        </div>
      </div>
    </div>
  );
}
