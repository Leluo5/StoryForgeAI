// ============================================================================
// M3c-3 知识库 · 抽屉紧凑卡片（方案 D §3.3）
// 依据：docs/01-产品与设计/知识库工作台抽屉设计-方案D.md §3.3
//
// 职责：380px 抽屉内的紧凑卡片（≥72px）——
//       行首类型图标 + 标题单行省略 + ★收藏 + 有大纲标记；
//       次行「类型 · 更新时间 · 置顶」；标签 chips（最多 2 个）；
//       悬停浮现「引用」快捷按钮（≤2 次点击引用路径）。
// M3c-5 T10：可选 onAddToGeneration 时追加「加入生成」按钮（生成前知识注入入口）；
//       不传该回调时 DOM 与改造前完全一致（不渲染占位元素，D18）。
// M3c-5 T13：`knowledge-refs` 开关开启且条目被 2 个以上作品引用时，
//       次行追加「另有 N-1 处」提示（02 §6.4）；开关关闭时不渲染，行为与改造前一致。
// 数据口径：卡片只用 KnowledgeEntrySummary 真实字段，不推断服务端未返回的数值。
// ============================================================================

import type { KnowledgeEntrySummary, KnowledgeEntryType } from '@storyforge/contracts';
import { KNOWLEDGE_TYPE_LABELS } from '@storyforge/contracts';
import { refsFeatureEnabled } from './entry-references';

// R11：类型标签与图标单一来源（contracts KNOWLEDGE_TYPE_LABELS / KNOWLEDGE_ENTRY_TYPES），
// 与 knowledge-manager 的 TypeIcon 同一套字形，避免两稿漂移。
const TYPE_LABELS: Record<KnowledgeEntryType, string> = KNOWLEDGE_TYPE_LABELS;

/** 行首类型图标（与方案 C 的 TypeIcon 同一套字形，保持两稿一致） */
const TYPE_ICONS: Record<KnowledgeEntryType, string> = {
  article: '📄',
  paper: '📊',
  novel: '📖',
  inspiration: '💡',
  setting: '🌍',
  character: '👤',
  plot_template: '🧩',
  reference_work: '📚',
  technique: '✏️',
  reader_feedback: '💬',
  timeline: '🕐'
};

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN');
}

interface Props {
  entry: KnowledgeEntrySummary;
  /** 正在预览该条目（卡片保持选中态） */
  current: boolean;
  /** 引用成功后短暂高亮 */
  referenced: boolean;
  onSelect: (entryId: string) => void;
  onReference: (entryId: string) => void;
  /** M3c-5 T10：「加入本轮生成」入口；不传时不渲染该按钮（保持旧行为） */
  onAddToGeneration?: (entryId: string) => void;
  /** M-Ed-6：「引用到当前段落」（正文知识引用）；不传时保持原「引用」按钮与 DOM */
  onCitation?: ((entryId: string) => void) | undefined;
  /** M-Ed-6：正在创建正文引用（按钮禁用） */
  citing?: boolean | undefined;
}

/** 抽屉紧凑卡片（方案 D §3.3）。卡片整体可点，「引用」为独立按钮。 */
export function DrawerEntryCard({ entry, current, referenced, onSelect, onReference, onAddToGeneration, onCitation, citing = false }: Props) {
  const tags = entry.tags.slice(0, 2);
  const cardClass = referenced ? 'kb-drawer__card kb-drawer__card--referenced' : 'kb-drawer__card';

  return (
    <div className={cardClass} data-entry-id={entry.id} aria-current={current ? 'true' : undefined}>
      <button type="button" className="kb-drawer__card-title-hit" onClick={() => onSelect(entry.id)}>
        <span className="kb-drawer__card-head">
          <span className="kb-drawer__card-icon" aria-hidden="true">
            {TYPE_ICONS[entry.entry_type] ?? '📄'}
          </span>
          <span className="kb-drawer__card-title">{entry.title || '未命名条目'}</span>
          {entry.favorite && <span className="kb-drawer__card-star" title="已收藏" aria-label="已收藏">★</span>}
          {entry.outline_status === 'ready' && (
            <span className="kb-drawer__card-star" title="已有大纲" aria-label="已有大纲">🗂</span>
          )}
        </span>
        <span className="kb-drawer__card-meta">
          <span>{TYPE_LABELS[entry.entry_type] ?? entry.entry_type}</span>
          <span>更新 {formatDate(entry.updated_at)}</span>
          {entry.pinned && <span>已置顶</span>}
          {entry.ref_status && entry.ref_status !== 'active' && (
            <span>引用{entry.ref_status === 'source_deleted' ? '已失效' : '异常'}</span>
          )}
          {/* M3c-5 T13：卡片提示「另有 N-1 处」（受 knowledge-refs 开关控制） */}
          {refsFeatureEnabled() && entry.ref_work_count !== undefined && entry.ref_work_count > 1 && (
            <span className="kb-drawer__card-refs">另有 {entry.ref_work_count - 1} 处</span>
          )}
        </span>
        {tags.length > 0 && (
          <span className="kb-drawer__card-tags">
            {tags.map((tag) => <span key={tag} className="kb-drawer__card-tag">{tag}</span>)}
          </span>
        )}
      </button>
      <button
        type="button"
        className="kb-drawer__card-ref"
        onClick={(event) => { event.stopPropagation(); (onCitation ?? onReference)(entry.id); }}
        disabled={onCitation ? citing : undefined}
        {...(onCitation ? { title: '引用到当前段落' } : {})}
      >
        {onCitation ? '引用到当前段落' : '引用'}
      </button>
      {/* M3c-5 T10：加入本轮生成（仅开关开启时由抽屉传入回调） */}
      {onAddToGeneration && (
        <button
          type="button"
          className="kb-drawer__card-ref kb-drawer__card-add-gen"
          title="加入本轮生成"
          aria-label={`加入生成 ${entry.title || '未命名条目'}`}
          data-testid="add-to-generation"
          onClick={(event) => { event.stopPropagation(); onAddToGeneration(entry.id); }}
        >
          加入生成
        </button>
      )}
    </div>
  );
}
