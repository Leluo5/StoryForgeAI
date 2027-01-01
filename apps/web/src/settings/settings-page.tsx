import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  type FeatureSettingItem,
  type FeatureSettingLockReason,
  type FeatureSettingValue,
  type FeatureSettingsSnapshot,
  type SessionResponse
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import {
  fetchRuntimeFlags,
  getRuntimeFlagsState,
  selectHalfOpenWarnings,
  subscribeRuntimeFlags
} from '../editor/runtime-flags-client';
import {
  FEATURE_SETTINGS_PANEL_DISABLED,
  useFeatureSettings
} from './feature-settings-context';
import { ExperimentalFeaturesSection } from './experimental-features-section';
import { resolveSettingsKey } from './open-settings';
import { RuntimeFlagsLedgerSection } from './runtime-flags-ledger-section';
import './settings-page.css';

// ───────────────────────────── 设置页（W28 T05/T07） ─────────────────────────────
// 口径：功能常量与设置面板设计 v1.1 §五 / §5.3、技术方案 v0.2 §七。
// - 基础 7 项可编辑并保存；已接线高级项（runtime_state=active）同样可编辑，
//   其余高级项需二次确认后只读展示（pending_wire，P1 生效）；
// - 锁定 32 项只读展示当前值、来源与锁定原因（security/contract/cost/geometry）；
// - 搜索按中文名/键/分类/注解/来源；恢复默认走 DELETE；未保存离开提示；
// - `?key=` 深链定位并高亮，未知键回落到设置首页（open_settings 迁移口径）；
// - 「实验功能」分组（R-2）只在 settings.experimental 开启时渲染，改动即时写本机、不走保存流程；
// - 「运行态开关台账」区块（07 协作与治理 T3.1）只在会话 runtime_flags_owner=true 时渲染，
//   非 owner 不渲染、零请求（07 协作与治理 T3.1）。

type DraftValue = FeatureSettingValue | '';
type Draft = Record<string, DraftValue>;

const LEVEL_LABEL: Record<FeatureSettingItem['level'], string> = {
  basic: '基础可调',
  advanced: '高级可调',
  locked: '锁定'
};

const LOCK_REASON_LABEL: Record<FeatureSettingLockReason, string> = {
  security: '安全限额',
  contract: '契约约束',
  cost: '成本保护',
  geometry: '布局几何'
};

const RUNTIME_STATE_LABEL: Record<FeatureSettingItem['runtime_state'], string> = {
  active: '已生效',
  display_only: '仅展示',
  pending_wire: '待接入（P1 生效）'
};

const SETTING_ID_PREFIX = 'setting-';

function settingDomId(key: string): string {
  return `${SETTING_ID_PREFIX}${key}`;
}

function formatValue(value: FeatureSettingValue, item: FeatureSettingItem): string {
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  return item.unit ? `${value} ${item.unit}` : String(value);
}

function describeSaveError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = (error.details as { code?: string } | undefined)?.code;
    switch (code) {
      case 'FEATURE_SETTING_UNKNOWN':
        return '包含未知设置项，请刷新后重试';
      case 'FEATURE_SETTING_READONLY':
        return '包含已锁定项，无法保存';
      case 'FEATURE_SETTING_NOT_WIRED':
        return '该设置尚未接入运行时（P1 生效）';
      case 'FEATURE_SETTING_ADVANCED_REQUIRED':
        return '高级参数需要二次确认';
      case 'FEATURE_SETTING_INVALID':
        return '数值超出允许范围，请按提示修正';
      case FEATURE_SETTINGS_PANEL_DISABLED:
        return '功能设置面板未开启';
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : '保存失败';
}

/**
 * 可编辑判定：已接入运行时（runtime_state=active）且非锁定项。
 * P1 接线后的高级项与基础项同样可改；pending_wire 高级项仍只读展示。
 */
function isEditableItem(item: FeatureSettingItem): boolean {
  return item.runtime_state === 'active' && item.level !== 'locked';
}

