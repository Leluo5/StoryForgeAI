import { useCallback, useEffect, useState, type JSX } from 'react';
import type { CharacterRelationType } from '@storyforge/contracts';
import { characterClient, type CharacterClient } from './character-client';
import { characterErrorMessage } from './character-state';

interface Props {
  workId: string;
  open: boolean;
  onClose: () => void;
  /** 默认 characterClient；测试直接注入 mock */
  client?: CharacterClient;
  /** 停用 / 恢复 / 删除成功后通知外部（版图关系类型状态可能变化） */
  onChanged?: (() => void) | undefined;
}

function sortTypes(types: CharacterRelationType[]): CharacterRelationType[] {
  return [...types].sort((left, right) =>
    left.sort_order - right.sort_order || left.label.localeCompare(right.label, 'zh-Hans-CN')
  );
}

/**
 * 批次 3 T3.5：关系类型管理面板。
 * 复用既有 `is_disabled` 字段与 4 个关系类型接口，不扩契约、不新增路由页；
 * 内置类型可停用不可删除，自定义类型被关系引用时由服务端返回 409，界面按后端口径提示。
 */
export function CharacterRelationTypePanel(props: Props): JSX.Element | null {
  const { workId, open, onClose, client = characterClient, onChanged } = props;
  const [types, setTypes] = useState<CharacterRelationType[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      setTypes(sortTypes(await client.listRelationTypes(workId)));
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [client, workId]);

  useEffect(() => {
    if (!open) return;
    setNotice('');
    void load();
  }, [open, load]);

  const toggleDisabled = useCallback(async (type: CharacterRelationType): Promise<void> => {
    const next = !type.is_disabled;
    setBusyId(type.id);
    setError('');
    setNotice('');
    try {
      const saved = await client.updateRelationType(workId, type.id, { is_disabled: next });
      setTypes((current) => current.map((item) => (item.id === saved.id ? saved : item)));
      setNotice(next ? `已停用关系类型：${saved.label}` : `已恢复关系类型：${saved.label}`);
      onChanged?.();
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }, [client, onChanged, workId]);

  const remove = useCallback(async (type: CharacterRelationType): Promise<void> => {
    setBusyId(type.id);
    setError('');
    setNotice('');
    try {
      await client.deleteRelationType(workId, type.id);
      setTypes((current) => current.filter((item) => item.id !== type.id));
      setNotice(`已删除关系类型：${type.label}`);
      onChanged?.();
    } catch (cause) {
      // 内置类型 / 仍被关系引用：按后端口径给出可读提示，不做二次拦截
      setError(characterErrorMessage(cause));
    } finally {
      setBusyId(null);
    }
  }, [client, onChanged, workId]);

  if (!open) return null;

  const builtinTypes = types.filter((type) => type.is_builtin);
  const customTypes = types.filter((type) => !type.is_builtin);
  const disabledCount = types.filter((type) => type.is_disabled).length;
  const busy = busyId !== null;

  const renderRow = (type: CharacterRelationType): JSX.Element => (
    <li
      key={type.id}
      className={`character-relation-type-item${type.is_disabled ? ' character-relation-type-item--disabled' : ''}`}
      data-relation-type-id={type.id}
      data-disabled={type.is_disabled ? 'true' : 'false'}
    >
      <span className="character-relation-type-name">{type.label}</span>
      <span className="character-relation-type-group">{type.group_label}</span>
      <span className="character-relation-type-code">{type.code}</span>
      <span className="character-view-default-tag">{type.is_builtin ? '内置' : '自定义'}</span>
      <span
        className={`character-relation-type-state${type.is_disabled ? ' character-relation-type-state--disabled' : ''}`}
        data-state={type.is_disabled ? 'disabled' : 'enabled'}
      >
        {type.is_disabled ? '已停用' : '启用中'}
      </span>
      <span className="character-relation-type-direction">{type.directed ? '有向' : '无向'}</span>
      <span className="character-relation-type-actions">
        <button
          type="button"
          aria-label={`${type.is_disabled ? '恢复' : '停用'} ${type.label}`}
          disabled={busy}
          onClick={() => void toggleDisabled(type)}
        >
          {type.is_disabled ? '恢复' : '停用'}
        </button>
        <button
          type="button"
          aria-label={`删除 ${type.label}`}
          disabled={busy || type.is_builtin}
          title={type.is_builtin ? '内置类型不可删除，可改为停用' : undefined}
          onClick={() => void remove(type)}
        >
          删除
        </button>
      </span>
    </li>
  );

  return (
    <div className="character-view-panel" role="dialog" aria-modal="true" aria-label="关系类型管理">
      <div className="character-view-panel__head">
        <h3>关系类型管理</h3>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
      <section className="character-view-section" aria-label="关系类型概览">
        <p className="character-view-current" role="status">
          共 {types.length} 个类型 · 已停用 {disabledCount} 个
        </p>
        <p className="character-view-hint">
          停用后不影响既有关系的读取与编辑，只是不能再用于新建关系；内置类型可停用但不可删除。
        </p>
      </section>
      {loading ? <p className="character-status" role="status">正在加载关系类型…</p> : null}
      {error ? <p className="character-error" role="alert">{error}</p> : null}
      {notice ? <p className="character-notice" role="status">{notice}</p> : null}

      <section className="character-view-section" aria-label="内置关系类型">
        <h4>内置类型（{builtinTypes.length}）</h4>
        <ul className="character-relation-type-list">
          {builtinTypes.map(renderRow)}
          {builtinTypes.length === 0 && !loading ? <li className="character-view-hint">暂无内置类型</li> : null}
        </ul>
      </section>

      <section className="character-view-section" aria-label="自定义关系类型">
        <h4>自定义类型（{customTypes.length}）</h4>
        <ul className="character-relation-type-list">
          {customTypes.map(renderRow)}
          {customTypes.length === 0 && !loading ? <li className="character-view-hint">暂无自定义类型</li> : null}
        </ul>
      </section>
    </div>
  );
}
