import { useCallback, useEffect, useState, type JSX } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { AgentVersionSummary, AiToolListItem, AgentPlatform } from '@storyforge/contracts';
import {
  getAgentDetail,
  updateAgent,
  updateTool,
  archiveAgent,
  restoreAgent,
  listAgentVersions,
  rollbackAgent,
  DEFAULT_MODEL_CONFIG,
  type LooseAgentListItem
} from './agent-client';
import { isKnowledgeBindableAgent, splitToolsByGroup } from './knowledge-tool-binding';
import { ModelBindingSelect } from './model-binding-select';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import './agent-detail-page.css';

/** 平台 / 状态中文标签（与 agent-panel 保持一致） */
const PLATFORM_LABEL: Record<AgentPlatform, string> = {
  mock: 'Mock（内置）',
  coze: 'Coze（预留）',
  flowise: 'Flowise（自建）'
};

function statusText(status: LooseAgentListItem['status']): string {
  return status === 'active' ? '启用' : '停用';
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

/** 模型配置编辑表单状态 */
interface ModelEdit {
  modelId: string;
  temperature: string;
  maxTokens: string;
}

/** 工具编辑表单状态（key=tool_id） */
interface ToolEdit {
  toolId: string;
  name: string;
  description: string;
  enabled: boolean;
}

/**
 * 智能体详情页（/agents/:agentId）。
 * 展示：基础常规信息（状态/平台/默认/创建时间等）、已绑定工具列表、模型配置、描述。
 * 模型配置与工具列表均支持就地编辑（PATCH /ai-agents/:id 与 /ai-tools/:toolId）。
 * 全局 Agent 为作者级 legacy 配置，无作品级角色绑定，角色设定模块以空状态占位说明。
 */
export function AgentDetailPage(): JSX.Element {
  const { agentId } = useParams<{ agentId: string }>();
  const [agent, setAgent] = useState<LooseAgentListItem | null>(null);
  const [tools, setTools] = useState<AiToolListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // 编辑状态：null=未编辑；model=模型配置；tool:<tool_id>=对应工具
  const [editing, setEditing] = useState<string | null>(null);
  const [modelEdit, setModelEdit] = useState<ModelEdit | null>(null);
  const [toolEdit, setToolEdit] = useState<ToolEdit | null>(null);
  // 版本历史（T3.1）
  const [versions, setVersions] = useState<AgentVersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [pendingRollback, setPendingRollback] = useState<number | null>(null);
  // 归档/恢复二次确认（避免误操作）
  const [pendingArchive, setPendingArchive] = useState(false);
  // 模型配置中心 P2：实例级模型绑定入口（service-only 键 MODEL_CONFIG_CENTER，默认关）
  const [modelConfigEnabled] = useState(() => readServiceOnlyFlag('MODEL_CONFIG_CENTER'));

  const load = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    try {
      const detail = await getAgentDetail(agentId);
      setAgent(detail.agent);
      setTools(detail.tools);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Agent 详情加载失败');
      setAgent(null);
      setTools([]);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => { void load(); }, [load]);

  const loadVersions = useCallback(async () => {
    if (!agentId) return;
    setVersionsLoading(true);
    try {
      const data = await listAgentVersions(agentId);
      setVersions(data.versions);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '版本历史加载失败');
      setVersions([]);
    } finally {
      setVersionsLoading(false);
    }
  }, [agentId]);

  useEffect(() => { void loadVersions(); }, [loadVersions]);

  /** 刷新详情（编辑成功后调用，保持编辑态关闭） */
  async function refresh(): Promise<void> {
    setEditing(null);
    setModelEdit(null);
    setToolEdit(null);
    await load();
  }

  /** 打开模型配置编辑表单 */
  function startModelEdit(): void {
    if (!agent || busy) return;
    setModelEdit({
      modelId: agent.model_id,
      temperature: String(agent.model_config.temperature ?? 0.7),
      maxTokens: String(agent.model_config.max_tokens ?? 2048)
    });
    setEditing('model');
    setError('');
  }

  /** 打开工具编辑表单 */
  function startToolEdit(tool: AiToolListItem): void {
    if (busy) return;
    setToolEdit({
      toolId: tool.tool_id,
      name: tool.name,
      description: tool.description ?? '',
      enabled: tool.enabled
    });
    setEditing(`tool:${tool.tool_id}`);
    setError('');
  }

  /** 取消编辑 */
  function cancelEdit(): void {
    setEditing(null);
    setModelEdit(null);
    setToolEdit(null);
  }

  /** 保存模型配置 */
  async function saveModelEdit(): Promise<void> {
    if (!agent || !modelEdit || busy) return;
    setBusy('model');
    setError('');
    try {
      await updateAgent(agent.id, {
        model_id: modelEdit.modelId,
        // M4-T6：表单仅编辑 temperature/max_tokens，其余字段取完整默认，避免契约层缺字段 422
        model_config: {
          ...DEFAULT_MODEL_CONFIG,
          temperature: Number(modelEdit.temperature),
          max_tokens: Number(modelEdit.maxTokens)
        }
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '模型配置保存失败');
    } finally {
      setBusy(null);
    }
  }

  /** 保存工具配置 */
  async function saveToolEdit(): Promise<void> {
    if (!toolEdit || busy) return;
    setBusy(`tool:${toolEdit.toolId}`);
    setError('');
    try {
      await updateTool(toolEdit.toolId, {
        name: toolEdit.name,
        description: toolEdit.description === '' ? null : toolEdit.description,
        enabled: toolEdit.enabled
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '工具配置保存失败');
    } finally {
      setBusy(null);
    }
  }

  /** 归档 Agent（二次确认） */
  async function doArchive(): Promise<void> {
    if (!agent || busy) return;
    setBusy('archive');
    setError('');
    try {
      await archiveAgent(agent.id);
      setPendingArchive(false);
      await refresh();
      await loadVersions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '归档失败');
    } finally {
      setBusy(null);
    }
  }

  /** 恢复归档 Agent */
  async function doRestore(): Promise<void> {
    if (!agent || busy) return;
    setBusy('restore');
    setError('');
    try {
      await restoreAgent(agent.id);
      setPendingArchive(false);
      await refresh();
      await loadVersions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复失败');
    } finally {
      setBusy(null);
    }
  }

  /** 回滚到指定版本（写新版本） */
  async function doRollback(versionNo: number): Promise<void> {
    if (!agent || busy) return;
    setBusy(`rollback:${versionNo}`);
    setError('');
    try {
      await rollbackAgent(agent.id, versionNo);
      setPendingRollback(null);
      await refresh();
      await loadVersions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `回滚到版本 ${versionNo} 失败`);
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="agent-detail__loading" role="status">正在加载 Agent 详情</p>;

  if (!agent) {
    return <main className="agent-detail">
      <div className="agent-detail__topbar">
        <Link to="/agents" className="agent-detail__back">← 返回智能体列表</Link>
      </div>
      {error && <p className="agent-detail__error" role="alert">{error}</p>}
    </main>;
  }

  const toolCount = agent.bound_tool_count ?? tools.length;
  const editingModel = editing === 'model';
  const isArchived = agent.is_archived === true;
  // 工具按 group 分组（接口契约 §5.7.6）：知识库工具单列，角色 Agent 不出现可绑定入口
  const { writing: writingTools, knowledge: knowledgeTools } = splitToolsByGroup(tools);
  const knowledgeBindable = isKnowledgeBindableAgent(agent);

  /** 单个已绑定工具卡片（写作 / 知识库两种分组共用） */
  function renderToolCard(tool: AiToolListItem): JSX.Element {
    const editingTool = editing === `tool:${tool.tool_id}`;
    return (
      <article key={tool.tool_id} className="agent-detail__tool-card">
        <div className="agent-detail__title-row">
          <span className="agent-detail__tool-name">{tool.name}</span>
          <span className={`agent-detail__badge ${tool.enabled ? 'agent-detail__badge--enabled' : 'agent-detail__badge--disabled'}`}>
            {tool.enabled ? '启用' : '停用'}
          </span>
          {!editingTool && (
            <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--small"
              disabled={busy !== null} onClick={() => startToolEdit(tool)}>编辑</button>
          )}
        </div>
        <span className="agent-detail__tool-id">{tool.tool_id}</span>
        {editingTool && toolEdit ? (
          <form className="agent-detail__form" onSubmit={(event) => { event.preventDefault(); void saveToolEdit(); }}>
            <label className="agent-detail__form-field">
              <span className="agent-detail__field-label">工具名称</span>
              <input type="text" value={toolEdit.name}
                onChange={(event) => setToolEdit({ ...toolEdit, name: event.target.value })} />
            </label>
            <label className="agent-detail__form-field">
              <span className="agent-detail__field-label">描述</span>
              <textarea rows={2} value={toolEdit.description}
                onChange={(event) => setToolEdit({ ...toolEdit, description: event.target.value })} />
            </label>
            <label className="agent-detail__check">
              <input type="checkbox" checked={toolEdit.enabled}
                onChange={(event) => setToolEdit({ ...toolEdit, enabled: event.target.checked })} />
              启用
            </label>
            <div className="agent-detail__form-actions">
              <button type="submit" disabled={busy !== null}>{busy === `tool:${tool.tool_id}` ? '保存中' : '保存'}</button>
              <button type="button" disabled={busy !== null} onClick={cancelEdit}>取消</button>
            </div>
          </form>
        ) : (
          tool.description && <p className="agent-detail__tool-desc">{tool.description}</p>
        )}
      </article>
    );
  }

  return (
    <main className="agent-detail">
      <div className="agent-detail__topbar">
        <Link to="/agents" className="agent-detail__back">← 返回智能体列表</Link>
      </div>

      {error && <p className="agent-detail__error" role="alert">{error}</p>}

      {/* 基础常规信息 */}
      <section className="agent-detail__header" aria-label="智能体基本信息">
        <div className="agent-detail__title-row">
          <h1 className="agent-detail__title">{agent.name}</h1>
          {isArchived
            ? <span className="agent-detail__badge agent-detail__badge--archived">已归档</span>
            : <span className={`agent-detail__badge ${agent.status === 'active' ? 'agent-detail__badge--enabled' : 'agent-detail__badge--disabled'}`}>
                {statusText(agent.status)}
              </span>}
          {agent.is_default && <span className="agent-detail__badge agent-detail__badge--neutral">默认</span>}
        </div>
        {agent.description && <p className="agent-detail__subtitle">{agent.description}</p>}
        <div className="agent-detail__badge-row">
          <span className="agent-detail__badge agent-detail__badge--neutral">{PLATFORM_LABEL[agent.platform]}</span>
          <span className="agent-detail__badge agent-detail__badge--neutral">{agent.model_id}</span>
        </div>
        <div className="agent-detail__grid">
          <div className="agent-detail__field">
            <span className="agent-detail__field-label">创建时间</span>
            <span className="agent-detail__field-value">{formatDate(agent.created_at)}</span>
          </div>
          <div className="agent-detail__field">
            <span className="agent-detail__field-label">最近更新</span>
            <span className="agent-detail__field-value">{formatDate(agent.updated_at)}</span>
          </div>
          <div className="agent-detail__field">
            <span className="agent-detail__field-label">绑定工具</span>
            <span className="agent-detail__field-value">{toolCount} 个</span>
          </div>
        </div>
        {/* 生命周期操作（T3.1：归档/恢复，二次确认） */}
        <div className="agent-detail__lifecycle">
          {isArchived ? (
            <button type="button" className="agent-detail__edit-btn" disabled={busy !== null}
              onClick={() => { void doRestore(); }}>
              {busy === 'restore' ? '恢复中…' : '恢复'}
            </button>
          ) : (
            pendingArchive ? (
              <span className="agent-detail__confirm">
                确认归档此 Agent？
                <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--danger"
                  disabled={busy !== null} onClick={() => { void doArchive(); }}>
                  {busy === 'archive' ? '归档中…' : '确认归档'}
                </button>
                <button type="button" className="agent-detail__edit-btn" disabled={busy !== null}
                  onClick={() => setPendingArchive(false)}>取消</button>
              </span>
            ) : (
              <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--danger"
                disabled={busy !== null} onClick={() => setPendingArchive(true)}>归档</button>
            )
          )}
        </div>
      </section>

      {/* 模型配置信息（可编辑） */}
      <section className="agent-detail__section" aria-label="模型配置">
        <div className="agent-detail__section-head">
          <h2 className="agent-detail__section-title">模型配置</h2>
          {!editingModel && (
            <button type="button" className="agent-detail__edit-btn" disabled={busy !== null}
              onClick={startModelEdit}>编辑</button>
          )}
        </div>
        {/* 模型配置中心 P2：实例级绑定选择器（门控 MODEL_CONFIG_CENTER） */}
        {modelConfigEnabled && agentId ? (
          <ModelBindingSelect
            scope="function"
            function_key="agent"
            target_id={agentId}
            label="模型绑定"
            description="为该 Agent 单独指定模型；选「继承」则按作品级 → 全局级解析"
            effectiveQuery={{ agent_id: agentId }}
          />
        ) : null}
        {editingModel && modelEdit ? (
          <form className="agent-detail__form" onSubmit={(event) => { event.preventDefault(); void saveModelEdit(); }}>
            <label className="agent-detail__form-field">
              <span className="agent-detail__field-label">模型 ID</span>
              <input type="text" value={modelEdit.modelId}
                onChange={(event) => setModelEdit({ ...modelEdit, modelId: event.target.value })} />
            </label>
            <label className="agent-detail__form-field">
              <span className="agent-detail__field-label">Temperature</span>
              <input type="number" min={0} max={2} step={0.1} value={modelEdit.temperature}
                onChange={(event) => setModelEdit({ ...modelEdit, temperature: event.target.value })} />
            </label>
            <label className="agent-detail__form-field">
              <span className="agent-detail__field-label">Max Tokens</span>
              <input type="number" min={1} max={32768} value={modelEdit.maxTokens}
                onChange={(event) => setModelEdit({ ...modelEdit, maxTokens: event.target.value })} />
            </label>
            <div className="agent-detail__form-actions">
              <button type="submit" disabled={busy !== null}>{busy === 'model' ? '保存中' : '保存'}</button>
              <button type="button" disabled={busy !== null} onClick={cancelEdit}>取消</button>
            </div>
          </form>
        ) : (
          <div className="agent-detail__grid">
            <div className="agent-detail__field">
              <span className="agent-detail__field-label">模型 ID</span>
              <span className="agent-detail__field-value">{agent.model_id}</span>
            </div>
            <div className="agent-detail__field">
              <span className="agent-detail__field-label">Temperature</span>
              <span className="agent-detail__field-value">{agent.model_config.temperature ?? '—'}</span>
            </div>
            <div className="agent-detail__field">
              <span className="agent-detail__field-label">Max Tokens</span>
              <span className="agent-detail__field-value">{agent.model_config.max_tokens ?? '—'}</span>
            </div>
          </div>
        )}
      </section>

      {/* 版本历史（T3.1：摘要列表 + 回滚） */}
      <section className="agent-detail__section" aria-label="版本历史">
        <div className="agent-detail__section-head">
          <h2 className="agent-detail__section-title">版本历史</h2>
          {versions.length > 0 && (
            <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--small"
              disabled={versionsLoading || busy !== null} onClick={() => { void loadVersions(); }}>刷新</button>
          )}
        </div>
        {versionsLoading && versions.length === 0
          ? <p className="agent-detail__empty" role="status">正在加载版本历史…</p>
          : versions.length === 0
            ? <p className="agent-detail__empty">暂无版本记录</p>
            : (
              <ul className="agent-detail__versions">
                {versions.map((version) => {
                  const rollingBack = busy === `rollback:${version.version_no}`;
                  // 最新版本号即当前版本（服务端按 created_at 降序，versions[0] 为当前）
                  const isCurrent = version.version_no === versions[0]?.version_no;
                  return (
                    <li key={`${version.version_no}-${version.created_at}`} className="agent-detail__version">
                      <span className="agent-detail__version-no">v{version.version_no}</span>
                      <span className="agent-detail__version-type">{version.change_type}</span>
                      <span className="agent-detail__version-note">{version.note || '—'}</span>
                      <span className="agent-detail__version-time">{formatDate(version.created_at)}</span>
                      {!isCurrent ? (
                        pendingRollback === version.version_no ? (
                          <span className="agent-detail__confirm">
                            回滚到 v{version.version_no}？
                            <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--small"
                              disabled={busy !== null} onClick={() => { void doRollback(version.version_no); }}>
                              {rollingBack ? '回滚中…' : '确认'}
                            </button>
                            <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--small"
                              disabled={busy !== null} onClick={() => setPendingRollback(null)}>取消</button>
                          </span>
                        ) : (
                          <button type="button" className="agent-detail__edit-btn agent-detail__edit-btn--small"
                            disabled={busy !== null || isArchived}
                            title={isArchived ? '已归档 Agent 不可回滚' : undefined}
                            onClick={() => setPendingRollback(version.version_no)}>回滚</button>
                        )
                      ) : (
                        <span className="agent-detail__version-current">当前</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
      </section>

      {/* 已绑定工具列表（按写作 / 知识库分组，可编辑） */}
      <section className="agent-detail__section" aria-label="已绑定工具">
        <h2 className="agent-detail__section-title">已绑定工具（{toolCount}）</h2>
        {tools.length === 0
          ? <p className="agent-detail__empty">暂未绑定工具</p>
          : <div className="agent-detail__tool-groups">
              <div className="agent-detail__tool-group">
                <h3 className="agent-detail__group-title">写作工具（{writingTools.length}）</h3>
                {writingTools.length === 0
                  ? <p className="agent-detail__empty">暂无写作工具</p>
                  : <div className="agent-detail__tools">{writingTools.map(renderToolCard)}</div>}
              </div>
              <div className="agent-detail__tool-group">
                <h3 className="agent-detail__group-title">知识库工具（{knowledgeTools.length}）</h3>
                {knowledgeTools.length === 0
                  ? <p className="agent-detail__empty">
                      {knowledgeBindable ? '暂无知识库工具，可在创作工具的「知识库工具」分组中绑定' : '角色 Agent 不可绑定知识库工具'}
                    </p>
                  : <div className="agent-detail__tools">{knowledgeTools.map(renderToolCard)}</div>}
              </div>
            </div>}
      </section>

      {/* 角色设定（全局 Agent 无作品级角色绑定） */}
      <section className="agent-detail__section" aria-label="角色设定">
        <h2 className="agent-detail__section-title">角色设定</h2>
        <p className="agent-detail__empty">当前智能体为全局配置，暂无作品级角色绑定</p>
      </section>
    </main>
  );
}
