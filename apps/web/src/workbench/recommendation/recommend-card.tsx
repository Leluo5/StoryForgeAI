// ============================================================================
// M-Rec-1 T05 · 推荐卡片（标题 / 类型 / 主理由 / 展开 / 引用 / 加入生成 / 查看）
// 依据：docs/01-产品与设计/工作台推荐候选集与面板状态机.md §七
//       docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §四 理由展开 §4.1-4.3
//
// 职责：
//   - 默认收起只显示 primary；点击 ▾ 或理由行展开 ≤3 条次要信号（§4.1）
//   - 不展示原始百分数（除非设置开启）——权重仅调试期透出
//   - 主按钮：surface=editor 偏「引用」、roleplay 偏「加入生成」；次要始终「查看」
//   - 卡片操作态：citing / added / cited（§七）
//   - 「查看」调用 onOpen(entryId) → 知识抽屉定位条目
//
// 纯展示组件：状态与回调由面板注入，不直接触碰 store / 网络。
// 依赖：@storyforge/contracts 类型 + @storyforge/ui Button。
// ============================================================================

import { Button } from '@storyforge/ui';
import type { RecommendFeedbackReason, RecommendItem, RecommendSurface } from '@storyforge/contracts';
import type { RecommendCardStatus } from './recommendation-reducer';

interface RecommendCardProps {
  item: RecommendItem;
  surface: RecommendSurface;
  /** 卡片操作态（idle / citing / added / cited / fail） */
  status: RecommendCardStatus;
  /** 是否已展开理由 */
  reasonOpen: boolean;
  /** 是否展示原始权重（设置开启时） */
  showWeights: boolean;
  onToggleReason: (id: string) => void;
  onCite: (item: RecommendItem) => void;
  onAddGeneration: (item: RecommendItem) => void;
  onOpen: (entryId: string) => void;
  /** W20：三档负反馈（不感兴趣 / 不相关 / 已掌握） */
  onFeedback?: (entryId: string, reason: RecommendFeedbackReason) => void;
  /** 本次会话已提交的反馈档位（用于按钮态） */
  feedbackGiven?: RecommendFeedbackReason | undefined;
}

/** 主按钮文案：editor 偏「引用」，roleplay 偏「加入生成」（§七） */
function primaryLabel(surface: RecommendSurface): string {
  return surface === 'roleplay' ? '加入生成' : '引用';
}

/** 主按钮是否可用：已加入/已引用时禁用 */
function primaryDisabled(status: RecommendCardStatus): boolean {
  return status === 'added' || status === 'cited';
}

/**
 * 理由展开内容：主理由 + ≤3 条次要信号（详细设计 §4.3）。
 * signals 由服务端按 breakdown ≥0.3 降序最多 3 条；此处仅展示，不再二次截断。
 */
function ReasonDetail({ item, showWeights }: { item: RecommendItem; showWeights: boolean }) {
  const { reason_detail: detail } = item;
  return (
    <div className="recommend-card__reason" role="group" aria-label="推荐理由详情">
      <p className="recommend-card__reason-primary">{detail.primary}</p>
      {detail.signals.length > 0 && (
        <ul className="recommend-card__signals">
          {detail.signals.map((signal) => (
            <li key={signal.key} className="recommend-card__signal">
              <span className="recommend-card__signal-label">{signal.label}</span>
              {showWeights && typeof signal.weight === 'number' && (
                <span className="recommend-card__signal-weight">
                  {(signal.weight * 100).toFixed(0)}%
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RecommendCard({
  item,
  surface,
  status,
  reasonOpen,
  showWeights,
  onToggleReason,
  onCite,
  onAddGeneration,
  onOpen,
  onFeedback,
  feedbackGiven
}: RecommendCardProps) {
  const hasSignals = item.reason_detail.signals.length > 0;
  const FEEDBACK_OPTIONS: Array<{ reason: RecommendFeedbackReason; label: string }> = [
    { reason: 'not_interested', label: '不感兴趣' },
    { reason: 'irrelevant', label: '不相关' },
    { reason: 'already_known', label: '已掌握' }
  ];

  return (
    <article
      className={`recommend-card${status === 'citing' ? ' is-citing' : ''}${status === 'cited' ? ' is-cited' : ''}${status === 'added' ? ' is-added' : ''}`}
      data-entry-id={item.id}
      aria-label={`推荐：${item.title}`}
    >
      <header className="recommend-card__header">
        <span className="recommend-card__type" title={item.type}>{item.type}</span>
        <h3 className="recommend-card__title" title={item.title}>{item.title}</h3>
      </header>

      {item.preview && <p className="recommend-card__preview">{item.preview}</p>}

      {/* W20 T03：降权可解释——只降权不屏蔽，卡片上明示原因 */}
      {item.downranked || feedbackGiven ? (
        <p className="recommend-card__downranked" role="status">因此前忽略已降权</p>
      ) : null}

      {/* 主理由行：点击整行展开/收起（不跳页，§4.1） */}
      <button
        type="button"
        className={`recommend-card__reason-toggle${reasonOpen ? ' is-open' : ''}`}
        onClick={() => onToggleReason(item.id)}
        aria-expanded={reasonOpen}
        aria-controls={`recommend-reason-${item.id}`}
      >
        <span className="recommend-card__reason-primary-line">{item.reason}</span>
        {hasSignals && (
          <span className="recommend-card__chevron" aria-hidden="true">
            {reasonOpen ? '▴' : '▾'}
          </span>
        )}
      </button>

      {reasonOpen && (
        <div id={`recommend-reason-${item.id}`}>
          <ReasonDetail item={item} showWeights={showWeights} />
        </div>
      )}

      <footer className="recommend-card__actions">
        <Button
          variant="primary"
          size="sm"
          disabled={primaryDisabled(status)}
          loading={status === 'citing'}
          onClick={() => onCite(item)}
        >
          {status === 'citing' ? '引用中' : status === 'cited' ? '已引用' : primaryLabel(surface)}
        </Button>
        {surface !== 'roleplay' && (
          <Button
            variant="secondary"
            size="sm"
            disabled={status === 'added'}
            onClick={() => onAddGeneration(item)}
          >
            {status === 'added' ? '已加入' : '加入生成'}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => onOpen(item.id)}>
          查看
        </Button>
      </footer>
      {onFeedback ? (
        <div className="recommend-card__feedback" role="group" aria-label="负反馈">
          {FEEDBACK_OPTIONS.map((option) => (
            <button
              key={option.reason}
              type="button"
              aria-pressed={feedbackGiven === option.reason}
              disabled={feedbackGiven === option.reason}
              onClick={() => onFeedback(item.id, option.reason)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}