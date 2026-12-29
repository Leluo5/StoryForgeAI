import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import type {
  ChapterBatchRequest,
  ChapterBatchResponse,
  ChapterHook,
  TreeResponse,
  WorkNavigationResponse
} from '@storyforge/contracts';
import { Button } from '@storyforge/ui';
import { SELECTION_COST_LABEL } from '@storyforge/contracts';
import { chapterUrl } from './chapter-url';
import { HookBadge } from '../plot/plot-hooks-shared';
import {
  CHAPTER_TREE_FALLBACK_VIEWPORT,
  CHAPTER_TREE_ROW_HEIGHT,
  buildChapterTreeRows,
  chapterTreeWindow,
  readChapterTreeVirtualization,
  type ChapterTreeRow
} from './chapter-tree-virtual';
import { chapterBadges, filterTreeByTitle, splitBadges, stageLabel } from './chapter-navigation-model';
import './chapter-navigation.css';

export type TreeAction =
  | { type: 'create_volume'; title: string }
  | { type: 'rename_volume'; volumeId: string; title: string }
  | { type: 'move_volume'; volumeId: string; direction: -1 | 1 }
  | { type: 'create_chapter'; volumeId: string; title: string }
  | { type: 'rename_chapter'; chapterId: string; title: string }
  | { type: 'move_chapter'; volumeId: string; chapterId: string; direction: -1 | 1 };

interface Props {
  tree: TreeResponse;
  currentChapterId: string;
  onOpen(chapterId: string): void;
  onAction(action: TreeAction): Promise<string | undefined>;
  /** 章节钩子（M3c-6 T03）：chapterId → 钩子数组，用于徽标展示；不传时不渲染（向后兼容） */
  hooksByChapter?: ReadonlyMap<string, ChapterHook[]> | Record<string, ChapterHook[]> | undefined;
  /** M5 T02：窗口化开关覆盖（默认读 localStorage，排障时可回退全量渲染） */
  virtualization?: boolean | undefined;
  /** W21 T01/T02：导航聚合（健康度徽标、阶段、字数目标） */
  navigation?: WorkNavigationResponse | undefined;
  /** W21 T04：本地标题过滤关键词 */
  searchFilter?: string | undefined;
  /** W21 T05：批量选择与工具条 */
  batchEnabled?: boolean | undefined;
  onBatch?: ((input: ChapterBatchRequest) => Promise<ChapterBatchResponse>) | undefined;
  /** W21 T08：键盘导航（j/k、Enter、Home/End、首字母） */
  keyboardEnabled?: boolean | undefined;
  /** W21 T08：拖拽移动（跨卷自动展开 + 自动滚动） */
  dragEnabled?: boolean | undefined;
  /** W21 T07：右键「查看剧情节点 / 关联知识条目」 */
  linkageEnabled?: boolean | undefined;
  onChapterContext?: ((chapterId: string) => void) | undefined;
  /** W21 T06：右键编辑章节阶段/目标字数 */
  onEditMeta?: ((chapterId: string) => void) | undefined;
  /** W21 T06：字数目标点/卷目标展示开关（nav.meta） */
  metaEnabled?: boolean | undefined;
  /** W21 T02：点击徽标定位对应面板 */
  onBadgeClick?: ((chapterId: string, badge: 'revisions' | 'todos' | 'comments' | 'words') => void) | undefined;
  /**
   * W22 粒度扩展：章节右鍵菜单项由统一粒度注册表构建（editor.selectionGranularity）。
   * 不传时保持原菜单（关闭开关行为与实现前一致）。
   */
  granularityItems?: ((chapterId: string) => ReadonlyArray<GranularityMenuEntry>) | undefined;
}

/** W22 粒度菜单项（与 editor/commands/granularity 的 GranularityMenuItem 同构，避免跨层依赖） */
export interface GranularityMenuEntry {
  id: string;
  label: string;
  cost?: 'short' | 'medium' | 'long';
  disabled?: boolean;
  run(): void;
}

