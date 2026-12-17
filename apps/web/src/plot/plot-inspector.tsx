import { useEffect, useState, type FormEvent, type JSX } from 'react';
import type { PlotGroup, PlotLink, PlotLinkCausalType, PlotNode, PlotNodeCausalRole, PlotNodeStatus } from '@storyforge/contracts';
import { characterClient } from '../character/character-client';
import { readFeatureFlag } from '../editor/feature-flags';
import {
  CAUSAL_ROLE_LABEL,
  CAUSAL_TYPE_LABEL,
  LINK_TYPE_LABEL,
  NODE_STATUS_LABEL,
  NODE_STATUS_SOURCE_LABEL,
  nextSiblingOrder,
  plotErrorMessage,
  subtreeIds,
  usePlotStore
} from './plot-state';
import { PlotAnchorList } from './plot-anchor-list';
import { PlotNodeCharacterProgress } from './plot-node-character-progress';
import {
  MAX_NODE_OWNERS,
  ownersFromServer,
  ownerDraftKey,
  setOwnerExclusive,
  toggleOwnerDraft,
  type PlotOwnerDraft
} from './plot-archived';

export type OwnerCharacterSource = (workId: string) => Promise<Array<{ id: string; name: string }>>;
export type OwnerSave = (
  workId: string,
  nodeId: string,
  owners: PlotOwnerDraft[]
) => Promise<unknown>;

interface PlotInspectorProps {
  /** 归属角色候选来源，默认复用角色域客户端；测试可注入 */
  characterSource?: OwnerCharacterSource;
  /** 归属保存，默认复用 characterClient.setPlotNodeOwners；测试可注入 */
  saveOwners?: OwnerSave;
  /** 章节列表（关联段落分章标题；缺省由列表自行读取章节树） */
  chapters?: ReadonlyArray<{ id: string; title: string }> | undefined;
  /** 点击关联段落：跳转正文并高亮该段 */
  onOpenChapter?: ((chapterId: string, paragraphPid: string) => void) | undefined;
  /**
   * W25a §2.8：「标记伏笔」入口（产品口径 3：先放检查器，W26 再统一到右键菜单）。
   * 由工作台切到伏笔面板并带上当前节点；不传则不渲染该入口。
   */
  onMarkForeshadow?: ((nodeId: string) => void) | undefined;
}

const defaultCharacterSource: OwnerCharacterSource = async (workId) => {
  const result = await characterClient.listCharacters(workId, { status: 'active' });
  return result.items.map((item) => ({ id: item.id, name: item.name }));
};

const defaultSaveOwners: OwnerSave = (workId, nodeId, owners) =>
  characterClient.setPlotNodeOwners(workId, nodeId, owners);

/** 右栏节点检查器：节点内容 / 属性 / 层级 / 分组 / 归属 / 关联 / 分组管理 */
export function PlotInspector(props: PlotInspectorProps = {}): JSX.Element {
  const store = usePlotStore();
  const node = store.data.nodes.find((item) => item.id === store.selectedNodeId) ?? null;
  const characterSource = props.characterSource ?? defaultCharacterSource;
  const saveOwners = props.saveOwners ?? defaultSaveOwners;
  return (
    <section className="plot-inspector" aria-label="节点检查器">
      {node ? (
        <>
          <NodeForm key={`${node.id}-${node.updated_at}`} node={node} />
          {props.onMarkForeshadow ? (
            <section className="plot-inspector-section" aria-label="伏笔">
              <h3>伏笔</h3>
              <p className="plot-hint">把当前节点登记为一条待回收的伏笔。</p>
              <button type="button" onClick={() => props.onMarkForeshadow?.(node.id)}>
                标记伏笔
              </button>
            </section>
          ) : null}
          <PlotNodeStatusSection node={node} />
          <OwnerSection
            key={`owners-${node.id}-${node.updated_at}`}
            node={node}
            characterSource={characterSource}
            saveOwners={saveOwners}
          />
          <PlotAnchorList
            key={`anchors-${node.id}`}
            nodeId={node.id}
            chapters={props.chapters}
            onOpenChapter={props.onOpenChapter}
          />
          <PlotNodeCharacterProgress key={`progress-${node.id}`} workId={store.workId} nodeId={node.id} />
        </>
      ) : (
        <p className="plot-hint">在画布或列表中选择节点后可编辑内容、层级与关联。</p>
      )}
      <LinkSection node={node} />
      <SelectedLinkSection />
      <GroupSection />
      {store.notice ? <p className="plot-notice" role="status">{store.notice}</p> : null}
      {store.error ? <p className="plot-error" role="alert">{store.error}</p> : null}
    </section>
  );
}

