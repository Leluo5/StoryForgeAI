import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import type { ModelBindingScope, ModelFunctionKey, ModelListItem, ModelResolutionSourceScope } from '@storyforge/contracts';
import { listModels } from './model-client';
import {
  deleteBinding,
  getEffective,
  listBindings,
  upsertBinding,
  type EffectiveModelQuery
} from './model-binding-client';
import './model-binding-select.css';

// ───────────────────────────── 模型绑定选择器（模型配置中心 P2 共用） ─────────────────────────────
// 四个入口（模型页内置功能 / 作品级 / Agent 实例 / 工作流实例 / 知识库库务）复用同一组件：
// - 只列出当前作者「启用中」模型目录条目；
// - 「继承」选项表示不设置本级绑定（由上层解析链决定，界面展示生效来源）；
// - 变更时 upsert 绑定，选「继承」且已有绑定时解除；
// - 同时按 effectiveQuery 展示「当前生效模型 + 继承来源 + 回退原因」。

const INHERIT_VALUE = '__inherit__';

export const SOURCE_SCOPE_LABEL: Record<ModelResolutionSourceScope, string> = {
  function: '功能级',
  work: '作品级',
  global: '全局级',
  knowledge_agent: '知识库库务',
  legacy: '旧配置兜底'
};

const FALLBACK_REASON_LABEL: Record<string, string> = {
  model_disabled: '模型已停用',
  model_deleted: '模型已删除',
  binding_missing: '无本级绑定',
  legacy_unmatched: '旧配置无法匹配目录'
};

function fallbackLabel(reason: string): string {
  return FALLBACK_REASON_LABEL[reason] ?? reason;
}

export interface ModelBindingSelectProps {
  scope: ModelBindingScope;
  /** 作品级 / 内置功能级绑定必传；实例级绑定禁止 */
  work_id?: string;
  /** 功能级绑定必传 */
  function_key?: ModelFunctionKey;
  /** Agent / 工作流实例绑定必传；内置功能禁止 */
  target_id?: string;
  /** 生效预览上下文（决定 effective 查询口径） */
  effectiveQuery?: EffectiveModelQuery;
  /** 控件标签 */
  label: string;
  /** 辅助说明 */
  description?: string;
  disabled?: boolean;
}

/**
 * 模型绑定选择器。
 * 选「继承」→ 解除本级绑定；选具体模型 → upsert 本级绑定。
 * 保存成功后刷新生效预览，使「当前生效模型 + 来源」即时一致。
 */
