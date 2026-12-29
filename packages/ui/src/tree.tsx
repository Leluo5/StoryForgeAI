import { useRef, type RefObject } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

export interface TreeNode {
  key: string;
  label: ReactNode;
  /** 子节点（可选） */
  children?: TreeNode[];
  /** 是否默认展开 */
  defaultExpanded?: boolean;
  /** 附加元信息（如章节字数） */
  meta?: ReactNode;
  disabled?: boolean;
}

export interface TreeProps {
  nodes: TreeNode[];
  /** 当前选中节点 key */
  selectedKey?: string;
  onSelect?: (key: string) => void;
  /** 受控展开集合（可选，未提供时内部管理） */
  expandedKeys?: string[];
  onToggle?: (key: string) => void;
  className?: string;
}

/**
 * 树形导航。受控/非受控展开，支持选中高亮与 meta 信息。
 * W3 T5 APG tree：roving tabindex（选中节点 0，其余 -1，未选中时首个可见节点 0）；
 * ↑/↓ 在可见节点间移动；→ 折叠态展开、展开态进入首个子节点；← 展开态折叠、折叠态回父级；
 * Home/End 首/末可见节点；Enter/Space 选中（焦点在行内 caret 按钮时交还原生行为）。
 */
export function Tree({
  nodes,
  selectedKey,
  onSelect,
  expandedKeys,
  onToggle,
  className,
}: TreeProps) {
  const classes = ['sf-tree', className ?? ''].filter(Boolean).join(' ');
  const itemRefs = useRef(new Map<string, HTMLLIElement>());

  // 可见节点序（与渲染展开状态同源：受控 expandedKeys 优先，否则 defaultExpanded）
  const visibleKeys: string[] = [];
  const parentOf = new Map<string, string>();
  const walk = (list: TreeNode[], parent: string | undefined): void => {
    for (const node of list) {
      visibleKeys.push(node.key);
      if (parent !== undefined) parentOf.set(node.key, parent);
      const expanded = expandedKeys ? expandedKeys.includes(node.key) : !!node.defaultExpanded;
      if (node.children?.length && expanded) walk(node.children, node.key);
    }
  };
  walk(nodes, undefined);

  const rovingKey =
    selectedKey !== undefined && visibleKeys.includes(selectedKey) ? selectedKey : visibleKeys[0];

  const isExpanded = (node: TreeNode): boolean =>
    expandedKeys ? expandedKeys.includes(node.key) : !!node.defaultExpanded;

  const handleItemKeyDown = (event: KeyboardEvent<HTMLLIElement>, node: TreeNode): void => {
    // 焦点在行内子控件（caret 按钮）上时不拦截：Enter/Space 交还原生按钮行为
    if (event.target !== event.currentTarget) return;
    const index = visibleKeys.indexOf(node.key);
    const focusKey = (key: string): void => {
      itemRefs.current.get(key)?.focus();
    };
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        const next = visibleKeys[index + 1];
        if (next) focusKey(next);
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        const prev = visibleKeys[index - 1];
        if (prev) focusKey(prev);
        break;
      }
      case 'ArrowRight': {
        event.preventDefault();
        if (node.children?.length && !isExpanded(node)) {
          onToggle?.(node.key);
          return;
        }
        const firstChild = isExpanded(node) ? node.children?.[0] : undefined;
        if (firstChild) focusKey(firstChild.key);
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        if (node.children?.length && isExpanded(node)) {
          onToggle?.(node.key);
          return;
        }
        const parent = parentOf.get(node.key);
        if (parent) focusKey(parent);
        break;
      }
      case 'Home': {
        event.preventDefault();
        const first = visibleKeys[0];
        if (first) focusKey(first);
        break;
      }
      case 'End': {
        event.preventDefault();
        const last = visibleKeys[visibleKeys.length - 1];
        if (last) focusKey(last);
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        onSelect?.(node.key);
        break;
      }
      default:
        break;
    }
  };

  return (
    <ul className={classes} role="tree">
      {nodes.map((node) => (
        <TreeNodeItem
          key={node.key}
          node={node}
          depth={0}
          selectedKey={selectedKey}
          onSelect={onSelect}
          expandedKeys={expandedKeys}
          onToggle={onToggle}
          rovingKey={rovingKey}
          itemRefs={itemRefs}
          onItemKeyDown={handleItemKeyDown}
        />
      ))}
    </ul>
  );
}

function TreeNodeItem({
  node,
  depth,
  selectedKey,
  onSelect,
  expandedKeys,
  onToggle,
  rovingKey,
  itemRefs,
  onItemKeyDown,
}: {
  node: TreeNode;
  depth: number;
  selectedKey?: string | undefined;
  onSelect?: ((key: string) => void) | undefined;
  expandedKeys?: string[] | undefined;
  onToggle?: ((key: string) => void) | undefined;
  /** roving tabindex 目标 key（选中项，未选中时为首个可见项） */
  rovingKey: string | undefined;
  itemRefs: RefObject<Map<string, HTMLLIElement>>;
  onItemKeyDown: (event: KeyboardEvent<HTMLLIElement>, node: TreeNode) => void;
}) {
  const hasChildren = !!node.children?.length;
  const isExpanded = expandedKeys ? expandedKeys.includes(node.key) : !!node.defaultExpanded;
  const isActive = selectedKey === node.key;

  return (
    <li
      ref={(el) => {
        if (el) itemRefs.current.set(node.key, el);
        else itemRefs.current.delete(node.key);
      }}
      className="sf-tree__node"
      role="treeitem"
      aria-selected={isActive}
      aria-expanded={hasChildren ? isExpanded : undefined}
      tabIndex={node.key === rovingKey ? 0 : -1}
      onClick={() => onSelect?.(node.key)}
      onKeyDown={(event) => onItemKeyDown(event, node)}
    >
      {/* 行容器仅承载缩进/高亮样式；交互语义在 treeitem 上（APG tree） */}
      <div
        className={['sf-tree__row', isActive ? 'sf-tree__row--active' : ''].filter(Boolean).join(' ')}
        style={depth > 0 ? { paddingLeft: 8 + depth * 16 } : undefined}
      >
        {hasChildren ? (
          <button
            type="button"
            className="sf-tree__caret"
            aria-label={isExpanded ? '折叠' : '展开'}
            onClick={(e) => {
              e.stopPropagation();
              onToggle?.(node.key);
            }}
          >
            {isExpanded ? '▾' : '▸'}
          </button>
        ) : (
          <span className="sf-tree__caret" aria-hidden="true" />
        )}
        <span className="sf-tree__label">{node.label}</span>
        {node.meta ? <span className="sf-tree__meta">{node.meta}</span> : null}
      </div>
      {hasChildren && isExpanded ? (
        <ul className="sf-tree__children" role="group">
          {node.children!.map((child) => (
            <TreeNodeItem
              key={child.key}
              node={child}
              depth={depth + 1}
              selectedKey={selectedKey}
              onSelect={onSelect}
              expandedKeys={expandedKeys}
              onToggle={onToggle}
              rovingKey={rovingKey}
              itemRefs={itemRefs}
              onItemKeyDown={onItemKeyDown}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
