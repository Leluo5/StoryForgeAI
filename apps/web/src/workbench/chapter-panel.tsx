import { useEffect, useState } from 'react';
import type {
  ChapterBatchRequest,
  ChapterBatchResponse,
  ChapterHook,
  TreeResponse,
  WorkNavigationResponse
} from '@storyforge/contracts';
import { Tabs } from '@storyforge/ui';
import { ChapterTree, type GranularityMenuEntry, type TreeAction } from './chapter-tree';
import { ChapterSearchBox } from './chapter-search';
import { ChapterOutlinePanel } from './chapter-outline-panel';
import { ResumeWriteCard } from './resume-write-card';
import type { ResumePoint } from './resume-position';
import { readFeatureFlag } from '../editor/feature-flags';
import { KnowledgeDrawer } from '../knowledge/knowledge-drawer';
import './chapter-navigation.css';

// W21 T03 · 左栏一个物理面板、三个页签（章节 / 知识库 / 大纲）。
// 依据：章节导航强化设计 §三。页签只切面板，不改变当前章节与选区；宽度/折叠由外层共享。
type PanelKey = 'chapters' | 'knowledge' | 'outline';

interface Props {
  tree: TreeResponse;
  navigation?: WorkNavigationResponse | undefined;
  currentChapterId: string;
  onOpen(chapterId: string, paragraphPid?: string): void;
  onAction(action: TreeAction): Promise<string | undefined>;
  hooksByChapter?: ReadonlyMap<string, ChapterHook[]> | Record<string, ChapterHook[]> | undefined;
  virtualization?: boolean | undefined;
  healthEnabled: boolean;
  metaEnabled: boolean;
  searchEnabled: boolean;
  batchEnabled: boolean;
  keyboardEnabled: boolean;
  dragEnabled: boolean;
  linkageEnabled: boolean;
  onBatch?: ((input: ChapterBatchRequest) => Promise<ChapterBatchResponse>) | undefined;
  onChapterContext?: ((chapterId: string) => void) | undefined;
  onEditMeta?: ((chapterId: string) => void) | undefined;
  onBadgeClick?: ((chapterId: string, badge: 'revisions' | 'todos' | 'comments' | 'words') => void) | undefined;
  /** 测试注入：大纲只读数据源 */
  outlineClient?: Parameters<typeof ChapterOutlinePanel>[0]['outlineClient'];
  /** W1 5a：递增时强制切到「本章」大纲 */
  outlineChapterNonce?: number | undefined;
  /** W3 6a：继续写卡片 */
  onResume?: ((point: ResumePoint) => void) | undefined;
  /** W19 T01：受控页签（布局预设切换用）；缺省时组件自管 */
  panel?: PanelKey | undefined;
  onPanelChange?: ((panel: PanelKey) => void) | undefined;
  /** W22 粒度扩展：章节右键菜单项（统一粒度注册表构建）；不传时保持原菜单 */
  granularityItems?: ((chapterId: string) => ReadonlyArray<GranularityMenuEntry>) | undefined;
}

export function ChapterPanel({
  tree,
  navigation,
  currentChapterId,
  onOpen,
  onAction,
  hooksByChapter,
  virtualization,
  healthEnabled,
  metaEnabled,
  searchEnabled,
  batchEnabled,
  keyboardEnabled,
  dragEnabled,
  linkageEnabled,
  onBatch,
  onChapterContext,
  onEditMeta,
  onBadgeClick,
  outlineClient,
  outlineChapterNonce,
  onResume,
  panel: controlledPanel,
  onPanelChange,
  granularityItems
}: Props) {
  const [internalPanel, setInternalPanel] = useState<PanelKey>('chapters');
  const panel = controlledPanel ?? internalPanel;
  const setPanel = (key: PanelKey): void => {
    setInternalPanel(key);
    onPanelChange?.(key);
  };
  const [filter, setFilter] = useState('');

  // W1 5a：Ctrl+Alt+O / 工具栏「本章大纲」→ 强制切到「大纲」页签（本章视图由 nonce 触发）
  useEffect(() => {
    if (!outlineChapterNonce) return;
    setPanel('outline');
    // setPanel 为渲染内函数，仅依赖 nonce 即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlineChapterNonce]);

  return <div className="chapter-panel" data-chapter-panel>
    <div className="chapter-panel__tabs">
      <Tabs
        label="左栏面板"
        items={[
          { key: 'chapters', label: '章节' },
          { key: 'knowledge', label: '知识库' },
          { key: 'outline', label: '大纲' }
        ]}
        activeKey={panel}
        onChange={(key) => setPanel(key as PanelKey)}
      />
    </div>
    {/* 三个面板保持挂载：切页签不丢当前章节、选区与批量选择 */}
    <div className="chapter-panel__body" hidden={panel !== 'chapters'}>
      {readFeatureFlag('editor.resumePosition') ? (
        <ResumeWriteCard
          workId={tree.work.id}
          chapters={tree.chapters}
          onResume={(point) => (onResume ? onResume(point) : onOpen(point.chapter_id))}
        />
      ) : null}
      {searchEnabled && (
        <ChapterSearchBox
          tree={tree}
          onFilterChange={setFilter}
          onOpenChapter={onOpen}
          serverSearchEnabled={searchEnabled}
        />
      )}
      <ChapterTree
        tree={tree}
        currentChapterId={currentChapterId}
        onOpen={(chapterId) => onOpen(chapterId)}
        onAction={onAction}
        hooksByChapter={hooksByChapter}
        navigation={healthEnabled ? navigation : undefined}
        searchFilter={searchEnabled ? filter : undefined}
        batchEnabled={batchEnabled}
        onBatch={onBatch}
        keyboardEnabled={keyboardEnabled}
        dragEnabled={dragEnabled}
        linkageEnabled={linkageEnabled}
        onChapterContext={onChapterContext}
        onEditMeta={onEditMeta}
        onBadgeClick={onBadgeClick}
        metaEnabled={metaEnabled}
        {...(granularityItems ? { granularityItems } : {})}
        {...(virtualization !== undefined ? { virtualization } : {})}
      />
    </div>
    <div className="chapter-panel__body" hidden={panel !== 'knowledge'}>
      <KnowledgeDrawer embedded workId={tree.work.id} />
    </div>
    <div className="chapter-panel__body" hidden={panel !== 'outline'}>
      <ChapterOutlinePanel
        workId={tree.work.id}
        chapterId={currentChapterId}
        {...(outlineChapterNonce !== undefined ? { chapterNonce: outlineChapterNonce } : {})}
        {...(outlineClient ? { outlineClient } : {})}
      />
    </div>
  </div>;
}