function buildDraft(snapshot: FeatureSettingsSnapshot): Draft {
  const draft: Draft = {};
  for (const category of snapshot.categories) {
    for (const item of category.items) {
      if (!isEditableItem(item)) continue;
      draft[item.key] = snapshot.values[item.key] ?? item.default;
    }
  }
  return draft;
}

interface CardProps {
  item: FeatureSettingItem;
  draftValue: DraftValue | undefined;
  dirty: boolean;
  fieldError: string | undefined;
  highlighted: boolean;
  busy: boolean;
  onDraftChange(key: string, value: DraftValue): void;
  onReset(item: FeatureSettingItem): void;
}

function SettingCard({
  item,
  draftValue,
  dirty,
  fieldError,
  highlighted,
  busy,
  onDraftChange,
  onReset
}: CardProps): JSX.Element {
  const editable = isEditableItem(item);
  const currentValue = item.value;
  const range = item.min !== undefined && item.max !== undefined
    ? `${item.min}–${item.max}${item.unit ? ` ${item.unit}` : ''}`
    : undefined;
  const errorId = `setting-error-${item.key}`;

  return (
    <article
      id={settingDomId(item.key)}
      className={`settings-card${dirty ? ' settings-card--dirty' : ''}${highlighted ? ' settings-card--highlight' : ''}`}
      data-highlighted={highlighted ? 'true' : 'false'}
      aria-label={item.label}
    >
      <header className="settings-card__head">
        <div className="settings-card__title-row">
          <h3 className="settings-card__title">{item.label}</h3>
          <span className={`settings-badge settings-badge--${item.level}`}>{LEVEL_LABEL[item.level]}</span>
          {item.overridden && <span className="settings-badge settings-badge--override">已修改</span>}
        </div>
        <code className="settings-card__key">{item.key}</code>
      </header>

      <p className="settings-card__desc">{item.description}</p>
      <p className="settings-card__impact">{item.impact}</p>

      <dl className="settings-card__meta">
        <div><dt>默认</dt><dd>{formatValue(item.default, item)}</dd></div>
        {range && <div><dt>范围</dt><dd>{range}</dd></div>}
        <div><dt>生效</dt><dd>{RUNTIME_STATE_LABEL[item.runtime_state]}</dd></div>
        {item.lock_reason && (
          <div><dt>锁定原因</dt><dd>{LOCK_REASON_LABEL[item.lock_reason]}</dd></div>
        )}
        <div><dt>来源</dt><dd><code>{item.source}</code></dd></div>
      </dl>

      <div className="settings-card__control">
        {editable && item.type === 'boolean' && (
          <>
            <label className="settings-card__switch">
              <input
                id={`setting-input-${item.key}`}
                type="checkbox"
                checked={draftValue === true}
                disabled={busy}
                onChange={(event) => onDraftChange(item.key, event.target.checked)}
              />
              <span>{formatValue(currentValue, item)}</span>
            </label>
            <span className="settings-card__hint">保存后对新请求生效</span>
          </>
        )}
        {editable && item.type === 'number' && (
          <>
            <label className="settings-card__field" htmlFor={`setting-input-${item.key}`}>
              当前值
              <input
                id={`setting-input-${item.key}`}
                type="number"
                inputMode="numeric"
                min={item.min}
                max={item.max}
                step={1}
                value={draftValue === undefined ? String(currentValue) : String(draftValue)}
                disabled={busy}
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? errorId : undefined}
                onChange={(event) => {
                  const raw = event.target.value;
                  onDraftChange(item.key, raw === '' ? '' : Number(raw));
                }}
              />
              {item.unit && <span className="settings-card__unit">{item.unit}</span>}
            </label>
            <span className="settings-card__hint">保存后对新请求生效</span>
          </>
        )}
        {!editable && (
          <p className="settings-card__readonly">
            当前值：<strong>{formatValue(currentValue, item)}</strong>
            {item.level === 'advanced' && item.runtime_state === 'pending_wire' && '　（P1 生效：现在只展示，保存不会改变运行时）'}
            {item.level === 'locked' && item.lock_reason && `　（${LOCK_REASON_LABEL[item.lock_reason]}）`}
          </p>
        )}
      </div>

      {fieldError && <p className="settings-card__error" id={errorId} role="alert">{fieldError}</p>}

      {editable && item.overridden && (
        <footer className="settings-card__footer">
          <button type="button" className="settings-link-button" disabled={busy} onClick={() => onReset(item)}>
            恢复默认
          </button>
        </footer>
      )}
    </article>
  );
}

