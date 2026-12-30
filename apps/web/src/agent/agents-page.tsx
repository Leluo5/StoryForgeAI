import { useCallback, useEffect, useState, type JSX } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgentListItem, AgentPlatform } from '@storyforge/contracts';
import { listAgents } from './agent-client';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import './agents-page.css';

/** 智能体列表每页条数：注册表 interface.agent_page_size 的默认值，作者覆盖优先 */
const AGENT_PAGE_SIZE = 10;

const PLATFORM_LABEL: Record<AgentPlatform, string> = {
  mock: 'Mock（内置）',
  coze: 'Coze（预留）',
  flowise: 'Flowise（自建）'
};

function statusText(status: AgentListItem['status']): string {
  return status === 'active' ? '启用' : '停用';
}

/**
 * 智能体管理总览页（/agents）。
 * 卡片式布局展示所有智能体（名称/功能描述/所属平台），点击卡片跳转对应详情页。
 * 智能体配置为全局作用域（不按作品），配置编辑入口收口到左侧共享导航工具栏。
 */
export function AgentsPage(): JSX.Element {
  const navigate = useNavigate();
  // W28 P1：每页条数读运行时生效值（作者覆盖优先，未覆盖用注册表默认 10 条）
  const pageSize = useFeatureSettingNumber('interface.agent_page_size', AGENT_PAGE_SIZE);
  const [agents, setAgents] = useState<AgentListItem[]>([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await listAgents();
      setAgents(res.agents);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '智能体加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const totalPages = Math.max(1, Math.ceil(agents.length / pageSize));
  // 覆盖值变化或列表变短时回到第一页，避免停留在不存在的页码上
  useEffect(() => {
    if (page > totalPages) setPage(1);
  }, [page, totalPages]);
  const visibleAgents = agents.slice((page - 1) * pageSize, page * pageSize);

  return (
    <main className="agents-page">
      <div className="agents-page__header">
        <div>
          <h1 className="agents-page__title">智能体管理</h1>
          <p className="agents-page__subtitle">配置创作智能体与工具：模型、温度、令牌上限与工具绑定</p>
        </div>
      </div>

      {loading && <p className="agents-page__loading" role="status">正在加载智能体</p>}
      {error && <p className="agents-page__error" role="alert">{error}</p>}

      {!loading && !error && (
        agents.length === 0
          ? <p className="agents-page__empty">暂无智能体，请先在智能体配置中创建</p>
          : <div className="agents-page__cards">
              {visibleAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  className="agent-overview-card"
                  onClick={() => navigate(`/agents/${agent.id}`)}
                  // 可访问名由卡片内容生成（名称为首读项）：显式 aria-label 覆盖后，
                  // 卡片其余可见文本不在 name 中会触发 axe label-content-name-mismatch
                  // （W3 T3 起全 impact 阻断，CI agents 页扫描实证）
                >
                  <div className="agent-overview-card__head">
                    <span className="agent-overview-card__name">{agent.name}</span>
                    <span className={`agent-overview-card__badge ${agent.status === 'active' ? 'agent-overview-card__badge--enabled' : 'agent-overview-card__badge--disabled'}`}>
                      {statusText(agent.status)}
                    </span>
                  </div>
                  <p className="agent-overview-card__desc">
                    {agent.description || '暂无功能描述'}
                  </p>
                  <div className="agent-overview-card__foot">
                    <span className="agent-overview-card__meta">{PLATFORM_LABEL[agent.platform]}</span>
                    <span className="agent-overview-card__meta">{agent.model_id}</span>
                    <span className="agent-overview-card__meta">{agent.bound_tool_count} 个工具</span>
                    {agent.is_default && <span className="agent-overview-card__default">默认</span>}
                  </div>
                </button>
              ))}
            </div>
      )}

      {!loading && !error && totalPages > 1 && (
        <div className="agents-page__pagination">
          <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>上一页</button>
          <span>第 {page} / {totalPages} 页（共 {agents.length} 条）</span>
          <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>下一页</button>
        </div>
      )}
    </main>
  );
}
