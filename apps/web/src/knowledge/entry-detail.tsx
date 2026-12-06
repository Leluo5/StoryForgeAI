import { useState, type JSX } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import type { KnowledgeEntryDetail } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { useEntryReferences } from './entry-references';
import { EntryViewToggle, type KnowledgeEntryView } from './entry-view-toggle';
import { StructuredTemplate } from './structured-template';
import { TagSuggestionPanel } from './tag-suggestion-panel';

interface Props {
  detail: KnowledgeEntryDetail | null;
  loading: boolean;
  /** 版本冲突信息（409 VERSION_CONFLICT）：非 null 时展示版本提示 */
  versionConflict: { currentVersion: number } | null;
  onReload: () => void;
}

/**
 * 引用作品块（M3c-5 T13，02 §6.4 / D16）：元信息行下展示引用规模，
 * 作品数 ≥2 时可展开/收起作品名与各自引用次数。
 * 与删除确认弹窗共用 `references` 预检数据源；计数为 0 不渲染；
 * 预检失败降级为提示，不阻断详情。
 */
function ReferenceWorks({ entryId, refWorkCount }: { entryId: string; refWorkCount?: number | undefined }): JSX.Element {
  const { preview, failed } = useEntryReferences(entryId);
  const [open, setOpen] = useState(false);

  if (failed) {
    return <p className="entry-detail__refs-error" role="status">引用作品信息暂不可用。</p>;
  }
  if (preview && preview.references.length === 0 && refWorkCount === 0) {
    return <p className="entry-detail__refs-empty" role="status">该条目尚未被任何作品引用。</p>;
  }
  if (!preview) return <span />;

  const workCount = preview.references.length;
  const expandable = workCount >= 2;

  return (
    <div className="entry-detail__refs">
      <button
        type="button"
        className="entry-detail__refs-toggle"
        onClick={() => { if (expandable) setOpen((value) => !value); }}
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
      >
        被 {workCount} 个作品引用，共 {preview.total_refs} 次
        {expandable ? (open ? ' ▾' : ' ▸') : ''}
      </button>
      {expandable && open && (
        <ul className="entry-detail__refs-list">
          {preview.references.map((ref) => (
            <li key={ref.work_id} className="entry-detail__refs-item">
              <span>{ref.work_title || '未命名作品'}</span>
              <span className="entry-detail__refs-count">{ref.ref_count} 次</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 条目详情（M3c-3 T31）：原文 / 结构化双视图 + 11 类分块 + 版本冲突提示。
 * R12：结构化内容统一由共享渲染器 StructuredTemplate 渲染（entry-detail 与
 * knowledge-manager 详情面板双入口共用），存量旧结构自动降级占位。
 * 满足 F2 §8.1：切换保留阅读位置（视图内容不卸载，滚动由容器持有）；
 * 409 VERSION_CONFLICT 展示「重新加载」，不覆盖用户本地编辑。
 */
export function EntryDetail({ detail, loading, versionConflict, onReload }: Props) {
  const [view, setView] = useState<KnowledgeEntryView>('original');

  if (loading) {
    return <div className="entry-detail knowledge-loading" role="status"><Spinner label="正在加载详情…" /></div>;
  }
  if (!detail) {
    return <p className="entry-detail knowledge-empty" role="status">选择左侧条目查看详情。</p>;
  }

  const structuredDisabled = !detail.structured || detail.structure_status !== 'ready';
  // M3c-5 T08：标签建议区仅在 knowledge-tag-v2 开关打开时渲染（关闭时行为与旧版一致）
  const tagSuggestionEnabled = readFeatureFlag('knowledge-tag-v2');
  // M3c-5 T13：引用作品展开区仅在 knowledge-refs 开关打开时渲染（D18）
  const refsEnabled = readFeatureFlag('knowledge-refs');

  return (
    <div className="entry-detail">
      <header className="entry-detail__header">
        <h3>{detail.title}</h3>
        <div className="entry-detail__meta">
          <span>{detail.entry_type}</span>
          <span>{detail.tags.join('、') || '无标签'}</span>
          {detail.favorite && <span>已收藏</span>}
          {detail.pinned && <span>已置顶</span>}
        </div>
      </header>

      {refsEnabled && <ReferenceWorks entryId={detail.id} refWorkCount={detail.ref_work_count} />}

      {tagSuggestionEnabled && (
        <TagSuggestionPanel entryId={detail.id} onTagsChanged={onReload} />
      )}

      {versionConflict && (
        <div className="entry-version-conflict" role="alert">
          <p>该条目已在别处被更新（服务器版本 {versionConflict.currentVersion}）。重新加载可获取最新内容；你当前的本地编辑不会丢失。</p>
          <Button variant="primary" size="sm" onClick={onReload}>重新加载</Button>
        </div>
      )}

      <EntryViewToggle value={view} structuredDisabled={structuredDisabled} onChange={setView} />

      {view === 'original' ? (
        <div className="entry-detail__original" data-view="original">
          {detail.original_text.split('\n').map((line, i) => (
            <p key={i} className="entry-original-line">{line || '\u00A0'}</p>
          ))}
        </div>
      ) : (
        <div className="entry-detail__structured" data-view="structured">
          {detail.structured ? <StructuredTemplate entryType={detail.entry_type} structured={detail.structured} /> : (
            <p className="knowledge-empty" role="status">暂无结构化结果。</p>
          )}
        </div>
      )}
    </div>
  );
}
