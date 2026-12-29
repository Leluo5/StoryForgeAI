import type { EditorTheme } from './appearance-setting';
import './appearance-dialog.css';

// W3 · 6f「设置 → 外观」轻量入口：仅两个主题选项，不引入完整设置页。
// 纸感主题只改正文区，界面其余部分保持既有浅色/深色。

export interface AppearanceDialogProps {
  theme: EditorTheme;
  onChange(theme: EditorTheme): void;
  onClose(): void;
}

export function AppearanceDialog({ theme, onChange, onClose }: AppearanceDialogProps) {
  return (
    <div className="appearance-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="appearance-dialog" role="dialog" aria-modal="true" aria-label="外观设置">
        <header className="appearance-dialog__head">
          <h2>外观</h2>
          <button type="button" onClick={onClose} aria-label="关闭外观设置">✕</button>
        </header>
        <fieldset className="appearance-dialog__options">
          <legend>正文主题</legend>
          <label htmlFor="appearance-theme-default">
            <input id="appearance-theme-default" type="radio" name="editor-theme" checked={theme === 'default'} onChange={() => onChange('default')} />
            <span>
              <strong>默认</strong>
              <small>与工作台一致的浅色正文</small>
            </span>
          </label>
          <label htmlFor="appearance-theme-paper">
            <input id="appearance-theme-paper" type="radio" name="editor-theme" checked={theme === 'paper'} onChange={() => onChange('paper')} />
            <span>
              <strong>米黄</strong>
              <small>暖白纸底、深墨字，仅影响正文</small>
            </span>
          </label>
          <label htmlFor="appearance-theme-night">
            <input id="appearance-theme-night" type="radio" name="editor-theme" checked={theme === 'night'} onChange={() => onChange('night')} />
            <span>
              <strong>墨夜</strong>
              <small>深灰蓝底、低对比暖白字，适合夜间</small>
            </span>
          </label>
        </fieldset>
        <p className="appearance-dialog__hint">偏好仅保存在本设备，不影响其他成员。</p>
        <div className="appearance-dialog__actions">
          <button type="button" onClick={() => onChange('default')}>恢复默认</button>
          <button type="button" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
}
