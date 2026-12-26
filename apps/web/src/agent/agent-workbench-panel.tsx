import { useCallback, useEffect, useState, type JSX } from 'react';
import { useSyncExternalStore } from 'react';
import type { FlowProgress, FlowStepStatus, GroupTreeNode } from '@storyforge/contracts';
import { characterClient } from '../character/character-client';
import {
  getRuntimeFlagsState,
  subscribeRuntimeFlags,
  readServiceOnlyFlag
} from '../editor/runtime-flags-client';
import {
  provisionProject,
  bindRoles,
  resetRoleDefaultFlow,
  getRoleProgress,
  resetRoleProgress,
  switchTool,
  getAgentGroupTree,
  upsertGroupOverride,
  createManualGroup,
  deleteManualGroup,
  setAgentGroup
} from './agent-client';
import './agent-workbench-panel.css';

/**
 * 作品级 Agent 工作台面板（F-09 / T3.2，挂在 workbench「创作工具」页签）。
 * 能力：作品级 provision（初始化默认流 + 绑定角色）、分组树（增删改覆盖/手动分组、设 Agent 分组）、
 * 角色流程进度（读取/重置/默认流）、作品级工具开关（切换绑定 Agent）。
 * 门控：COLLAB_AGENT（service-only 键）关闭时整个面板不渲染、零请求（出口判据 2）。
 */

/** 角色流程步骤中文标签（对齐后端 step_order 1-11 语义） */
function stepLabel(order: number): string {
  const labels: Record<number, string> = {
    1: '目标解析', 2: '素材检索', 3: '设定核对', 4: '大纲生成',
    5: '场景规划', 6: '草稿生成', 7: '文风统一', 8: '润色',
    9: '一致性检查', 10: '提交审核', 11: '完成'
  };
  return labels[order] ?? `步骤 ${order}`;
}

function stepStatusText(status: FlowStepStatus): string {
  switch (status) {
    case 'running': return '进行中';
    case 'done': return '已完成';
    case 'failed': return '失败';
    default: return '待执行';
  }
}