function NodeForm({ node }: { node: PlotNode }): JSX.Element {
  const store = usePlotStore();
  const [title, setTitle] = useState(node.title);
  const [summary, setSummary] = useState(node.summary ?? '');
  const [content, setContent] = useState(node.content);
  const [timePoint, setTimePoint] = useState(node.attributes.time_point ?? '');
  const [place, setPlace] = useState(node.attributes.place ?? '');
  const [status, setStatus] = useState(node.attributes.status ?? '');
  // M3c-6 T12：节点因果角色（设计 §7.2），默认 none
  const [causalRole, setCausalRole] = useState<PlotNodeCausalRole>(node.attributes.causal_role ?? 'none');
  const [confirming, setConfirming] = useState(false);
  const descendants = subtreeIds(store.data.nodes, node.id);
  const parentCandidates = store.data.nodes.filter((item) => !descendants.includes(item.id));

  async function save(event: FormEvent) {
    event.preventDefault();
    const ok = await store.patchNode(node.id, {
      title: title.trim() || node.title,
      summary: summary.trim() || null,
      content,
      attributes: {
        time_point: timePoint.trim() || undefined,
        place: place.trim() || undefined,
        status: status.trim() || undefined,
        causal_role: causalRole
      }
    });
    if (ok) store.setNotice('节点已保存');
  }

  return (
    <form className="plot-form" onSubmit={save}>
      <label>
        标题
        <input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} required />
      </label>
      <label>
        概要
        <input value={summary} maxLength={255} onChange={(event) => setSummary(event.target.value)} />
      </label>
      <label>
        正文片段
        <textarea value={content} rows={4} maxLength={20000} onChange={(event) => setContent(event.target.value)} />
      </label>
      <div className="plot-form-row">
        <label>
          时间点
          <input value={timePoint} maxLength={120} onChange={(event) => setTimePoint(event.target.value)} />
        </label>
        <label>
          地点
          <input value={place} maxLength={120} onChange={(event) => setPlace(event.target.value)} />
        </label>
        <label>
          状态
          <input value={status} maxLength={40} onChange={(event) => setStatus(event.target.value)} />
        </label>
        <label>
          因果角色
          <select value={causalRole} onChange={(event) => setCausalRole(event.target.value as PlotNodeCausalRole)}>
            {(['none', 'cause', 'effect'] as const).map((role) => (
              <option key={role} value={role}>{CAUSAL_ROLE_LABEL[role]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="plot-form-row">
        <label>
          父级
          <select
            value={node.parent_id ?? ''}
            onChange={(event) => {
              const parentId = event.target.value || null;
              void store.moveNode(node.id, parentId, nextSiblingOrder(store.data.nodes, parentId));
            }}
          >
            <option value="">无（根节点）</option>
            {parentCandidates.map((item) => (
              <option key={item.id} value={item.id}>{item.title}</option>
            ))}
          </select>
        </label>
        <label>
          分组
          <select
            value={node.group_id ?? ''}
            onChange={(event) => void store.assignGroup(node.id, event.target.value || null)}
          >
            <option value="">未分组</option>
            {store.data.groups.map((group) => (
              <option key={group.id} value={group.id}>{group.name}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="plot-form-actions">
        <button type="submit" disabled={store.busy}>保存节点</button>
        {confirming ? (
          <button type="button" className="plot-danger" disabled={store.busy}
            onClick={() => void store.removeNode(node.id)}>
            确认删除（含 {descendants.length} 个节点）
          </button>
        ) : (
          <button type="button" className="plot-danger" onClick={() => setConfirming(true)}>删除节点</button>
        )}
        {confirming ? <button type="button" onClick={() => setConfirming(false)}>取消</button> : null}
      </div>
    </form>
  );
}

/** 归属角色多选（≤10）+ 专属；保存失败回滚本地选择（02-技术方案 §6.5.1） */
function OwnerSection(props: {
  node: PlotNode;
  characterSource: OwnerCharacterSource;
  saveOwners: OwnerSave;
}): JSX.Element {
  const { node, characterSource, saveOwners } = props;
  const store = usePlotStore();
  const serverOwners = store.owners.filter((owner) => owner.node_id === node.id);
  const serverKey = ownerDraftKey(ownersFromServer(serverOwners));
  const [draft, setDraft] = useState<PlotOwnerDraft[]>(() => ownersFromServer(serverOwners));
  const [saved, setSaved] = useState<PlotOwnerDraft[]>(() => ownersFromServer(serverOwners));
  const [characters, setCharacters] = useState<Array<{ id: string; name: string }>>([]);
  const [listError, setListError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setListError('');
    characterSource(store.workId)
      .then((items) => {
        if (!cancelled) setCharacters(items);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setListError(plotErrorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [characterSource, store.workId]);

  // 整树重新拉取后同步服务端归属（不影响正在编辑的本地草稿，除非归属确实变化）
  useEffect(() => {
    const next = ownersFromServer(serverOwners);
    setDraft(next);
    setSaved(next);
    setSaveError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const atLimit = draft.length >= MAX_NODE_OWNERS;
  const options = (() => {
    const map = new Map(characters.map((item) => [item.id, item.name]));
    for (const owner of serverOwners) {
      if (owner.character && !map.has(owner.character_id)) map.set(owner.character_id, owner.character.name);
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  })();

  async function save(): Promise<void> {
    setSaving(true);
    setSaveError('');
    try {
      await saveOwners(store.workId, node.id, draft);
      setSaved(draft);
      store.setNotice('归属角色已保存');
    } catch (cause) {
      // 保存失败：回滚到上一次成功（或服务端）选择，并给出可读错误
      setDraft(saved);
      setSaveError(plotErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="plot-subsection" aria-label="归属角色">
      <h3>归属角色</h3>
      <p className="plot-hint">
        最多 {MAX_NODE_OWNERS} 个角色；勾选「专属」后，若这些专属角色全部归档，该节点默认隐藏。仅本机开关控制显示。
      </p>
      {listError ? <p className="plot-error" role="alert">{listError}</p> : null}
      {options.length === 0 && !listError ? (
        <p className="plot-hint">暂无可用角色，请先在角色页签创建角色。</p>
      ) : null}
      <ul className="plot-owner-list">
        {options.map((option) => {
          const owner = draft.find((item) => item.character_id === option.id);
          const selected = Boolean(owner);
          return (
            <li key={option.id} className="plot-owner-row">
              <label className="plot-check">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={!selected && atLimit}
                  onChange={() => setDraft((prev) => toggleOwnerDraft(prev, option.id))}
                />
                <span>{option.name}</span>
              </label>
              <label className="plot-check">
                <input
                  type="checkbox"
                  checked={owner?.is_exclusive ?? false}
                  disabled={!selected}
                  onChange={(event) => setDraft((prev) => setOwnerExclusive(prev, option.id, event.target.checked))}
                />
                <span>专属</span>
              </label>
            </li>
          );
        })}
      </ul>
      {atLimit ? (
        <p className="plot-hint" role="status">已达 {MAX_NODE_OWNERS} 个归属上限，取消后再选择其他角色。</p>
      ) : null}
      <div className="plot-form-actions">
        <button type="button" disabled={saving} onClick={() => void save()}>保存归属</button>
      </div>
      {saveError ? <p className="plot-error" role="alert">{saveError}</p> : null}
    </section>
  );
}

/** W17 T06：落笔状态（默认由锚点推导，可手改；手改不被推导覆盖） */
function PlotNodeStatusSection({ node }: { node: PlotNode }): JSX.Element | null {
  const store = usePlotStore();
  const enabled = readFeatureFlag('plot.health');
  if (!enabled) return null;
  const status = node.status ?? 'unwritten';
  const derived = node.derived_status ?? 'unwritten';
  const source = node.status_source ?? 'derived';
  return (
    <section className="plot-subsection" aria-label="落笔状态">
      <h3>落笔状态</h3>
      <p className="plot-hint">
        当前「{NODE_STATUS_LABEL[status]}」（{NODE_STATUS_SOURCE_LABEL[source]}）；锚点推导为「{NODE_STATUS_LABEL[derived]}」。
      </p>
      <div className="plot-form-row">
        <label>
          手动设置
          <select
            aria-label="落笔状态"
            value={node.manual_status ?? ''}
            disabled={store.busy}
            onChange={(event) => {
              const value = event.target.value as '' | PlotNodeStatus;
              void store.updateNodeStatus(node.id, value || null);
            }}
          >
            <option value="">按锚点推导（{NODE_STATUS_LABEL[derived]}）</option>
            {(['unwritten', 'writing', 'written', 'finalized'] as const).map((item) => (
              <option key={item} value={item}>{NODE_STATUS_LABEL[item]}</option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}

function LinkSection({ node }: { node: PlotNode | null }): JSX.Element {
  const store = usePlotStore();
  const [targetId, setTargetId] = useState('');
  const [type, setType] = useState<PlotLink['type']>('linear');
  const [label, setLabel] = useState('');
  // M3c-6 T12：建连线时可直接标注因果类型（设计 §7.1）
  const [causalType, setCausalType] = useState<'' | PlotLinkCausalType>('');

  if (!node) return <section className="plot-subsection" aria-label="关联" />;
  const related = store.data.links.filter((link) => link.source_id === node.id || link.target_id === node.id);
  const targets = store.data.nodes.filter((item) => item.id !== node.id);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!targetId) return;
    const ok = await store.addLink(node!.id, targetId, type, label.trim() || null, causalType || null);
    if (ok) {
      setLabel('');
      setTargetId('');
      store.setNotice('关联已建立');
    }
  }

  return (
    <section className="plot-subsection" aria-label="关联">
      <h3>关联</h3>
      <ul className="plot-link-list">
        {related.length === 0 ? <li className="plot-hint">暂无关联</li> : related.map((link) => {
          const outgoing = link.source_id === node.id;
          const otherId = outgoing ? link.target_id : link.source_id;
          const other = store.data.nodes.find((item) => item.id === otherId);
          return (
            <li key={link.id} className={store.selectedLinkId === link.id ? 'is-selected' : ''}>
              <span>{outgoing ? '→' : '←'} {other?.title ?? '已删除节点'}</span>
              <span className="plot-link-type">{LINK_TYPE_LABEL[link.type]}</span>
              {link.causal_type ? (
                <span className="plot-link-causal">{CAUSAL_TYPE_LABEL[link.causal_type]}</span>
              ) : null}
              <button type="button" aria-label={`删除关联 ${other?.title ?? ''}`}
                onClick={() => void store.removeLink(link.id)}>删除</button>
            </li>
          );
        })}
      </ul>
      <form className="plot-form" onSubmit={create}>
        <label>
          目标节点
          <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
            <option value="">请选择</option>
            {targets.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <label>
          关联类型
          <select value={type} onChange={(event) => setType(event.target.value as PlotLink['type'])}>
            <option value="linear">线性（必须先发生）</option>
            <option value="non_linear">非线性（呼应）</option>
          </select>
        </label>
        <label>
          因果
          <select value={causalType} onChange={(event) => setCausalType(event.target.value as '' | PlotLinkCausalType)}>
            <option value="">无</option>
            {(['cause', 'precondition', 'block'] as const).map((item) => (
              <option key={item} value={item}>{CAUSAL_TYPE_LABEL[item]}</option>
            ))}
          </select>
        </label>
        <label>
          备注
          <input value={label} maxLength={255} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <button type="submit" disabled={store.busy || !targetId}>建立关联</button>
      </form>
    </section>
  );
}

/** M3c-6 T12：选中连线的检查器 —— 因果下拉 + 标签（设计 §7.1） */
function SelectedLinkSection(): JSX.Element | null {
  const store = usePlotStore();
  const link = store.data.links.find((item) => item.id === store.selectedLinkId) ?? null;
  const [label, setLabel] = useState(link?.label ?? '');

  useEffect(() => {
    setLabel(link?.label ?? '');
  }, [link?.id, link?.label]);

  if (!link) return null;
  const source = store.data.nodes.find((node) => node.id === link.source_id);
  const target = store.data.nodes.find((node) => node.id === link.target_id);

  return (
    <section className="plot-subsection" aria-label="选中的关联">
      <h3>选中的关联</h3>
      <p className="plot-hint">{source?.title ?? '已删除节点'} → {target?.title ?? '已删除节点'}</p>
      <div className="plot-form">
        <label>
          因果
          <select
            aria-label="连线因果类型"
            value={link.causal_type ?? ''}
            disabled={store.busy}
            onChange={(event) => {
              const value = event.target.value as '' | PlotLinkCausalType;
              void store.updateLink(link.id, { causal_type: value || null });
            }}
          >
            <option value="">无</option>
            {(['cause', 'precondition', 'block'] as const).map((item) => (
              <option key={item} value={item}>{CAUSAL_TYPE_LABEL[item]}</option>
            ))}
          </select>
        </label>
        <label>
          标签
          <input value={label} maxLength={255} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <div className="plot-form-actions">
          <button
            type="button"
            disabled={store.busy}
            onClick={() => {
              void store.updateLink(link.id, { label: label.trim() || null }).then((ok) => {
                if (ok) store.setNotice('关联已更新');
              });
            }}
          >保存标签</button>
          <button type="button" className="plot-danger" disabled={store.busy}
            onClick={() => void store.removeLink(link.id)}>删除关联</button>
        </div>
      </div>
    </section>
  );
}

function GroupSection(): JSX.Element {
  const store = usePlotStore();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<PlotGroup['kind']>('group');

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    const ok = await store.addGroup(name.trim(), kind);
    if (ok) {
      setName('');
      store.setNotice('分组已创建');
    }
  }

  return (
    <section className="plot-subsection" aria-label="分组管理">
      <h3>分组 / 泳道</h3>
      <ul className="plot-group-list">
        {store.data.groups.length === 0 ? <li className="plot-hint">暂无分组</li> : store.data.groups.map((group) => (
          <GroupRow key={`${group.id}-${group.updated_at}`} group={group} />
        ))}
      </ul>
      <form className="plot-form" onSubmit={create}>
        <label>
          名称
          <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          类型
          <select value={kind} onChange={(event) => setKind(event.target.value as PlotGroup['kind'])}>
            <option value="group">分组框</option>
            <option value="swimlane">泳道</option>
          </select>
        </label>
        <button type="submit" disabled={store.busy || !name.trim()}>新建分组</button>
      </form>
    </section>
  );
}

function GroupRow({ group }: { group: PlotGroup }): JSX.Element {
  const store = usePlotStore();
  const [name, setName] = useState(group.name);
  const [confirming, setConfirming] = useState(false);
  return (
    <li>
      <input aria-label={`分组名称 ${group.name}`} value={name} maxLength={80}
        onChange={(event) => setName(event.target.value)} />
      <span className="plot-link-type">{group.kind === 'swimlane' ? '泳道' : '分组框'}</span>
      <button type="button" disabled={store.busy || !name.trim() || name === group.name}
        onClick={() => void store.renameGroup(group.id, name.trim())}>重命名</button>
      {confirming ? (
        <button type="button" className="plot-danger" onClick={() => void store.removeGroup(group.id)}>确认删除分组</button>
      ) : (
        <button type="button" onClick={() => setConfirming(true)}>删除</button>
      )}
    </li>
  );
}