export interface SettingsPageProps {
  /** 当前会话；只用来取 runtime_flags_owner（owner 才渲染运行态开关台账）。不传 = 非 owner */
  session?: SessionResponse;
}

export function SettingsPage({ session }: SettingsPageProps = {}): JSX.Element {
  const { status, snapshot, error, reload, save, reset } = useFeatureSettings();
  // 运行态开关：这里做「半边开启」的只读提示与失败重试；owner 的台账区块见 RuntimeFlagsLedgerSection（T3.1）
  const runtimeFlags = useSyncExternalStore(subscribeRuntimeFlags, getRuntimeFlagsState, getRuntimeFlagsState);
  const halfOpenWarnings = useMemo(
    () => selectHalfOpenWarnings(runtimeFlags.warnings),
    [runtimeFlags.warnings]
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const keyParam = searchParams.get('key');

  const [draft, setDraft] = useState<Draft>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmAdvanced, setConfirmAdvanced] = useState(false);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);

  const appliedSnapshot = useRef<FeatureSettingsSnapshot | null>(null);
  const handledDeepLink = useRef<string | null>(null);
  // 单项恢复默认会触发快照更新：只重置该键，保留其他未保存草稿
  const pendingReset = useRef<string | null>(null);

  // 服务端快照变化（首次加载、保存、重置）后重置草稿；未保存的编辑只存在本地。
  // 用 layout effect 保证草稿在首屏提交时就位，避免慢机下首帧内输入被随后的被动 effect 覆盖。
  useLayoutEffect(() => {
    if (status !== 'ready' || !snapshot || appliedSnapshot.current === snapshot) return;
    appliedSnapshot.current = snapshot;
    const resetKey = pendingReset.current;
    pendingReset.current = null;
    setDraft((prev) => {
      const next = buildDraft(snapshot);
      if (!resetKey) return next;
      for (const key of Object.keys(next)) {
        if (key !== resetKey && key in prev) next[key] = prev[key] as DraftValue;
      }
      return next;
    });
    setFieldErrors({});
  }, [status, snapshot]);

  const allItems = useMemo(
    () => (snapshot ? snapshot.categories.flatMap((category) => category.items) : []),
    [snapshot]
  );
  const basicItems = useMemo(() => allItems.filter((item) => item.level === 'basic'), [allItems]);
  const advancedItems = useMemo(() => allItems.filter((item) => item.level === 'advanced'), [allItems]);
  const lockedItems = useMemo(() => allItems.filter((item) => item.level === 'locked'), [allItems]);
  const editableItems = useMemo(() => allItems.filter(isEditableItem), [allItems]);

  const categoryOf = useMemo(() => {
    const map = new Map<string, string>();
    if (snapshot) {
      for (const category of snapshot.categories) {
        for (const item of category.items) map.set(item.key, category.label);
      }
    }
    return map;
  }, [snapshot]);

  const dirtyKeys = useMemo(() => {
    if (!snapshot) return [];
    return editableItems
      .filter((item) => {
        const next = draft[item.key];
        if (next === undefined) return false;
        return next !== (snapshot.values[item.key] ?? item.default);
      })
      .map((item) => item.key);
  }, [snapshot, editableItems, draft]);
  const dirty = dirtyKeys.length > 0;

  // 未保存离开提示：刷新/关闭标签页触发浏览器原生确认
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  // ?key= 深链：已知键滚动并高亮；未知键回落到设置首页
  useEffect(() => {
    if (!keyParam || status !== 'ready' || !snapshot) return;
    if (handledDeepLink.current === keyParam) return;
    handledDeepLink.current = keyParam;
    const key = resolveSettingsKey(keyParam);
    if (!key) {
      setSearchParams({}, { replace: true });
      return;
    }
    setHighlightKey(key);
    document.getElementById(settingDomId(key))?.scrollIntoView?.({ block: 'center' });
    const timer = window.setTimeout(() => setHighlightKey(null), 2400);
    return () => window.clearTimeout(timer);
  }, [keyParam, status, snapshot, setSearchParams]);

  const updateDraft = useCallback((key: string, value: DraftValue) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setNotice('');
  }, []);

  function collectChanges(): { changes: Record<string, FeatureSettingValue>; errors: Record<string, string> } {
    const changes: Record<string, FeatureSettingValue> = {};
    const errors: Record<string, string> = {};
    if (!snapshot) return { changes, errors };
    for (const item of editableItems) {
      const next = draft[item.key];
      if (next === undefined) continue;
      const current = snapshot.values[item.key] ?? item.default;
      if (next === current) continue;
      if (next === '') {
        errors[item.key] = '请输入数值';
        continue;
      }
      if (item.type === 'number') {
        if (typeof next !== 'number' || !Number.isFinite(next)) {
          errors[item.key] = '请输入有效数字';
          continue;
        }
        if (item.min !== undefined && next < item.min) {
          errors[item.key] = `不能小于 ${item.min}${item.unit ? ` ${item.unit}` : ''}`;
          continue;
        }
        if (item.max !== undefined && next > item.max) {
          errors[item.key] = `不能大于 ${item.max}${item.unit ? ` ${item.unit}` : ''}`;
          continue;
        }
      }
      changes[item.key] = next;
    }
    return { changes, errors };
  }

  async function handleSave(): Promise<void> {
    if (!snapshot || dirtyKeys.length === 0 || saving) return;
    const { changes, errors } = collectChanges();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setSaveError('有设置项不合法，请按提示修正后再保存');
      return;
    }
    if (Object.keys(changes).length === 0) return;
    // 含已接线的高级项时带上二次确认标记（服务端要求 advanced=true）
    const hasAdvancedChange = Object.keys(changes).some(
      (key) => allItems.find((item) => item.key === key)?.level === 'advanced'
    );
    setSaving(true);
    setSaveError('');
    setNotice('');
    try {
      await save(hasAdvancedChange ? { values: changes, advanced: true } : { values: changes });
      setNotice('已保存；设置对新请求生效');
    } catch (cause) {
      setSaveError(describeSaveError(cause));
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard(): void {
    if (!snapshot) return;
    setDraft(buildDraft(snapshot));
    setFieldErrors({});
    setSaveError('');
    setNotice('已放弃未保存的修改');
  }

  async function handleReset(item: FeatureSettingItem): Promise<void> {
    if (saving) return;
    pendingReset.current = item.key;
    setSaving(true);
    setSaveError('');
    try {
      await reset(item.key);
      setNotice(`已恢复默认：${item.label}`);
    } catch (cause) {
      pendingReset.current = null;
      setSaveError(describeSaveError(cause));
    } finally {
      setSaving(false);
    }
  }

  const query = keyword.trim().toLowerCase();
  const matches = useCallback((item: FeatureSettingItem): boolean => {
    if (!query) return true;
    const categoryLabel = categoryOf.get(item.key) ?? '';
    return [item.label, item.key, categoryLabel, item.description, item.impact, item.source]
      .some((value) => value.toLowerCase().includes(query));
  }, [query, categoryOf]);

  const visibleBasic = basicItems.filter(matches);
  const visibleAdvanced = advancedItems.filter(matches);
  const visibleLocked = lockedItems.filter(matches);
  const advancedHiddenMatches = !advancedOpen && query ? visibleAdvanced.length : 0;

  function renderGroups(items: FeatureSettingItem[]): JSX.Element[] {
    if (!snapshot) return [];
    return snapshot.categories
      .map((category) => ({
        key: category.key,
        label: category.label,
        items: items.filter((item) => category.items.some((entry) => entry.key === item.key))
      }))
      .filter((group) => group.items.length > 0)
      .map((group) => (
        <div className="settings-group" key={group.key}>
          <h3 className="settings-group__title">{group.label}</h3>
          <div className="settings-group__cards">
            {group.items.map((item) => (
              <SettingCard
                key={item.key}
                item={item}
                draftValue={draft[item.key]}
                dirty={dirtyKeys.includes(item.key)}
                fieldError={fieldErrors[item.key]}
                highlighted={highlightKey === item.key}
                busy={saving}
                onDraftChange={updateDraft}
                onReset={(target) => { void handleReset(target); }}
              />
            ))}
          </div>
        </div>
      ));
  }

  return (
    <main className="settings-page">
      <header className="settings-page__head">
        <div>
          <h1 className="settings-page__title">设置</h1>
          <p className="settings-page__subtitle">
            这里的调整只影响你的账号；保存后对新请求生效，不回溯已有数据。
          </p>
        </div>
        <Link className="settings-page__admin-link" to="/admin">站点设置（后台）</Link>
      </header>

      {/* 运行态开关半边开启提示：只在设置页就地展示，不做全局横幅 */}
      {runtimeFlags.status === 'ready' && halfOpenWarnings.length > 0 && (
        <section className="settings-runtime-flags" aria-labelledby="settings-runtime-flags-title">
          <h2 id="settings-runtime-flags-title">运行态开关提示（{halfOpenWarnings.length}）</h2>
          <p className="settings-runtime-flags__hint">
            以下开关只有一侧生效（服务端开而前端无入口，或环境默认与运行态覆盖不一致），请确认入口是否符合预期。
          </p>
          <ul className="settings-runtime-flags__list">
            {halfOpenWarnings.map((warning) => (
              <li key={`${warning.code}:${warning.flag_key ?? 'global'}`} className="settings-runtime-flags__item">
                <code className="settings-runtime-flags__key">{warning.flag_key ?? '全局'}</code>
                <span className="settings-runtime-flags__message">{warning.message}</span>
                <span className="settings-runtime-flags__code">{warning.code}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {runtimeFlags.status === 'error' && (
        <section className="settings-runtime-flags settings-runtime-flags--offline" role="status">
          <h2>运行态开关未取到</h2>
          <p className="settings-runtime-flags__hint">
            服务端未返回运行态开关快照（{runtimeFlags.error ?? '未知原因'}）；已按本机开关与默认值运行，不影响写作。
          </p>
          <button type="button" className="settings-button" onClick={() => { void fetchRuntimeFlags(); }}>
            重新拉取
          </button>
        </section>
      )}

      {/* owner-only 运行态开关台账：不依赖功能设置快照，故挂在 ready 分支之外 */}
      <RuntimeFlagsLedgerSection owner={session?.runtime_flags_owner === true} />

      {status === 'loading' && <p className="settings-page__status" role="status">正在加载设置</p>}

      {status === 'disabled' && (
        <section className="settings-notice" role="status">
          <h2>功能设置面板未开启</h2>
          <p>服务端开关 FEATURE_SETTINGS_PANEL 处于关闭状态；基础项按默认值运行，暂时不能保存覆盖。</p>
          <Link to="/admin">前往后台站点设置</Link>
        </section>
      )}

      {status === 'error' && (
        <section className="settings-notice settings-notice--error" role="alert">
          <h2>加载设置失败</h2>
          <p>{error ?? '请稍后重试'}</p>
          <button type="button" className="settings-button" onClick={() => { void reload(); }}>重试</button>
        </section>
      )}

      {status === 'ready' && snapshot && (
        <>
          <div className="settings-toolbar">
            <label className="settings-search" htmlFor="settings-search-input">
              搜索设置
              <input
                id="settings-search-input"
                type="search"
                placeholder="中文名、键名、分类或来源…"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </label>
            <div className="settings-toolbar__actions">
              <span className="settings-toolbar__dirty" role="status" aria-live="polite">
                {dirty ? `${dirtyKeys.length} 项未保存` : '没有未保存的修改'}
              </span>
              <button type="button" className="settings-button settings-button--primary" disabled={!dirty || saving} onClick={() => { void handleSave(); }}>
                {saving ? '保存中…' : '保存更改'}
              </button>
              <button type="button" className="settings-button" disabled={!dirty || saving} onClick={handleDiscard}>
                放弃修改
              </button>
            </div>
          </div>

          {notice && <p className="settings-feedback" role="status">{notice}</p>}
          {saveError && <p className="settings-feedback settings-feedback--error" role="alert">{saveError}</p>}

          <section className="settings-section" aria-labelledby="settings-basic-title">
            <h2 id="settings-basic-title">基础可调（{visibleBasic.length}）</h2>
            <p className="settings-section__hint">直接编辑后点「保存更改」，只提交基础项。</p>
            {visibleBasic.length > 0 ? renderGroups(visibleBasic) : <p className="settings-empty">没有匹配的基础设置</p>}
          </section>

          <section className="settings-section" aria-labelledby="settings-advanced-title">
            <h2 id="settings-advanced-title">高级可调（{advancedItems.length}）</h2>
            {!advancedOpen && (
              <div className="settings-advanced-gate">
                <p>高级参数影响成本、等待时间与存储。P0 阶段只读展示，需要先开启才能查看。</p>
                {!confirmAdvanced && (
                  <button type="button" className="settings-button" onClick={() => setConfirmAdvanced(true)}>
                    开启高级参数
                  </button>
                )}
                {confirmAdvanced && (
                  <div className="settings-confirm" role="alertdialog" aria-label="开启高级参数确认">
                    <p>确认开启高级参数？本次开启只对当前浏览器会话有效，不会写入服务端。</p>
                    <div className="settings-confirm__actions">
                      <button
                        type="button"
                        className="settings-button settings-button--primary"
                        onClick={() => { setAdvancedOpen(true); setConfirmAdvanced(false); }}
                      >
                        确认开启
                      </button>
                      <button type="button" className="settings-button" onClick={() => setConfirmAdvanced(false)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}
                {advancedHiddenMatches > 0 && (
                  <p className="settings-section__hint">有 {advancedHiddenMatches} 项高级参数匹配当前搜索，开启后可查看。</p>
                )}
              </div>
            )}
            {advancedOpen && (
              <>
                <div className="settings-advanced-gate">
                  <p>已开启高级参数（当前会话有效）。P0 只读，P1 逐项接入后开放编辑。</p>
                  <button type="button" className="settings-button" onClick={() => setAdvancedOpen(false)}>收起高级参数</button>
                </div>
                {visibleAdvanced.length > 0 ? renderGroups(visibleAdvanced) : <p className="settings-empty">没有匹配的高级设置</p>}
              </>
            )}
          </section>

          <section className="settings-section" aria-labelledby="settings-locked-title">
            <h2 id="settings-locked-title">锁定项（{visibleLocked.length}）</h2>
            <p className="settings-section__hint">锁定项只读：显示当前值、来源与锁定原因。</p>
            {visibleLocked.length > 0 ? renderGroups(visibleLocked) : <p className="settings-empty">没有匹配的锁定项</p>}
          </section>

          <ExperimentalFeaturesSection />
        </>
      )}
    </main>
  );
}

export default SettingsPage;