/** 新建章节图标（加号） */
const PLUS_ICON = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

function titlePrompt(label: string, current = ''): string | undefined {
  const value = window.prompt(label, current)?.trim();
  return value ? value : undefined;
}

/** 字数格式化：千分位 + 「字」，如 1,234 字。未提供时按 0 兜底。 */
function formatWords(count?: number): string {
  return `${(count ?? 0).toLocaleString('zh-CN')} 字`;
}

/** 右键菜单项定义：run 内部完成「输入标题 → 派发 TreeAction」 */
interface MenuItem {
  label: string;
  disabled?: boolean;
  /** W22：预计耗时三档（只显示短/中/长） */
  cost?: 'short' | 'medium' | 'long';
  run(): void | Promise<void>;
}

/** 菜单定位：越界时收回到视口内 */
function clampPosition(x: number, y: number): { left: number; top: number } {
  const width = 140;
  const height = 104;
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(y, window.innerHeight - height - 8))
  };
}

export function ChapterTree({
  tree,
  currentChapterId,
  onOpen,
  onAction,
  hooksByChapter,
  virtualization,
  navigation,
  searchFilter,
  batchEnabled,
  onBatch,
  keyboardEnabled,
  dragEnabled,
  linkageEnabled,
  onChapterContext,
  onEditMeta,
  metaEnabled = true,
  onBadgeClick,
  granularityItems
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<{ left: number; top: number; items: MenuItem[] } | undefined>(undefined);
  // 展开状态缓存：默认全部展开；折叠只改集合，不重建树
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(tree.volumes.map((volume) => volume.id)));
  const [viewport, setViewport] = useState({ top: 0, height: CHAPTER_TREE_FALLBACK_VIEWPORT });
  // W21 T05：批量选择（Shift 连选 / Ctrl 点选 / 复选）
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [batchVolumeId, setBatchVolumeId] = useState(() => tree.volumes[0]?.id ?? '');
  const anchorIndex = useRef<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const windowed = virtualization ?? readChapterTreeVirtualization();
  const renderStartedAt = typeof performance !== 'undefined' ? performance.now() : 0;

  // M3c-6 T03：把 hooksByChapter 归一化为 Map 读取（可选 props 向后兼容）
  const hookMap = (() => {
    if (!hooksByChapter) return undefined;
    return hooksByChapter instanceof Map ? hooksByChapter : new Map(Object.entries(hooksByChapter));
  })();

  // W21：导航聚合按章节索引，徽标与阶段读取同一份数据
  const navMap = new Map<string, NonNullable<WorkNavigationResponse>['volumes'][number]['chapters'][number]>();
  for (const volume of navigation?.volumes ?? []) {
    for (const chapter of volume.chapters) navMap.set(chapter.id, chapter);
  }

  // 新增卷默认展开（树刷新后不丢折叠态）
  useEffect(() => {
    setExpanded((current) => {
      const next = new Set(current);
      let changed = false;
      for (const volume of tree.volumes) {
        if (!next.has(volume.id)) { next.add(volume.id); changed = true; }
      }
      return changed ? next : current;
    });
  }, [tree.volumes]);

  // W21 T04：标题过滤只影响展示，不改原树
  const displayTree = searchFilter ? filterTreeByTitle(tree, searchFilter) : tree;
  const rows = buildChapterTreeRows(displayTree, expanded);

  // M5 T02：render→commit 耗时写入采样器（性能脚本注入 window.__m5ChapterTreeRenderSamples）
  useEffect(() => {
    const store = (window as unknown as { __m5ChapterTreeRenderSamples?: number[] }).__m5ChapterTreeRenderSamples;
    if (!Array.isArray(store) || store.length >= 200) return;
    store.push(performance.now() - renderStartedAt);
  });

  // 窗口化：章节树自带滚动容器（左侧栏在部分布局下由页面整体滚动，无法作为窗口基准），
  // 只计算列表可视窗口；不引入第三方虚拟列表依赖。
  useEffect(() => {
    if (!windowed) return;
    const list = listRef.current;
    if (!list) return;
    let frame = 0;
    const update = () => {
      // dev 环境样式异步注入：首帧列表可能尚未被 max-height 约束，用视口高度兜底封顶，
      // 避免一次测量到超大 clientHeight 后把整棵树都当成可视区（窗口化失效）。
      const available = window.innerHeight - Math.max(0, list.getBoundingClientRect().top) - 16;
      const height = Math.min(
        list.clientHeight || CHAPTER_TREE_FALLBACK_VIEWPORT,
        Math.max(240, available || CHAPTER_TREE_FALLBACK_VIEWPORT)
      );
      setViewport({ top: list.scrollTop, height });
    };
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    update();
    list.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', update);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [windowed, rows.length, expanded]);

  const slice = chapterTreeWindow(rows.length, viewport.top, viewport.height);
  const base = windowed ? slice.start : 0;
  const visible = windowed ? rows.slice(slice.start, slice.end) : rows;
  const currentRendered = visible.some((row) => row.chapter?.id === currentChapterId);
  const firstChapterKey = visible.find((row) => row.kind === 'chapter')?.key;

  async function run(action: TreeAction, navigate = false): Promise<void> {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const createdId = await onAction(action);
      if (navigate && createdId) onOpen(createdId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '章节操作失败');
    } finally {
      setBusy(false);
    }
  }

  function createChapter(volumeId: string): void {
    const title = titlePrompt('章节名称');
    if (title) void run({ type: 'create_chapter', volumeId, title }, true);
  }
  function renameVolume(volumeId: string, current: string): void {
    const title = titlePrompt('卷名称', current);
    if (title) void run({ type: 'rename_volume', volumeId, title });
  }
  function renameChapter(chapterId: string, current: string): void {
    const title = titlePrompt('章节名称', current);
    if (title) void run({ type: 'rename_chapter', chapterId, title });
  }

  function openMenu(event: MouseEvent, items: MenuItem[]): void {
    event.preventDefault();
    const { left, top } = clampPosition(event.clientX, event.clientY);
    setMenu({ left, top, items });
  }

  function toggleVolume(volumeId: string): void {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }

  /** 行间焦点移动：目标行未渲染时先滚动到该行，再在下一帧聚焦 */
  function focusRow(target: number): void {
    const list = listRef.current;
    if (!list || rows.length === 0) return;
    const index = Math.max(0, Math.min(rows.length - 1, target));
    const selector = `[data-tree-row="${index}"] [data-row-focus]`;
    const existing = list.querySelector<HTMLElement>(selector);
    if (existing) { existing.focus(); return; }
    list.scrollTop = Math.max(
      0,
      index * CHAPTER_TREE_ROW_HEIGHT - list.clientHeight / 2 + CHAPTER_TREE_ROW_HEIGHT / 2
    );
    requestAnimationFrame(() => list.querySelector<HTMLElement>(selector)?.focus());
  }

  function moveFocus(event: KeyboardEvent<HTMLElement>, index: number): void {
    const { key } = event;
    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'Home' || key === 'End') {
      event.preventDefault();
      const target = key === 'Home' ? 0
        : key === 'End' ? rows.length - 1
          : index + (key === 'ArrowDown' ? 1 : -1);
      focusRow(target);
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const row = rows[index];
      if (!row || row.kind !== 'volume') return;
      const shouldExpand = key === 'ArrowRight';
      if (shouldExpand === expanded.has(row.volume.id)) return;
      event.preventDefault();
      toggleVolume(row.volume.id);
      return;
    }
    if (!keyboardEnabled) return;
    // W21 T08：j/k 上下章、Enter 打开、首字母跳转；仅左栏聚焦时生效
    if (key === 'j' || key === 'k') {
      event.preventDefault();
      focusRow(index + (key === 'j' ? 1 : -1));
      return;
    }
    if (key === 'Enter') {
      const row = rows[index];
      if (row?.kind === 'chapter' && row.chapter) {
        event.preventDefault();
        onOpen(row.chapter.id);
      }
      return;
    }
    if (key.length === 1 && /\p{L}/u.test(key)) {
      const needle = key.toLocaleLowerCase();
      const ordered = [...rows.slice(index + 1), ...rows.slice(0, index + 1)];
      const hit = ordered.find((row) => row.kind === 'chapter' && row.chapter
        && row.chapter.title.toLocaleLowerCase().startsWith(needle));
      if (hit) {
        event.preventDefault();
        focusRow(rows.indexOf(hit));
      }
    }
  }

  // ── W21 T05：批量选择与操作 ─────────────────────────────────────────────
  function toggleSelected(chapterId: string): void {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
  }

  function selectRange(from: number, to: number): void {
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    const next = new Set(selected);
    for (const row of rows.slice(start, end + 1)) {
      if (row.kind === 'chapter' && row.chapter) next.add(row.chapter.id);
    }
    setSelected(next);
  }

  async function executeBatch(input: ChapterBatchRequest): Promise<ChapterBatchResponse | undefined> {
    if (!onBatch || busy) return undefined;
    setBusy(true);
    setError('');
    try {
      const result = await onBatch(input);
      if (!input.dry_run) setSelected(new Set());
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '章节批量操作失败');
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function renameSelected(): Promise<void> {
    const ids = [...selected];
    if (ids.length === 0) return;
    const preview = await executeBatch({ action: 'rename_sequential', ids, dry_run: true, payload: { start: 1 } });
    if (!preview) return;
    const lines = preview.preview.map((item) => item.title).join('\n');
    if (!window.confirm(`将按当前顺序重命名为：\n${lines}${ids.length > preview.preview.length ? '\n…' : ''}\n\n继续？`)) return;
    await executeBatch({ action: 'rename_sequential', ids, dry_run: false, payload: { start: 1 } });
  }

  async function moveSelected(): Promise<void> {
    const ids = [...selected];
    if (ids.length === 0 || !batchVolumeId) return;
    await executeBatch({ action: 'move_to_volume', ids, dry_run: false, payload: { volume_id: batchVolumeId } });
  }

  async function splitSelected(): Promise<void> {
    const ids = [...selected];
    if (ids.length === 0) return;
    const title = titlePrompt('新卷名称');
    if (!title) return;
    await executeBatch({ action: 'split_volume', ids, dry_run: false, payload: { title } });
  }

  async function mergeSelected(): Promise<void> {
    const ids = [...selected];
    if (ids.length < 2) return;
    if (!window.confirm(`将把 ${ids.length} 章按当前顺序合并为一章，来源章节会被删除。继续？`)) return;
    await executeBatch({ action: 'merge_chapters', ids, dry_run: false, payload: {} });
  }

  // ── W21 T08：拖拽移动 ───────────────────────────────────────────────────
  function dragIds(event: DragEvent): string[] {
    const raw = event.dataTransfer.getData('application/x-storyforge-chapters');
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  function startDrag(event: DragEvent, chapterId: string): void {
    if (!dragEnabled) return;
    const ids = selected.has(chapterId) ? [...selected] : [chapterId];
    event.dataTransfer.setData('application/x-storyforge-chapters', JSON.stringify(ids));
    event.dataTransfer.effectAllowed = 'move';
  }

  function dropOnChapter(event: DragEvent, chapter: { id: string; volume_id: string }): void {
    if (!dragEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = dragIds(event);
    if (ids.length === 0 || ids.includes(chapter.id)) return;
    void executeBatch({
      action: 'move_to_volume',
      ids,
      dry_run: false,
      payload: { volume_id: chapter.volume_id, before_chapter_id: chapter.id }
    });
  }

  function dropOnVolume(event: DragEvent, volumeId: string): void {
    if (!dragEnabled) return;
    event.preventDefault();
    const ids = dragIds(event);
    if (ids.length === 0) return;
    void executeBatch({ action: 'move_to_volume', ids, dry_run: false, payload: { volume_id: volumeId } });
  }

  function autoScroll(event: DragEvent): void {
    if (!dragEnabled) return;
    const list = listRef.current;
    if (!list) return;
    const rect = list.getBoundingClientRect();
    if (event.clientY < rect.top + 36) list.scrollTop -= 24;
    else if (event.clientY > rect.bottom - 36) list.scrollTop += 24;
  }

  function volumeMenu(row: ChapterTreeRow): MenuItem[] {
    return [
      { label: '新建章节', run: () => createChapter(row.volume.id) },
      { label: '重命名卷', run: () => renameVolume(row.volume.id, row.volume.title) },
      {
        label: '上移',
        run: () => run({ type: 'move_volume', volumeId: row.volume.id, direction: -1 }),
        disabled: row.volumeIndex === 0
      },
      {
        label: '下移',
        run: () => run({ type: 'move_volume', volumeId: row.volume.id, direction: 1 }),
        disabled: row.volumeIndex === [...displayTree.volumes].length - 1
      }
    ];
  }

  return <nav aria-label="作品结构">
    <div className="tree-actions">
      <Button size="sm" block disabled={busy} onClick={() => {
        const title = titlePrompt('卷名称');
        if (title) void run({ type: 'create_volume', title });
      }}>新建卷</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {/* W21 T05：批量选择工具条（单请求事务，全成或全败） */}
    {batchEnabled && onBatch && (
      <div className="tree-batch-bar" role="toolbar" aria-label="章节批量操作">
        <span>已选 {selected.size}</span>
        <select aria-label="目标卷" value={batchVolumeId} onChange={(event) => setBatchVolumeId(event.target.value)}>
          {tree.volumes.map((volume) => <option key={volume.id} value={volume.id}>{volume.title}</option>)}
        </select>
        <button type="button" disabled={selected.size === 0 || busy} onClick={() => void moveSelected()}>移到卷</button>
        <button type="button" disabled={selected.size === 0 || busy} onClick={() => void renameSelected()}>批量重命名</button>
        <button type="button" disabled={selected.size === 0 || busy} onClick={() => void splitSelected()}>拆卷</button>
        <button type="button" disabled={selected.size < 2 || busy} onClick={() => void mergeSelected()}>合并</button>
      </div>
    )}
    <ul role="tree" aria-label="卷章节" ref={listRef} data-chapter-tree={windowed ? 'windowed' : 'full'}
      onDragOver={autoScroll}>
      {/* 窗口化占位：用固定高度的空行而非 padding（border-box 下大 padding 会撑破 max-height） */}
      {windowed && slice.paddingTop > 0 && <li aria-hidden="true" className="tree-spacer" style={{ height: slice.paddingTop }} />}
      {visible.map((row, offset) => {
        const index = base + offset;
        const isExpanded = expanded.has(row.volume.id);
        if (row.kind === 'volume') {
          const navVolume = navigation?.volumes.find((volume) => volume.id === row.volume.id);
          return <li role="treeitem" aria-level={1} aria-expanded={isExpanded} aria-selected={false} className="volume-item"
            data-tree-row={index} key={row.key}
            onDragOver={(event) => {
              if (!dragEnabled) return;
              event.preventDefault();
              autoScroll(event);
            }}
            onDragEnter={() => {
              if (dragEnabled && !expanded.has(row.volume.id)) toggleVolume(row.volume.id);
            }}
            onDrop={(event) => dropOnVolume(event, row.volume.id)}>
            {/* 卷行：折叠按钮（展开状态 + 键盘左右键）+ 字数（右对齐）+ 右侧加号新建章节；
                重命名/上下移收进右键菜单 */}
            <div className="volume-row" onContextMenu={(event) => openMenu(event, volumeMenu(row))}>
              <button type="button" className="volume-toggle" data-volume-toggle data-row-focus
                aria-expanded={isExpanded} aria-label={`${isExpanded ? '收起' : '展开'}${row.volume.title}`}
                onClick={() => toggleVolume(row.volume.id)} onKeyDown={(event) => moveFocus(event, index)}>
                <span className="tree-caret" aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
                <strong className="fade-truncate" title={row.volume.title}>{row.volume.title}</strong>
              </button>
              <span className="tree-word-count"
                title={`本卷 ${navVolume?.chapter_count ?? row.chapterCount} 章 · 总字数 ${formatWords(navVolume?.word_count ?? row.volumeWords)}${navVolume && metaEnabled && navVolume.word_target > 0 ? ` · 卷目标 ${formatWords(navVolume.word_target)}` : ''}`}>
                {formatWords(navVolume?.word_count ?? row.volumeWords)}
              </span>
              <Button className="tree-add" size="sm" variant="ghost" aria-label={`在${row.volume.title}新建章节`}
                disabled={busy} onClick={() => createChapter(row.volume.id)}>{PLUS_ICON}</Button>
            </div>
          </li>;
        }
        const chapter = row.chapter!;
        // M3c-6 T03：本章钩子（可选 props，缺失或关闭时不渲染徽标）
        const chapterHookList: ChapterHook[] = hookMap?.get(chapter.id) ?? [];
        // W21 T01/T02：健康度徽标（最多 2 个 + 溢出）与阶段圆点
        const navItem = navMap.get(chapter.id);
        const badges = splitBadges(chapterBadges(navItem).filter((badge) => metaEnabled || badge.key !== 'words'));
        const isSelected = selected.has(chapter.id);
        return <li role="treeitem" aria-level={2} className={`chapter-item${isSelected ? ' is-selected' : ''}`}
          aria-selected={chapter.id === currentChapterId} data-tree-row={index} key={row.key}
          draggable={dragEnabled}
          onDragStart={(event) => startDrag(event, chapter.id)}
          onDragOver={(event) => { if (dragEnabled) { event.preventDefault(); event.stopPropagation(); } }}
          onDrop={(event) => dropOnChapter(event, chapter)}
          onContextMenu={(event) => openMenu(event, [
            { label: '重命名章节', run: () => renameChapter(chapter.id, chapter.title) },
            {
              label: '上移',
              run: () => run({ type: 'move_chapter', volumeId: row.volume.id, chapterId: chapter.id, direction: -1 }),
              disabled: row.chapterIndex === 0
            },
            {
              label: '下移',
              run: () => run({ type: 'move_chapter', volumeId: row.volume.id, chapterId: chapter.id, direction: 1 }),
              disabled: row.chapterIndex === row.chapterCount - 1
            },
            ...(onEditMeta
              ? [{ label: '章节元信息…', run: () => onEditMeta(chapter.id) }]
              : []),
            ...(linkageEnabled && onChapterContext
              ? [{ label: '查看剧情节点 / 关联知识', run: () => onChapterContext(chapter.id) }]
              : []),
            // W22 粒度扩展：章节粒度命令组（一致性检查本章 / 导出 / 批量重命名）
            ...(granularityItems
              ? granularityItems(chapter.id).map((item) => ({
                  label: item.label,
                  ...(item.cost ? { cost: item.cost } : {}),
                  ...(item.disabled ? { disabled: true } : {}),
                  run: () => item.run()
                }))
              : [])
          ])}>
          {batchEnabled && (
            <input
              type="checkbox"
              className="tree-select-box"
              aria-label={`选择${chapter.title}`}
              checked={isSelected}
              onChange={() => toggleSelected(chapter.id)}
            />
          )}
          <a data-chapter-link data-row-focus className="fade-truncate" title={chapter.title}
            href={chapterUrl(tree.work.id, chapter.id)}
            tabIndex={chapter.id === currentChapterId || (!currentRendered && row.key === firstChapterKey) ? 0 : -1}
            onKeyDown={(event) => moveFocus(event, index)}
            onClick={(event) => {
              if (batchEnabled && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                anchorIndex.current = index;
                toggleSelected(chapter.id);
                return;
              }
              if (batchEnabled && event.shiftKey && anchorIndex.current !== null) {
                event.preventDefault();
                selectRange(anchorIndex.current, index);
                return;
              }
              if (batchEnabled) anchorIndex.current = index;
              // 保留浏览器原生新标签打开能力，普通点击由路由接管
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault(); onOpen(chapter.id);
            }}>{chapter.title}</a>
          {/* W21 T02：健康度徽标（修订 > 待办/评论 > 字数），最多 2 个，其余进溢出菜单 */}
          {badges.visible.length > 0 && (
            <span className="tree-health-badges" aria-label="章节状态">
              {badges.visible.map((badge) => (
                <button type="button" className="tree-health-badge" data-kind={badge.key} title={badge.title} key={badge.key}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (onBadgeClick) onBadgeClick(chapter.id, badge.key);
                    else onOpen(chapter.id);
                  }}>
                  {badge.label}
                </button>
              ))}
              {badges.overflow.length > 0 && (
                <button type="button" className="tree-health-more"
                  title={badges.overflow.map((badge) => badge.title).join('；')}
                  aria-label={`另有 ${badges.overflow.length} 个状态`}
                  onClick={(event) => openMenu(event, badges.overflow.map((badge) => ({
                    label: badge.title,
                    run: () => {}
                  })))}>+{badges.overflow.length}</button>
              )}
            </span>
          )}
          {navItem && (
            <span className="tree-stage-dot" data-stage={navItem.stage} title={`阶段：${stageLabel(navItem.stage)}`} />
          )}
          {/* M3c-6 T03：章末钩子徽标（有钩子才显示；无钩子保持原布局） */}
          {chapterHookList && chapterHookList.length > 0 ? (
            <span className="tree-hook-badges" aria-label={`本章 ${chapterHookList.length} 个钩子`}>
              {chapterHookList.map((hook) => <HookBadge hook={hook} key={hook.id} />)}
            </span>
          ) : null}
          {/* 需求7：章节字数，右对齐，宽度不足时章名渐隐截断、字数保证全显 */}
          <span className="tree-word-count"
            title={`本章 ${formatWords(navItem?.word_count ?? chapter.word_count)}`}>
            {formatWords(navItem?.word_count ?? chapter.word_count)}
          </span>
        </li>;
      })}
      {windowed && slice.paddingBottom > 0 && <li aria-hidden="true" className="tree-spacer" style={{ height: slice.paddingBottom }} />}
    </ul>
    {menu && <div className="tree-menu" role="menu" aria-label="章节操作" tabIndex={-1}
      style={{ left: menu.left, top: menu.top }}
      onMouseDown={(event) => event.preventDefault()}
      onBlur={() => setMenu(undefined)}>
      {menu.items.map((item, index) => <button
        type="button" key={index} role="menuitem" disabled={item.disabled || busy}
        tabIndex={index === 0 ? 0 : -1}
        aria-label={item.cost ? `${item.label}（预计耗时${SELECTION_COST_LABEL[item.cost]}）` : item.label}
        onClick={() => { void item.run(); setMenu(undefined); }}
      >
        {item.label}
        {item.cost && <span className="tree-menu-cost" aria-hidden="true">{SELECTION_COST_LABEL[item.cost]}</span>}
      </button>)}
    </div>}
  </nav>;
}
