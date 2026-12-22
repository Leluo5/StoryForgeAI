import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type { Character, CharacterBoardResponse } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import {
  filterCharacters,
  toViewFilters,
  useCharacterStore,
  withoutTagFilters,
  type CharacterFilters
} from './character-state';

type BoardCharacter = CharacterBoardResponse['characters'][number];

/** 成员候选分页上限：与角色目录一致（20 页 × 200），复用既有 listCharacters */
const DIRECTORY_PAGE_SIZE = 200;
const DIRECTORY_MAX_PAGES = 20;
/** 单次成员写入上限：与 addCharacterViewMembersRequestSchema 的 500 条对齐 */
const MEMBER_BATCH_LIMIT = 500;

function toBoardCharacter(character: Character): BoardCharacter {
  return {
    id: character.id,
    name: character.name,
    status: character.status,
    avatar_asset_id: character.avatar_asset_id,
    six_dim: {
      country_region: character.country_region,
      faith: character.faith,
      faction: character.faction,
      race: character.race,
      occupation: character.occupation,
      age_band: character.age_band
    }
  };
}

async function loadMemberCandidates(client: CharacterClient, workId: string): Promise<Character[]> {
  const items: Character[] = [];
  let cursor: number | undefined;
  for (let page = 0; page < DIRECTORY_MAX_PAGES; page += 1) {
    const result = await client.listCharacters(workId, {
      limit: DIRECTORY_PAGE_SIZE,
      status: 'active',
      ...(cursor ? { cursor } : {})
    });
    items.push(...result.items);
    if (!result.next_cursor) break;
    cursor = Number(result.next_cursor);
  }
  return items;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** 当前可见（筛选后）角色 id：「按当前筛选新建视图」的成员来源 */
  visibleCharacterIds: string[];
}

/**
 * 批次 2 T2.2 / T2.4：视图管理面板。
 * 全部操作走既有视图接口（list / create / update / delete / members），不新增路由页；
 * 新建视图支持 `auto_add_active`（按当前筛选新建时关闭全量自动加入）。
 */
