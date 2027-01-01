import { useRef, useState, type ChangeEvent, type JSX } from 'react';
import { characterImportFileSchema, type CharacterBoardResponse, type CharacterView } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterCreateTools } from './character-create-panel';
import { characterErrorMessage, type CharacterFilters } from './character-state';
import type { CharacterFocusHops } from './character-graph';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';

export type CharacterFilterDimension = 'country_region' | 'faith' | 'faction' | 'race' | 'occupation' | 'age_band';

export interface CharacterDimensionOption {
  value: string;
  label: string;
}

export const CHARACTER_FILTER_DIMENSIONS: { key: CharacterFilterDimension; label: string }[] = [
  { key: 'country_region', label: '国家/地域' },
  { key: 'faith', label: '信仰' },
  { key: 'faction', label: '阵营' },
  { key: 'race', label: '种族' },
  { key: 'occupation', label: '职业' },
  { key: 'age_band', label: '年龄段' }
];

export type CharacterViewMode = 'canvas' | 'list' | 'archive';

/** ego 聚焦控件（卷 S4 · D-8）：进入/退出与跳数，纯界面状态，不写回视图筛选 */
export interface CharacterFocusControls {
  /** 当前聚焦中心名；null = 未聚焦（全图） */
  centerName: string | null;
  hops: CharacterFocusHops;
  /** 当前是否有选中角色可作为聚焦中心 */
  canFocus: boolean;
  onToggle: () => void;
  onHopsChange: (hops: CharacterFocusHops) => void;
}

/** 批次 2 T2.2：视图切换控件（当前视图 / 成员数 / 管理入口） */
export interface CharacterViewControls {
  views: CharacterView[];
  /** 当前视图；null 表示尚未选中（无可用视图） */
  viewId: string | null;
  memberCount: number;
  busy: boolean;
  /** 切换视图（store.switchView：切换前强制 flush 待保存筛选） */
  onSwitch: (viewId: string) => void;
  /** 打开视图管理面板（新建 / 重命名 / 删除 / 成员） */
  onOpenManager: () => void;
}

/** M2：自动布局控件（仅画布视图渲染；点击触发力导向布局并走既有保存路径） */
export interface CharacterAutoLayoutControls {
  busy: boolean;
  /** 上次执行结果提示；空串不渲染 */
  notice: string;
  onRun: () => void;
}

interface Props {
  view: CharacterViewMode;
  onView: (view: CharacterViewMode) => void;
  /** 视图切换与管理入口（批次 2：多视图闭环） */
  viewControls: CharacterViewControls;
  workId: string;
  client: CharacterClient;
  /** 导入提交成功后刷新版图 */
  onImported?: (() => void) | undefined;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onReset: () => void;
  /** 自动布局控件（M2）；缺省不渲染入口按钮 */
  autoLayout?: CharacterAutoLayoutControls | undefined;
  keyword: string;
  onKeyword: (value: string) => void;
  filters: CharacterFilters;
  dimensionOptions: Record<CharacterFilterDimension, CharacterDimensionOption[]>;
  onDimensionChange: (dim: CharacterFilterDimension, value: string) => void;
  /** 标签过滤候选项（来自知识库档案标签；为空时控件禁用并说明） */
  tagOptions: string[];
  onTagAdd: (tag: string) => void;
  onTagRemove: (tag: string) => void;
  onTagModeChange: (mode: 'any' | 'all') => void;
  onProtectNeighborsChange: (checked: boolean) => void;
  onClearTags: () => void;
  /** ego 聚焦控件；缺省不渲染（列表/归档视图与旧调用方不受影响） */
  focus?: CharacterFocusControls | undefined;
  resultCount: number;
  busy: boolean;
  /** 打开 AI 建图面板（M4-T8） */
  onOpenMapAi: () => void;
  /** AI 建图入口是否可用（character.map，默认关闭）；非 true 时不渲染入口按钮 */
  mapAiEnabled?: boolean | undefined;
  /** 打开子图预览面板（M3c-7：阵营切片策略 D 入口）；缺省不渲染入口按钮 */
  onOpenSubgraphPreview?: (() => void) | undefined;
  /** 打开关系类型管理面板（批次 3 T3.5：停用 / 恢复 / 删除）；缺省不渲染入口按钮 */
  onOpenRelationTypes?: (() => void) | undefined;
  /** 当前版图角色（新建关系时选择两端）；缺省为空 */
  characters?: CharacterBoardResponse['characters'];
  /** 当前视图：新建角色后补入该视图成员 */
  viewId?: string | null;
  /** 新建角色 / 关系成功后刷新版图 */
  onCreated?: (() => void) | undefined;
}

