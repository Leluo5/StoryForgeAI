// M-Ed-4 T06：键位设置面板（改键 / 恢复默认）。
// 真源：写作工作台 M-Ed-4 §5.2.3 —— 本地持久化；恢复默认一键；非法组合拒绝；改键立即生效（D11）。
// 本组件只负责展示 + 校验；持久化与状态更新由父级回调完成（editor-pane）。

import { useMemo, useState } from 'react';
import { Modal } from '@storyforge/ui';
import { DEFAULT_SHORTCUT_BINDINGS, DEFAULT_SHORTCUT_KEYS } from './defaults';
import { validateKeyCombo, resolveKeys } from './persistence';
import { createShortcutRegistry, normalizeKeys } from './registry';
import './shortcuts-settings.css';

export interface ShortcutsSettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** 当前用户改键覆盖（命令 id → 键位数组） */
  overrides: Record<string, readonly string[]>;
  /** 保存改键（父级负责持久化 + 状态更新，使 useShortcuts 立即重绑） */
  onSave(commandId: string, keys: readonly string[]): void;
  /** 恢复单命令为默认 */
  onResetOne(commandId: string): void;
  /** 恢复全部默认 */
  onResetAll(): void;
}

/** 逗号分隔多组合，空组合忽略 */
function parseInput(raw: string): string[] {
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

export function ShortcutsSettingsModal({
  open,
  onClose,
  overrides,
  onSave,
  onResetOne,
  onResetAll,
}: ShortcutsSettingsModalProps) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  /** 当前生效绑定（默认 + 覆盖），用于展示与冲突检测 */
  const bindings = useMemo(
    () => DEFAULT_SHORTCUT_BINDINGS.map((b) => ({ ...b, keys: resolveKeys(b.id, overrides) })),
    [overrides]
  );

  const save = (commandId: string): void => {
    const raw = drafts[commandId] ?? '';
    const keys = parseInput(raw);
    if (keys.length === 0) {
      setError('请输入键位组合');
      return;
    }
    // 逐组合校验（§5.2.3 非法组合拒绝）
    for (const combo of keys) {
      const result = validateKeyCombo(combo);
      if (!result.ok) {
        setError(`${combo}：${result.reason ?? '非法组合'}`);
        return;
      }
    }
    // 冲突检测：用候选覆盖重建注册表（§5.2.2 冲突不静默覆盖）
    const candidate = { ...overrides, [commandId]: normalizeKeys(keys) };
    const registry = createShortcutRegistry(
      DEFAULT_SHORTCUT_BINDINGS.map((b) => ({ ...b, keys: resolveKeys(b.id, candidate) }))
    );
    const conflict = registry.findConflicts().find((c) => c.bindings.some((b) => b.id === commandId));
    if (conflict) {
      const other = conflict.bindings.find((b) => b.id !== commandId);
      setError(`与「${other?.label ?? ''}」键位冲突，请换一个组合`);
      return;
    }
    onSave(commandId, normalizeKeys(keys));
    setDrafts((d) => ({ ...d, [commandId]: '' }));
    setError('');
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="键位设置"
      footer={
        <button type="button" className="shortcut-settings__reset-all" onClick={onResetAll}>
          恢复全部默认
        </button>
      }
    >
      <div className="shortcut-settings">
        <p className="shortcut-settings__hint">修改后立即生效；输入示例：Ctrl+Alt+J，多个组合用逗号分隔。</p>
        {error ? (
          <p className="shortcut-settings__error" role="alert">
            {error}
          </p>
        ) : null}
        <ul className="shortcut-settings__list">
          {bindings.map((binding) => {
            const modified = overrides[binding.id] !== undefined;
            return (
              <li className="shortcut-settings__row" key={binding.id}>
                <div className="shortcut-settings__meta">
                  <span className="shortcut-settings__label">{binding.label}</span>
                  <span className="shortcut-settings__keys">{binding.keys.join(' / ')}</span>
                  {modified ? (
                    <span className="shortcut-settings__badge">已修改</span>
                  ) : (
                    <span className="shortcut-settings__default">默认：{DEFAULT_SHORTCUT_KEYS[binding.id]?.join(' / ')}</span>
                  )}
                </div>
                <div className="shortcut-settings__edit">
                  <input
                    className="shortcut-settings__input"
                    type="text"
                    aria-label={`${binding.label}键位`}
                    value={drafts[binding.id] ?? ''}
                    placeholder={binding.keys.join(' / ')}
                    onChange={(event) => {
                      setDrafts((d) => ({ ...d, [binding.id]: event.target.value }));
                      setError('');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') save(binding.id);
                    }}
                  />
                  <button type="button" className="shortcut-settings__save" onClick={() => save(binding.id)}>
                    保存
                  </button>
                  {modified ? (
                    <button type="button" className="shortcut-settings__reset" onClick={() => onResetOne(binding.id)}>
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