export function CharacterViewPanel({ open, onClose, visibleCharacterIds }: Props): JSX.Element | null {
  const store = useCharacterStore();
  const [name, setName] = useState('');
  const [autoAddActive, setAutoAddActive] = useState(true);
  const [renameDraft, setRenameDraft] = useState('');
  const [picker, setPicker] = useState('');
  const [candidates, setCandidates] = useState<Character[]>([]);
  const [localError, setLocalError] = useState('');

  const currentView = store.views.find((view) => view.id === store.viewId) ?? null;
  const members = store.board?.characters ?? [];
  const memberIds = useMemo(() => new Set(members.map((member) => member.id)), [members]);

  // 打开时把重命名输入对齐到当前视图
  useEffect(() => {
    if (!open) return;
    setRenameDraft(currentView?.name ?? '');
    setLocalError('');
  }, [open, currentView?.id, currentView?.name]);

  // 成员候选：仅面板打开时拉取（失败降级为空候选，不阻断其余入口）
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadMemberCandidates(store.client, store.workId)
      .then((items) => { if (!cancelled) setCandidates(items); })
      .catch(() => { if (!cancelled) setCandidates([]); });
    return () => { cancelled = true; };
  }, [open, store.client, store.workId]);

  const pickerOptions = useMemo(
    () => candidates.filter((character) => !memberIds.has(character.id)),
    [candidates, memberIds]
  );

  // 角色库没有标签索引：跨库筛选只按关键词与六维，标签过滤仍只作用于当前渲染
  const addableIds = useMemo(() => {
    if (candidates.length === 0) return [];
    const scoped: CharacterFilters = withoutTagFilters(store.filters);
    return filterCharacters(candidates.map(toBoardCharacter), scoped)
      .filter((character) => !memberIds.has(character.id))
      .map((character) => character.id);
  }, [candidates, memberIds, store.filters]);

  const createViewWith = useCallback(async (useVisible: boolean) => {
    if (store.busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalError('请填写视图名称');
      return;
    }
    setLocalError('');
    const filters = toViewFilters(store.filters);
    const created = useVisible
      ? await store.createView({
          name: trimmed,
          filters,
          auto_add_active: false,
          members: visibleCharacterIds.slice(0, MEMBER_BATCH_LIMIT)
        })
      : await store.createView({ name: trimmed, filters, auto_add_active: autoAddActive });
    if (created) {
      setName('');
      setAutoAddActive(true);
    }
  }, [autoAddActive, name, store, visibleCharacterIds]);

  const handleCreate = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void createViewWith(false);
  }, [createViewWith]);

  const handleRename = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!currentView) return;
    void store.renameView(currentView.id, renameDraft);
  }, [currentView, renameDraft, store]);

  if (!open) return null;

  return (
    <div className="character-view-panel" role="dialog" aria-modal="true" aria-label="视图管理">
      <div className="character-view-panel__head">
        <h3>视图管理</h3>
        <button type="button" onClick={onClose}>关闭</button>
      </div>
      {localError ? <p className="character-error" role="alert">{localError}</p> : null}
      {store.error ? <p className="character-error" role="alert">{store.error}</p> : null}
      {store.notice ? <p className="character-notice" role="status">{store.notice}</p> : null}

      <section className="character-view-section" aria-label="视图列表">
        <h4>全部视图（{store.views.length}）</h4>
        <ul className="character-view-list">
          {store.views.map((view) => (
            <li key={view.id}>
              <button
                type="button"
                aria-pressed={view.id === store.viewId}
                disabled={store.busy}
                onClick={() => void store.switchView(view.id)}
              >
                {view.name}
              </button>
              {view.is_default ? <span className="character-view-default-tag">默认</span> : null}
            </li>
          ))}
          {store.views.length === 0 ? <li className="character-view-hint">还没有可用视图</li> : null}
        </ul>
      </section>

      <section className="character-view-section" aria-label="当前视图">
        <h4>当前视图</h4>
        {currentView ? (
          <>
            <p className="character-view-current" role="status">
              {currentView.name}
              {currentView.is_default ? <span className="character-view-default-tag">默认</span> : null}
              <span className="character-view-meta">版本 {currentView.version} · {members.length} 个成员</span>
            </p>
            <form className="character-view-actions" aria-label="重命名视图表单" onSubmit={handleRename}>
              <label htmlFor="character-view-rename">
                重命名
                <input
                  id="character-view-rename"
                  value={renameDraft}
                  maxLength={60}
                  onChange={(event) => setRenameDraft(event.target.value)}
                />
              </label>
              <button type="submit" disabled={store.busy}>保存名称</button>
              <button
                type="button"
                disabled={store.busy || currentView.is_default}
                title={currentView.is_default ? '默认视图不可删除' : undefined}
                onClick={() => void store.deleteView(currentView.id)}
              >
                删除视图
              </button>
            </form>
            {currentView.is_default ? <p className="character-view-hint">默认视图不可删除</p> : null}
          </>
        ) : (
          <p className="character-view-hint">还没有可用视图</p>
        )}
      </section>

      <section className="character-view-section" aria-label="新建视图">
        <h4>新建视图</h4>
        <form className="character-view-form" aria-label="新建视图表单" onSubmit={handleCreate}>
          <label htmlFor="character-view-name">
            视图名称
            <input
              id="character-view-name"
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="character-view-auto-add">
            <input
              type="checkbox"
              checked={autoAddActive}
              onChange={(event) => setAutoAddActive(event.target.checked)}
            />
            自动加入全部 active 角色
          </label>
          <div className="character-view-actions">
            <button type="submit" disabled={store.busy}>新建视图</button>
            <button
              type="button"
              disabled={store.busy || visibleCharacterIds.length === 0}
              onClick={() => void createViewWith(true)}
            >
              按当前筛选新建视图（{visibleCharacterIds.length}）
            </button>
          </div>
        </form>
      </section>

      <section className="character-view-section" aria-label="视图成员">
        <h4>成员（{members.length}）</h4>
        <div className="character-view-members">
          {members.map((member) => (
            <span key={member.id} className="character-view-member">
              {member.name}
              <button
                type="button"
                className="character-view-member__remove"
                aria-label={`移出成员 ${member.name}`}
                disabled={store.busy}
                onClick={() => void store.removeViewMember(member.id)}
              >
                ×
              </button>
            </span>
          ))}
          {members.length === 0 ? <span className="character-view-hint">当前视图暂无成员</span> : null}
        </div>
        <div className="character-view-actions">
          <label htmlFor="character-view-member-add">
            添加角色
            <select
              id="character-view-member-add"
              value={picker}
              disabled={pickerOptions.length === 0}
              onChange={(event) => setPicker(event.target.value)}
            >
              <option value="">{pickerOptions.length === 0 ? '暂无可添加角色' : '选择角色…'}</option>
              {pickerOptions.map((character) => (
                <option key={character.id} value={character.id}>{character.name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={store.busy || !picker}
            onClick={() => {
              const target = picker;
              setPicker('');
              void store.addViewMembers([target]);
            }}
          >
            加入当前视图
          </button>
          <button
            type="button"
            disabled={store.busy || addableIds.length === 0}
            onClick={() => void store.addViewMembers(addableIds)}
          >
            把当前筛选结果加入当前视图（{addableIds.length}）
          </button>
        </div>
      </section>
    </div>
  );
}
