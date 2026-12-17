import { useState } from 'react';
import { Button } from '@storyforge/ui';
import { MAX_CUSTOM_PRESETS, listPresets, type LayoutPreset, type LayoutState } from './layout-presets';
import './chapter-navigation.css';

// W19 T01/T02 · 布局预设切换条（工作台强化设计 §二）
// 只切换布局，不改正文；有未保存改动时由外层先 flush 再应用预设。
interface Props {
  state: LayoutState;
  /** 应用预设（外层负责 flush 与落盘） */
  onApply(preset: LayoutPreset): void;
  /** 保存当前布局为自定义预设；达到上限时返回错误由 UI 提示 */
  onSaveCurrent(name: string): 'LIMIT_REACHED' | undefined;
  onDelete(id: string): void;
}

export function LayoutPresetBar({ state, onApply, onSaveCurrent, onDelete }: Props) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const presets = listPresets(state);
  const current = presets.find((preset) => preset.id === state.activeId);

  function save(): void {
    const message = onSaveCurrent(name.trim() || '我的布局');
    if (message === 'LIMIT_REACHED') {
      setError(`最多保存 ${MAX_CUSTOM_PRESETS} 个自定义预设，请先删除一个`);
      return;
    }
    setError('');
    setName('');
  }

  return <div className="layout-preset-bar" role="group" aria-label="布局预设">
    {presets.map((preset) => (
      <Button
        key={preset.id}
        variant={preset.id === state.activeId ? 'primary' : 'ghost'}
        size="sm"
        aria-pressed={preset.id === state.activeId}
        onClick={() => onApply(preset)}
      >
        {preset.name}
      </Button>
    ))}
    <label className="layout-preset-bar__save">
      <span>另存为</span>
      <input aria-label="预设名称" value={name} maxLength={20} placeholder="自定义布局"
        onChange={(event) => setName(event.target.value)} />
    </label>
    <Button variant="ghost" size="sm" onClick={save}>保存布局</Button>
    {current && !current.builtin ? (
      <Button variant="ghost" size="sm" onClick={() => onDelete(current.id)}>删除当前预设</Button>
    ) : null}
    {error ? <p role="alert" className="layout-preset-bar__error">{error}</p> : null}
  </div>;
}