export function ModelBindingSelect({
  scope,
  work_id,
  function_key,
  target_id,
  effectiveQuery,
  label,
  description,
  disabled = false
}: ModelBindingSelectProps): JSX.Element {
  const [models, setModels] = useState<ModelListItem[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [boundModelId, setBoundModelId] = useState<string | null>(null);
  const [bindingId, setBindingId] = useState<string | null>(null);
  const [bindingsLoading, setBindingsLoading] = useState(true);
  const [effective, setEffective] = useState<Awaited<ReturnType<typeof getEffective>> | null>(null);
  const [effectiveLoading, setEffectiveLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  // 当前本级绑定查询参数（按 scope 分支；实例级带 target_id）
  const bindingQuery = useMemo(() => {
    if (scope === 'global' || scope === 'knowledge_agent') return { scope };
    if (scope === 'work') return { scope, ...(work_id ? { work_id } : {}) };
    // scope === 'function'：实例级（target_id）不携带 work_id；内置功能级携带
    return {
      scope,
      ...(target_id ? { target_id } : {}),
      ...(work_id && !target_id ? { work_id } : {}),
      ...(function_key ? { function_key } : {})
    };
  }, [scope, work_id, function_key, target_id]);

  // 加载启用模型目录（只列启用，技术方案 §8）
  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const res = await listModels({ status: 'active', page_size: 100 });
      setModels(res.models);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '模型目录加载失败');
      setModels([]);
    } finally {
      setModelsLoading(false);
    }
  }, []);

  // 加载当前本级绑定（唯一索引保证至多一条）
  const loadBinding = useCallback(async () => {
    setBindingsLoading(true);
    try {
      const res = await listBindings(bindingQuery);
      const current = res.bindings[0] ?? null;
      setBindingId(current?.id ?? null);
      setBoundModelId(current?.model_catalog_id ?? null);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '绑定查询失败');
      setBindingId(null);
      setBoundModelId(null);
    } finally {
      setBindingsLoading(false);
    }
  }, [bindingQuery]);

  // 加载生效预览（来源 + 回退原因）
  const loadEffective = useCallback(async () => {
    setEffectiveLoading(true);
    try {
      const res = await getEffective(effectiveQuery ?? {});
      setEffective(res);
      setError('');
    } catch (cause) {
      // 未配置时后端返回 MODEL_NOT_CONFIGURED；界面展示「未配置」而非报错
      setEffective(null);
    } finally {
      setEffectiveLoading(false);
    }
  }, [effectiveQuery]);

  useEffect(() => {
    void loadModels();
    void loadBinding();
    void loadEffective();
  }, [loadModels, loadBinding, loadEffective]);

  // 只列启用模型（技术方案 §8：前端防御性过滤，不信任后端）
  const activeModels = useMemo(() => models.filter((m) => m.status === 'active'), [models]);

  const selectValue = boundModelId ?? INHERIT_VALUE;

  /** 保存绑定：继承→解除；具体模型→upsert */
  async function handleChange(next: string): Promise<void> {
    if (saving || disabled) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (next === INHERIT_VALUE) {
        if (bindingId) {
          await deleteBinding(bindingId);
          setNotice('已解除本级绑定，改为继承上层配置');
        } else {
          setNotice('当前已是继承状态');
        }
      } else {
        await upsertBinding({
          scope,
          // 实例级（agent / workflow 绑定）禁止携带 work_id（契约 superRefine）；仅内置功能级 / 作品级带
          ...(work_id && scope !== 'global' && scope !== 'knowledge_agent' && !target_id ? { work_id } : {}),
          ...(function_key && scope === 'function' ? { function_key } : {}),
          ...(target_id && scope === 'function' ? { target_id } : {}),
          model_catalog_id: next
        });
        setNotice('绑定已保存');
      }
      await Promise.all([loadBinding(), loadEffective()]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '绑定保存失败');
    } finally {
      setSaving(false);
    }
  }

  const currentModelName = effective?.model_catalog_id
    ? (models.find((m) => m.id === effective.model_catalog_id)?.name ?? effective.model_id)
    : effective?.model_id ?? null;

  return (
    <div className="model-binding" aria-label={label}>
      <div className="model-binding__row">
        <label className="model-binding__label" htmlFor={`mb-${scope}-${function_key ?? target_id ?? work_id ?? 'global'}`}>
          {label}
        </label>
        <select
          id={`mb-${scope}-${function_key ?? target_id ?? work_id ?? 'global'}`}
          className="model-binding__select"
          value={selectValue}
          disabled={disabled || saving || modelsLoading || bindingsLoading}
          onChange={(event) => { void handleChange(event.target.value); }}
        >
          <option value={INHERIT_VALUE}>继承上层（不设置本级）</option>
          {activeModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}（{model.provider} · {model.model_id}）
            </option>
          ))}
        </select>
      </div>

      {description && <p className="model-binding__desc">{description}</p>}

      {/* 生效预览：来源 + 回退原因 */}
      <div className="model-binding__effective">
        <span className="model-binding__effective-key">当前生效</span>
        {effectiveLoading ? (
          <span className="model-binding__effective-value" role="status">解析中…</span>
        ) : effective ? (
          <>
            <span className="model-binding__effective-value">
              {currentModelName ?? effective.model_id}
            </span>
            <span className="model-binding__effective-source" data-source={effective.source_scope}>
              {SOURCE_SCOPE_LABEL[effective.source_scope]}
            </span>
            {effective.source_ref && (
              <span className="model-binding__effective-ref">引用 {effective.source_ref.slice(0, 8)}</span>
            )}
            {effective.fallback_reasons.length > 0 && (
              <ul className="model-binding__fallback">
                {effective.fallback_reasons.map((f, idx) => (
                  <li key={`${f.scope}-${f.reason}-${idx}`}>
                    跳过{SOURCE_SCOPE_LABEL[f.scope as ModelResolutionSourceScope] ?? f.scope}：{fallbackLabel(f.reason)}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <span className="model-binding__effective-value model-binding__effective-value--unset">
            未配置（使用平台默认通道）
          </span>
        )}
      </div>

      {notice && <p className="model-binding__notice" role="status">{notice}</p>}
      {error && <p className="model-binding__error" role="alert">{error}</p>}
    </div>
  );
}