type ImportFile = Awaited<ReturnType<CharacterClient['exportFile']>>;
type ImportPreview = Awaited<ReturnType<CharacterClient['previewImport']>>;

/** 角色包导入单文件上限（MB）：注册表 character.import_max_mb 的默认值，作者覆盖优先 */
const IMPORT_MAX_MB = 5;
const DUPLICATE_ACTION_LABELS = {
  create: '新建（保留为重名角色）',
  merge: '合并到已有角色',
  keep_independent: '保持独立'
} as const;

interface ResolutionDraft {
  action: 'create' | 'merge' | 'keep_independent';
  target: string | undefined;
}

/** 导出下载 + 导入校验 / 冲突预览 / resolution 选择 / commit 二次确认（T41） */
function CharacterPortability({ workId, client, onImported }: { workId: string; client: CharacterClient; onImported?: (() => void) | undefined }): JSX.Element {
  // W28 P1：导入体积上限读运行时生效值（作者覆盖优先，未覆盖用注册表默认 5 MB）
  const importMaxMb = useFeatureSettingNumber('character.import_max_mb', IMPORT_MAX_MB);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<ImportFile | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [resolutions, setResolutions] = useState<Record<string, ResolutionDraft>>({});
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const idempotencyRef = useRef(crypto.randomUUID());
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleExport(): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const exported = await client.exportFile(workId);
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement('a');
      anchor.href = url;
      anchor.download = `characters-${workId}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setNotice(`已导出 ${exported.characters.length} 个角色`);
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    setError('');
    setNotice('');
    setPreview(null);
    setResolutions({});
    if (picked.size > importMaxMb * 1024 * 1024) {
      setError(`导入文件超过 ${importMaxMb} MB 上限`);
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await picked.text());
    } catch {
      setError('导入文件不是合法 JSON');
      return;
    }
    const parsed = characterImportFileSchema.safeParse(raw);
    if (!parsed.success) {
      setError(`导入文件校验未通过：${parsed.error.issues[0]?.message ?? '格式不符'}`);
      return;
    }
    setFile(parsed.data);
    setBusy(true);
    try {
      const result = await client.previewImport(workId, parsed.data, crypto.randomUUID());
      setPreview(result);
      setNotice(`预览完成：${result.summary.characters} 个角色 / ${result.summary.relations} 条关系，${result.conflicts.length} 个冲突`);
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const duplicateLocalIds = preview
    ? [...new Set(preview.conflicts.filter((conflict) => conflict.type === 'character_duplicate' && conflict.local_id).map((conflict) => conflict.local_id!))]
    : [];
  const missingResolution = duplicateLocalIds.filter((localId) => !resolutions[localId]);
  const mergeMissingTarget = duplicateLocalIds.some((localId) => resolutions[localId]?.action === 'merge' && !resolutions[localId]?.target);
  const duplicateMatches = (localId: string) => preview?.conflicts.find((conflict) => conflict.local_id === localId)?.matches ?? [];

  async function handleCommit(): Promise<void> {
    if (!file || !preview) return;
    if (missingResolution.length > 0) {
      setError(`还有 ${missingResolution.length} 个重复角色未选择处理方式`);
      return;
    }
    if (mergeMissingTarget) {
      setError('合并需要指定目标角色');
      return;
    }
    if (mode === 'replace' && !confirmOverwrite) {
      setError('覆盖导入需要先勾选确认；建议先导出当前角色数据');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await client.commitImport(workId, {
        preview_job_id: preview.preview_job_id,
        idempotency_key: idempotencyRef.current,
        mode,
        confirm_overwrite: mode === 'replace' ? confirmOverwrite : false,
        file,
        resolutions: duplicateLocalIds.map((localId) => {
          const draft = resolutions[localId]!;
          return draft.action === 'merge'
            ? { local_id: localId, action: draft.action, target_character_id: draft.target! }
            : { local_id: localId, action: draft.action };
        })
      });
      setNotice('导入完成');
      setPreview(null);
      setFile(null);
      setResolutions({});
      setConfirmOverwrite(false);
      idempotencyRef.current = crypto.randomUUID();
      onImported?.();
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="character-toolbar-group character-portability" role="group" aria-label="导入导出">
      <button type="button" onClick={() => void handleExport()} disabled={busy}>导出角色</button>
      <label className="character-import-label" htmlFor="character-import-file">导入角色</label>
      <input ref={inputRef} id="character-import-file" type="file" accept="application/json,.json" disabled={busy}
        onChange={(event) => void handleFileChange(event)} />
      {error ? <p className="character-error" role="alert">{error}</p> : null}
      {notice ? <p className="character-notice" role="status">{notice}</p> : null}
      {preview ? (
        <div className="character-import-preview" role="group" aria-label="导入冲突预览">
          <ul className="character-import-summary">
            <li>角色 {preview.summary.characters}</li>
            <li>关系 {preview.summary.relations}</li>
            <li>成长事件 {preview.summary.growth_events}</li>
            <li>视图 {preview.summary.views}</li>
            <li>冲突 {preview.conflicts.length}</li>
            <li>丢弃锚点 {preview.summary.discarded_anchors}</li>
          </ul>
          {duplicateLocalIds.map((localId) => (
            <div key={localId} className="character-import-conflict" data-import-local-id={localId}>
              <span>重复角色：{duplicateMatches(localId).map((match) => match.name).join('、') || localId}</span>
              <label>
                处理方式
                <select
                  aria-label={`重复角色 ${localId} 的处理方式`}
                  value={resolutions[localId]?.action ?? ''}
                  onChange={(event) => {
                    const action = event.target.value as ResolutionDraft['action'];
                    setResolutions((current) => ({
                      ...current,
                      [localId]: action === 'merge'
                        ? { action, target: current[localId]?.target ?? duplicateMatches(localId)[0]?.character_id }
                        : { action, target: undefined }
                    }));
                  }}
                >
                  <option value="">请选择</option>
                  <option value="create">{DUPLICATE_ACTION_LABELS.create}</option>
                  <option value="merge">{DUPLICATE_ACTION_LABELS.merge}</option>
                  <option value="keep_independent">{DUPLICATE_ACTION_LABELS.keep_independent}</option>
                </select>
              </label>
              {resolutions[localId]?.action === 'merge' ? (
                <label>
                  目标角色
                  <select
                    aria-label={`重复角色 ${localId} 的合并目标`}
                    value={resolutions[localId]?.target ?? ''}
                    onChange={(event) => setResolutions((current) => ({
                      ...current,
                      [localId]: { action: 'merge', target: event.target.value }
                    }))}
                  >
                    {(duplicateMatches(localId) ?? []).map((match) => (
                      <option key={match.character_id} value={match.character_id}>{match.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ))}
          <label>
            导入模式
            <select aria-label="导入模式" value={mode} onChange={(event) => setMode(event.target.value as 'merge' | 'replace')}>
              <option value="merge">合并导入</option>
              <option value="replace">覆盖导入</option>
            </select>
          </label>
          {mode === 'replace' ? (
            <label className="character-import-overwrite">
              <input type="checkbox" checked={confirmOverwrite} onChange={(event) => setConfirmOverwrite(event.target.checked)} />
              确认覆盖当前角色数据（建议先导出备份）
            </label>
          ) : null}
          <button type="button" onClick={() => void handleCommit()} disabled={busy}>提交导入</button>
        </div>
      ) : null}
    </div>
  );
}

/** 角色版图工具栏：缩放 / 视图切换 / 关键词与六维筛选 / 导入导出（T33 / T34 / T41） */
export function CharacterToolbar(props: Props): JSX.Element {
  const currentView = props.viewControls.views.find((view) => view.id === props.viewControls.viewId) ?? null;
  return (
    <div className="character-toolbar" role="toolbar" aria-label="角色版图工具栏">
      <div className="character-toolbar-group" role="group" aria-label="缩放">
        <button type="button" onClick={props.onZoomOut} aria-label="缩小画布" disabled={props.busy}>−</button>
        <output className="character-zoom" aria-label="当前缩放">{Math.round(props.zoom * 100)}%</output>
        <button type="button" onClick={props.onZoomIn} aria-label="放大画布" disabled={props.busy}>+</button>
        <button type="button" onClick={props.onFit} disabled={props.busy}>适应视图</button>
        <button type="button" onClick={props.onReset} disabled={props.busy}>复位</button>
      </div>
      {/* M2：自动布局——d3-force 无头计算 + 既有布局保存路径；仅画布视图渲染 */}
      {props.view === 'canvas' && props.autoLayout ? (
        <div className="character-toolbar-group" role="group" aria-label="自动布局">
          <button
            type="button"
            onClick={props.autoLayout.onRun}
            disabled={props.busy || props.autoLayout.busy}
          >
            自动布局
          </button>
          {props.autoLayout.notice ? (
            <span className="character-autolayout-notice" role="status">{props.autoLayout.notice}</span>
          ) : null}
        </div>
      ) : null}
      <div className="character-toolbar-group" role="group" aria-label="视图切换">
        <button type="button" aria-pressed={props.view === 'canvas'} onClick={() => props.onView('canvas')}>画布</button>
        <button type="button" aria-pressed={props.view === 'list'} onClick={() => props.onView('list')}>列表</button>
        <button type="button" aria-pressed={props.view === 'archive'} onClick={() => props.onView('archive')}>归档</button>
      </div>
      {/* 批次 2 T2.2：角色视图（切换 / 当前成员数 / 管理入口），默认视图在选项上带「默认」标识 */}
      <div className="character-toolbar-group character-view-switch" role="group" aria-label="角色视图">
        <label htmlFor="character-view-select">
          视图
          <select
            id="character-view-select"
            value={props.viewControls.viewId ?? ''}
            disabled={props.viewControls.busy || props.viewControls.views.length === 0}
            onChange={(event) => props.viewControls.onSwitch(event.target.value)}
          >
            {props.viewControls.views.length === 0 ? <option value="">暂无视图</option> : null}
            {props.viewControls.views.map((view) => (
              <option key={view.id} value={view.id}>
                {view.is_default ? `${view.name}（默认）` : view.name}
              </option>
            ))}
          </select>
        </label>
        <span className="character-view-current" role="status" data-view-id={props.viewControls.viewId ?? ''}>
          {currentView ? currentView.name : '未选择视图'} · {props.viewControls.memberCount} 个成员
        </span>
        <button type="button" onClick={props.viewControls.onOpenManager} disabled={props.viewControls.busy}>
          视图管理
        </button>
      </div>
      {/* 批次 3 T3.5：关系类型管理（内置可停用不可删，被引用不可删按后端口径提示） */}
      {props.onOpenRelationTypes ? (
        <div className="character-toolbar-group" role="group" aria-label="关系类型管理">
          <button type="button" onClick={props.onOpenRelationTypes}>关系类型</button>
        </div>
      ) : null}
      {/* M4-T8：character.map 关闭时不渲染入口（避免出现点了必失败的按钮） */}
      {props.mapAiEnabled === true ? (
        <div className="character-toolbar-group" role="group" aria-label="AI 建图">
          <button type="button" onClick={props.onOpenMapAi}>AI 建图</button>
        </div>
      ) : null}
      {/* M3c-7：子图预览（只读），阵营切片在面板内多选 */}
      {props.onOpenSubgraphPreview ? (
        <div className="character-toolbar-group" role="group" aria-label="子图预览">
          <button type="button" onClick={props.onOpenSubgraphPreview}>子图预览</button>
        </div>
      ) : null}
      <CharacterCreateTools
        workId={props.workId}
        viewId={props.viewId ?? null}
        client={props.client}
        characters={props.characters ?? []}
        onCreated={props.onCreated ?? (() => {})}
      />
      <CharacterPortability workId={props.workId} client={props.client} onImported={props.onImported} />
      <div className="character-toolbar-group character-search" role="group" aria-label="筛选">
        <label htmlFor="character-keyword-input">搜索</label>
        <input
          id="character-keyword-input"
          type="search"
          value={props.keyword}
          placeholder="姓名 / 六维属性"
          onChange={(event) => props.onKeyword(event.target.value)}
        />
        {CHARACTER_FILTER_DIMENSIONS.map((dim) => (
          <label key={dim.key} htmlFor={`character-filter-${dim.key}`}>
            {dim.label}
            <select
              id={`character-filter-${dim.key}`}
              data-character-dim={dim.key}
              value={props.filters[dim.key] ?? 'all'}
              onChange={(event) => props.onDimensionChange(dim.key, event.target.value)}
            >
              <option value="all">全部</option>
              {props.dimensionOptions[dim.key].map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        ))}
        <span className="character-search-count" role="status">{props.resultCount} 个结果</span>
      </div>
      {/* 卷 S2 §六：图谱 UI 标签过滤（any/all + 硬邻居保护 + 清除） */}
      <div className="character-toolbar-group character-tags" role="group" aria-label="标签过滤">
        <span className="character-tags-label">标签过滤</span>
        {(props.filters.tags ?? []).map((tag) => (
          <span key={tag} className="character-tag-chip">
            {tag}
            <button
              type="button"
              className="character-tag-chip__remove"
              aria-label={`移除标签 ${tag}`}
              onClick={() => props.onTagRemove(tag)}
            >
              ×
            </button>
          </span>
        ))}
        <label htmlFor="character-tag-add">
          添加标签
          <select
            id="character-tag-add"
            aria-label="添加标签"
            value=""
            disabled={props.tagOptions.length === 0}
            onChange={(event) => props.onTagAdd(event.target.value)}
          >
            <option value="">{props.tagOptions.length > 0 ? '选择标签…' : '暂无可过滤标签'}</option>
            {props.tagOptions
              .filter((tag) => !(props.filters.tags ?? []).includes(tag))
              .map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
        </label>
        <label htmlFor="character-tag-mode">
          模式
          <select
            id="character-tag-mode"
            aria-label="标签匹配模式"
            value={props.filters.tag_mode ?? 'any'}
            onChange={(event) => props.onTagModeChange(event.target.value === 'all' ? 'all' : 'any')}
          >
            <option value="any">包含任一</option>
            <option value="all">包含全部</option>
          </select>
        </label>
        <label className="character-tag-protect">
          <input
            type="checkbox"
            checked={props.filters.protect_hard_neighbors !== false}
            onChange={(event) => props.onProtectNeighborsChange(event.target.checked)}
          />
          始终显示硬关系邻居
        </label>
        {(props.filters.tags ?? []).length > 0 ? (
          <>
            <button type="button" onClick={props.onClearTags}>清除</button>
            {props.resultCount === 0 ? <span className="character-tags-empty" role="status">无匹配节点</span> : null}
          </>
        ) : null}
      </div>
      {/* 卷 S4 · D-8：ego 聚焦（以选中为中心 / 退出恢复全图 / 1–2 跳） */}
      {props.focus ? (
        <div className="character-toolbar-group character-focus" role="group" aria-label="ego 聚焦">
          <span className="character-focus-label">聚焦</span>
          {props.focus.centerName ? (
            <>
              <span className="character-focus-center" role="status">以「{props.focus.centerName}」为中心</span>
              <button type="button" onClick={props.focus.onToggle}>退出聚焦</button>
            </>
          ) : (
            <button type="button" disabled={!props.focus.canFocus} onClick={props.focus.onToggle}>
              以选中为中心
            </button>
          )}
          <label htmlFor="character-focus-hops">
            跳数
            <select
              id="character-focus-hops"
              aria-label="聚焦跳数"
              value={props.focus.hops}
              disabled={!props.focus.centerName}
              onChange={(event) => props.focus?.onHopsChange(event.target.value === '2' ? 2 : 1)}
            >
              <option value={1}>1 跳</option>
              <option value={2}>2 跳</option>
            </select>
          </label>
        </div>
      ) : null}
    </div>
  );
}