/** 流程总状态中文标签 */
function progressStatusText(status: FlowProgress['status']): string {
  switch (status) {
    case 'running': return '运行中';
    case 'done': return '已完成';
    case 'failed': return '失败';
    default: return status;
  }
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function AgentWorkbenchPanel({ workId }: { workId: string }): JSX.Element {
  // 门控：COLLAB_AGENT 关闭时不渲染（readServiceOnlyFlag 未加载默认关）
  useSyncExternalStore(subscribeRuntimeFlags, getRuntimeFlagsState);
  const collabAgentEnabled = readServiceOnlyFlag('COLLAB_AGENT');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  // 分组树
  const [groupTree, setGroupTree] = useState<GroupTreeNode[]>([]);
  const [groupLoading, setGroupLoading] = useState(false);
  // 新建手动分组 / 覆盖分组编辑状态
  const [newGroupName, setNewGroupName] = useState('');
  const [showNewGroup, setShowNewGroup] = useState(false);

  // 角色进度
  const [characters, setCharacters] = useState<{ id: string; name: string }[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [progress, setProgress] = useState<FlowProgress | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);

  // 工具开关
  const [toolName, setToolName] = useState('');
  const [toolAgentId, setToolAgentId] = useState('');

  const loadGroupTree = useCallback(async () => {
    setGroupLoading(true);
    try {
      setGroupTree(await getAgentGroupTree(workId));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '分组树加载失败');
    } finally {
      setGroupLoading(false);
    }
  }, [workId]);

  const loadRoles = useCallback(async () => {
    try {
      const result = await characterClient.listCharacters(workId, { limit: 100 });
      setCharacters(result.items.map((c) => ({ id: c.id, name: c.name })));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '角色列表加载失败');
    }
  }, [workId]);

  const loadProgress = useCallback(async (roleId: string) => {
    if (!roleId) { setProgress(null); return; }
    setProgressLoading(true);
    try {
      setProgress(await getRoleProgress(roleId));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '角色进度加载失败');
    } finally {
      setProgressLoading(false);
    }
  }, []);

  // 出口判据 2：COLLAB_AGENT 关闭时入口不渲染且零请求——加载副作用必须在门控后触发
  useEffect(() => {
    if (!collabAgentEnabled) return;
    void loadGroupTree();
  }, [collabAgentEnabled, loadGroupTree]);
  useEffect(() => {
    if (!collabAgentEnabled) return;
    void loadRoles();
  }, [collabAgentEnabled, loadRoles]);
  useEffect(() => {
    if (!collabAgentEnabled || !selectedRoleId) return;
    void loadProgress(selectedRoleId);
  }, [collabAgentEnabled, selectedRoleId, loadProgress]);

  if (!collabAgentEnabled) {
    return <div className="agent-wb__off" data-testid="agent-wb-off">作品级 Agent 能力未开启（COLLAB_AGENT 关闭）。</div>;
  }

  async function doProvision(): Promise<void> {
    if (busy) return;
    setBusy('provision');
    setError('');
    setNotice('');
    try {
      await provisionProject(workId);
      await bindRoles(workId);
      setNotice('作品级 Agent 已初始化并绑定角色。');
      await loadGroupTree();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '初始化失败');
    } finally {
      setBusy(null);
    }
  }

  async function doCreateGroup(): Promise<void> {
    if (busy || !newGroupName.trim()) return;
    setBusy('create-group');
    setError('');
    try {
      await createManualGroup(workId, { name: newGroupName.trim() });
      setNewGroupName('');
      setShowNewGroup(false);
      await loadGroupTree();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建分组失败');
    } finally {
      setBusy(null);
    }
  }

  async function doDeleteGroup(groupId: string): Promise<void> {
    if (busy) return;
    setBusy(`del-group:${groupId}`);
    setError('');
    try {
      await deleteManualGroup(workId, groupId);
      await loadGroupTree();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除分组失败');
    } finally {
      setBusy(null);
    }
  }

  async function doToggleGroupHidden(node: GroupTreeNode): Promise<void> {
    if (busy || node.is_manual) return;
    setBusy(`hide:${node.key}`);
    setError('');
    try {
      await upsertGroupOverride(workId, { key: node.key, hidden: !node.hidden });
      await loadGroupTree();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '分组显隐失败');
    } finally {
      setBusy(null);
    }
  }

  async function doAssignGroup(agentId: string, groupKey: string | null): Promise<void> {
    if (busy) return;
    setBusy(`assign:${agentId}`);
    setError('');
    try {
      await setAgentGroup(agentId, groupKey);
      await loadGroupTree();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '设置分组失败');
    } finally {
      setBusy(null);
    }
  }

  async function doResetDefaultFlow(mode: 'fill' | 'replace'): Promise<void> {
    if (busy || !selectedRoleId) return;
    setBusy(`reset-flow:${mode}`);
    setError('');
    try {
      await resetRoleDefaultFlow(selectedRoleId, mode);
      setNotice(`角色默认流已重置（${mode === 'fill' ? '补缺失' : '全量替换'}）。`);
      await loadProgress(selectedRoleId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '重置默认流失败');
    } finally {
      setBusy(null);
    }
  }

  async function doResetProgress(): Promise<void> {
    if (busy || !selectedRoleId) return;
    setBusy('reset-progress');
    setError('');
    try {
      setProgress(await resetRoleProgress(selectedRoleId));
      setNotice('角色流程进度已重置。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '重置进度失败');
    } finally {
      setBusy(null);
    }
  }

  async function doSwitchTool(): Promise<void> {
    if (busy || !toolName.trim() || !toolAgentId.trim()) return;
    setBusy('switch-tool');
    setError('');
    try {
      await switchTool(workId, toolName.trim(), toolAgentId.trim());
      setNotice(`工具 ${toolName.trim()} 已绑定 Agent。`);
      setToolName('');
      setToolAgentId('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '工具开关失败');
    } finally {
      setBusy(null);
    }
  }

  /** 分组树节点渲染（递归） */
  function renderGroupNode(node: GroupTreeNode): JSX.Element {
    return (
      <li key={node.key} className="agent-wb__group-node">
        <div className="agent-wb__group-row">
          <span className="agent-wb__group-name">
            {node.name}
            {node.is_manual && <em className="agent-wb__group-tag">手动</em>}
          </span>
          {node.agent_ids.length > 0 && (
            <span className="agent-wb__group-count">{node.agent_ids.length} 个 Agent</span>
          )}
          {!node.is_manual ? (
            <button type="button" className="agent-wb__mini-btn" disabled={busy !== null}
              onClick={() => { void doToggleGroupHidden(node); }}>
              {node.hidden ? '显示' : '隐藏'}
            </button>
          ) : (
            <button type="button" className="agent-wb__mini-btn agent-wb__mini-btn--danger"
              disabled={busy !== null} onClick={() => { void doDeleteGroup(node.key); }}>删除</button>
          )}
        </div>
        {node.agent_ids.length > 0 && (
          <div className="agent-wb__group-agents">
            {node.agent_ids.map((agentId) => (
              <span key={agentId} className="agent-wb__agent-chip">
                <span className="agent-wb__agent-chip-id">{agentId.slice(0, 8)}…</span>
                <button type="button" className="agent-wb__mini-btn" disabled={busy !== null}
                  onClick={() => { void doAssignGroup(agentId, null); }}>移出</button>
              </span>
            ))}
          </div>
        )}
        {node.children.length > 0 && (
          <ul className="agent-wb__group-children">{node.children.map(renderGroupNode)}</ul>
        )}
      </li>
    );
  }

  return (
    <section className="agent-wb" aria-label="作品级 Agent 工作台" data-testid="agent-wb-panel">
      <div className="agent-wb__head">
        <h3 className="agent-wb__title">作品级 Agent 工作台</h3>
        <button type="button" className="agent-wb__primary" disabled={busy !== null}
          onClick={() => { void doProvision(); }}>
          {busy === 'provision' ? '初始化中…' : '初始化默认流并绑定角色'}
        </button>
      </div>
      {error && <p className="agent-wb__error" role="alert">{error}</p>}
      {notice && <p className="agent-wb__notice" role="status">{notice}</p>}

      {/* 分组树 */}
      <div className="agent-wb__section">
        <div className="agent-wb__section-head">
          <h4 className="agent-wb__section-title">Agent 分组</h4>
          {!showNewGroup ? (
            <button type="button" className="agent-wb__mini-btn" disabled={busy !== null}
              onClick={() => setShowNewGroup(true)}>+ 新建分组</button>
          ) : (
            <span className="agent-wb__inline-form">
              <input type="text" value={newGroupName} placeholder="分组名称"
                onChange={(e) => setNewGroupName(e.target.value)} />
              <button type="button" className="agent-wb__mini-btn" disabled={busy !== null}
                onClick={() => { void doCreateGroup(); }}>创建</button>
              <button type="button" className="agent-wb__mini-btn" disabled={busy !== null}
                onClick={() => { setShowNewGroup(false); setNewGroupName(''); }}>取消</button>
            </span>
          )}
        </div>
        {groupLoading && groupTree.length === 0
          ? <p className="agent-wb__empty">正在加载分组…</p>
          : groupTree.length === 0
            ? <p className="agent-wb__empty">暂无分组</p>
            : <ul className="agent-wb__group-tree">{groupTree.map(renderGroupNode)}</ul>}
      </div>

      {/* 角色流程进度 */}
      <div className="agent-wb__section">
        <div className="agent-wb__section-head">
          <h4 className="agent-wb__section-title">角色流程进度</h4>
          <select value={selectedRoleId} onChange={(e) => setSelectedRoleId(e.target.value)} aria-label="选择角色">
            <option value="">— 选择角色 —</option>
            {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        {selectedRoleId && (
          <>
            <div className="agent-wb__progress-actions">
              <button type="button" className="agent-wb__mini-btn" disabled={busy !== null || progressLoading}
                onClick={() => { void doResetDefaultFlow('fill'); }}>补缺失默认流</button>
              <button type="button" className="agent-wb__mini-btn" disabled={busy !== null || progressLoading}
                onClick={() => { void doResetDefaultFlow('replace'); }}>全量替换默认流</button>
              <button type="button" className="agent-wb__mini-btn agent-wb__mini-btn--danger"
                disabled={busy !== null || progressLoading} onClick={() => { void doResetProgress(); }}>重置进度</button>
            </div>
            {progressLoading && !progress
              ? <p className="agent-wb__empty">正在加载进度…</p>
              : !progress
                ? <p className="agent-wb__empty">暂无进度记录</p>
                : (
                  <div className="agent-wb__progress">
                    <p className="agent-wb__progress-meta">
                      状态：<strong>{progressStatusText(progress.status)}</strong> · 当前步骤：{progress.current_step} · 更新：{formatDate(progress.updated_at)}
                    </p>
                    {progress.last_error && <p className="agent-wb__progress-error">{progress.last_error}</p>}
                    <ul className="agent-wb__steps">
                      {progress.steps.map((step) => (
                        <li key={step.step_order} className={`agent-wb__step agent-wb__step--${step.status}`}>
                          <span className="agent-wb__step-order">{step.step_order}</span>
                          <span className="agent-wb__step-name">{stepLabel(step.step_order)}</span>
                          <span className="agent-wb__step-status">{stepStatusText(step.status)}</span>
                          {step.error && <span className="agent-wb__step-error">{step.error}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
          </>
        )}
      </div>

      {/* 工具开关 */}
      <div className="agent-wb__section">
        <div className="agent-wb__section-head">
          <h4 className="agent-wb__section-title">作品级工具开关</h4>
        </div>
        <div className="agent-wb__tool-form">
          <input type="text" value={toolName} placeholder="工具名（如 knowledge_search）"
            onChange={(e) => setToolName(e.target.value)} />
          <input type="text" value={toolAgentId} placeholder="Agent ID"
            onChange={(e) => setToolAgentId(e.target.value)} />
          <button type="button" className="agent-wb__primary" disabled={busy !== null || !toolName.trim() || !toolAgentId.trim()}
            onClick={() => { void doSwitchTool(); }}>
            {busy === 'switch-tool' ? '切换中…' : '切换绑定 Agent'}
          </button>
        </div>
      </div>
    </section>
  );
}
