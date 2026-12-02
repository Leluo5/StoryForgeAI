import { useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type { PlotBranch, PlotBranchScope, PlotMountNode, PlotNode } from '@storyforge/contracts';

interface Props {
  branches: PlotBranch[];
  scope: PlotBranchScope;
  mountNode: PlotMountNode | null;
  /** 当前选中的节点：作为新建分支的挂载点 */
  selectedNode: PlotNode | null;
  busy: boolean;
  onSwitch(scope: PlotBranchScope): void;
  onCreate(input: { parent_node_id: string; name: string; as_child: boolean }): Promise<boolean>;
  onRename(branchId: string, name: string): Promise<boolean>;
  onMove(branchId: string, direction: -1 | 1): Promise<boolean>;
}

interface OrderedBranch {
  branch: PlotBranch;
  depth: number;
}

/** 一级分支按父级排序，子分支紧随父分支缩进展示（最多两层） */
export function orderPlotBranches(branches: PlotBranch[]): OrderedBranch[] {
  const byParent = new Map<string | null, PlotBranch[]>();
  for (const branch of branches) {
    const list = byParent.get(branch.parent_branch_id) ?? [];
    list.push(branch);
    byParent.set(branch.parent_branch_id, list);
  }
  const compare = (a: PlotBranch, b: PlotBranch) =>
    a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  for (const list of byParent.values()) list.sort(compare);

  const ordered: OrderedBranch[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const branch of byParent.get(parentId) ?? []) {
      ordered.push({ branch, depth });
      if (depth === 0) walk(branch.id, depth + 1);
    }
  };
  walk(null, 0);
  return ordered;
}

/** 分支切换栏：作用域下拉、挂载点只读卡片、当前分支重命名/排序与新建分支入口 */
export function PlotBranchSwitcher(props: Props): JSX.Element | null {
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [asChild, setAsChild] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameName, setRenameName] = useState('');

  const ordered = useMemo(() => orderPlotBranches(props.branches), [props.branches]);
  const current = props.branches.find((branch) => branch.id === props.scope) ?? null;
  // 只有一级分支才可继续建子分支（最多两层）
  const canChild = current !== null && current.parent_branch_id === null;

  const siblings = useMemo(() => {
    if (!current) return [];
    return props.branches
      .filter((branch) => branch.parent_branch_id === current.parent_branch_id)
      .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
  }, [current, props.branches]);
  const siblingIndex = current ? siblings.findIndex((branch) => branch.id === current.id) : -1;
  const canMoveUp = siblingIndex > 0;
  const canMoveDown = siblingIndex >= 0 && siblingIndex < siblings.length - 1;

  // 切换作用域后关闭进行中的表单，避免把上一分支的输入带到新分支
  useEffect(() => {
    setCreating(false);
    setRenaming(false);
  }, [props.scope]);

  if (props.branches.length === 0 && !props.selectedNode && !props.mountNode) return null;

  function openCreate() {
    setCreating(true);
    setRenaming(false);
    setCreateName('');
    setAsChild(false);
  }

  function openRename() {
    if (!current) return;
    setRenaming(true);
    setCreating(false);
    setRenameName(current.name);
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault();
    if (!props.selectedNode) return;
    const ok = await props.onCreate({
      parent_node_id: props.selectedNode.id,
      name: createName,
      as_child: canChild && asChild
    });
    if (ok) setCreating(false);
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault();
    if (!current) return;
    const ok = await props.onRename(current.id, renameName);
    if (ok) setRenaming(false);
  }

  return (
    <div className="plot-branch-bar" role="group" aria-label="剧情分支">
      {props.branches.length > 0 ? (
        <label className="plot-branch-scope" htmlFor="plot-branch-scope">
          分支
          <select
            id="plot-branch-scope"
            value={props.scope}
            disabled={props.busy}
            onChange={(event) => props.onSwitch(event.target.value as PlotBranchScope)}
          >
            <option value="main">主线</option>
            {ordered.map(({ branch, depth }) => (
              <option key={branch.id} value={branch.id}>
                {depth > 0 ? `　${branch.name}` : branch.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {props.mountNode ? (
        <span className="plot-mount-card" role="note" aria-label="分支挂载点">
          挂载点：{props.mountNode.title}（只读）
        </span>
      ) : null}

      {current ? (
        <span className="plot-branch-actions" role="group" aria-label="当前分支">
          <button type="button" disabled={props.busy} onClick={openRename}>重命名</button>
          <button
            type="button"
            disabled={props.busy || !canMoveUp}
            onClick={() => void props.onMove(current.id, -1)}
          >
            上移
          </button>
          <button
            type="button"
            disabled={props.busy || !canMoveDown}
            onClick={() => void props.onMove(current.id, 1)}
          >
            下移
          </button>
        </span>
      ) : null}

      {props.selectedNode ? (
        <button type="button" disabled={props.busy} onClick={openCreate}>
          新建分支
        </button>
      ) : null}

      {creating && props.selectedNode ? (
        <form className="plot-branch-form" onSubmit={(event) => void submitCreate(event)}>
          <label htmlFor="plot-branch-name">分支名称</label>
          <input
            id="plot-branch-name"
            value={createName}
            maxLength={80}
            placeholder={`基于「${props.selectedNode.title}」`}
            onChange={(event) => setCreateName(event.target.value)}
          />
          {canChild ? (
            <label className="plot-branch-child">
              <input
                type="checkbox"
                checked={asChild}
                onChange={(event) => setAsChild(event.target.checked)}
              />
              作为子分支
            </label>
          ) : null}
          <button type="submit" disabled={props.busy || !createName.trim()}>确定</button>
          <button type="button" onClick={() => setCreating(false)}>取消</button>
        </form>
      ) : null}

      {renaming && current ? (
        <form className="plot-branch-form" onSubmit={(event) => void submitRename(event)}>
          <label htmlFor="plot-branch-rename">分支名称</label>
          <input
            id="plot-branch-rename"
            value={renameName}
            maxLength={80}
            onChange={(event) => setRenameName(event.target.value)}
          />
          <button type="submit" disabled={props.busy || !renameName.trim()}>确定</button>
          <button type="button" onClick={() => setRenaming(false)}>取消</button>
        </form>
      ) : null}
    </div>
  );
}
