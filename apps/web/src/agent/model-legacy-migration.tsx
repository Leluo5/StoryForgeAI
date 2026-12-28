import { useEffect, useState, type JSX } from 'react';
import type {
  ModelLegacyReportItem,
  ModelLegacyReportResponse,
  ModelLegacyUnmatchedReason,
  ModelFunctionKey
} from '@storyforge/contracts';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { getLegacyReport, upsertBinding } from './model-binding-client';
import './model-legacy-migration.css';

// ───────────────────────────── 旧配置迁移报告（模型配置中心 P4） ─────────────────────────────
// 门控：MODEL_CONFIG_CENTER（service-only 键）关闭时整块不渲染、零请求。
// 报告只读：列出旧模型值（agent.model_id / workflow.llm_config.model / site_config.llm_config.model）
// 与模型目录匹配情况；匹配项可一键「创建绑定」（复用 upsertBinding），未匹配项不提供写入口。

const SOURCE_LABEL: Record<ModelLegacyReportItem['source'], string> = {
  agent: 'Agent 实例',
  workflow: '工作流实例',
  global: '旧全局配置'
};

const UNMATCHED_REASON_TEXT: Record<ModelLegacyUnmatchedReason, string> = {
  model_id_not_found: '模型目录中没有该模型',
  model_inactive: '模型已停用',
  legacy_value_invalid: '旧配置值无效'
};

const EMPTY_REPORT: ModelLegacyReportResponse = { items: [], matched_count: 0, unmatched_count: 0 };

/**
 * 旧配置迁移报告区块。
 * 未开启 MODEL_CONFIG_CENTER 时返回 null（保持现有界面行为）。
 */
export function ModelLegacyMigration(): JSX.Element | null {
  const enabled = readServiceOnlyFlag('MODEL_CONFIG_CENTER');
  const [report, setReport] = useState<ModelLegacyReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [actionMessage, setActionMessage] = useState('');

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void getLegacyReport()
      .then((data) => {
        if (cancelled) return;
        setReport(data);
      })
      .catch(() => {
        if (cancelled) return;
        setError('旧配置迁移报告加载失败');
        setReport(EMPTY_REPORT);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (!enabled) return null;

  /** 迁移确认：匹配项一键创建对应层级绑定（复用 upsertBinding） */
  async function handleMigrate(item: ModelLegacyReportItem): Promise<void> {
    if (!item.matched_catalog_id) return;
    setBusyId(item.id);
    setActionMessage('');
    try {
      if (item.source === 'agent' || item.source === 'workflow') {
        const functionKey: ModelFunctionKey = item.source;
        await upsertBinding({
          scope: 'function',
          function_key: functionKey,
          target_id: item.id,
          model_catalog_id: item.matched_catalog_id
        });
      } else {
        await upsertBinding({
          scope: 'global',
          model_catalog_id: item.matched_catalog_id
        });
      }
      setActionMessage(`已为「${item.label ?? SOURCE_LABEL[item.source]}」创建模型绑定`);
    } catch {
      setActionMessage('创建绑定失败，请重试');
    } finally {
      setBusyId('');
    }
  }

  return (
    <section className="model-legacy-migration" aria-label="旧配置迁移报告">
      <h3 className="model-legacy-migration__title">旧配置迁移报告</h3>
      <p className="model-legacy-migration__hint">
        旧模型字段仅在未配置新绑定时参与解析；匹配项可一键创建绑定，未匹配项保留旧配置并在下方提示。
      </p>

      {loading ? (
        <p className="model-legacy-migration__empty">正在加载旧配置…</p>
      ) : error ? (
        <p className="model-legacy-migration__error">{error}</p>
      ) : report && report.items.length > 0 ? (
        <>
          <p className="model-legacy-migration__summary">
            可迁移 <strong>{report.matched_count}</strong> 项 / 未匹配{' '}
            <strong>{report.unmatched_count}</strong> 项
          </p>
          <table className="model-legacy-migration__table">
            <thead>
              <tr>
                <th scope="col">来源</th>
                <th scope="col">名称</th>
                <th scope="col">旧模型值</th>
                <th scope="col">匹配状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {report.items.map((item) => (
                <tr key={`${item.source}:${item.id}`}>
                  <td>{SOURCE_LABEL[item.source]}</td>
                  <td>{item.label ?? '—'}</td>
                  <td className="model-legacy-migration__model">
                    {item.legacy_model_id === '' ? '（空值）' : item.legacy_model_id}
                  </td>
                  <td>
                    {item.match_status === 'matched' ? (
                      <span className="model-legacy-migration__status model-legacy-migration__status--ok">
                        {item.matched_model_id ?? item.legacy_model_id}
                      </span>
                    ) : (
                      <span className="model-legacy-migration__status model-legacy-migration__status--warn">
                        {item.unmatched_reason ? UNMATCHED_REASON_TEXT[item.unmatched_reason] : '未匹配'}
                      </span>
                    )}
                  </td>
                  <td>
                    {item.match_status === 'matched' && item.matched_catalog_id ? (
                      <button
                        type="button"
                        className="model-legacy-migration__migrate"
                        aria-label={`为${item.label ?? SOURCE_LABEL[item.source]}创建绑定`}
                        disabled={busyId === item.id}
                        onClick={() => void handleMigrate(item)}
                      >
                        {busyId === item.id ? '创建中…' : '创建绑定'}
                      </button>
                    ) : (
                      <span className="model-legacy-migration__none">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {actionMessage ? <p className="model-legacy-migration__action">{actionMessage}</p> : null}
        </>
      ) : (
        <p className="model-legacy-migration__empty">暂无可迁移的旧配置。</p>
      )}
    </section>
  );
}
