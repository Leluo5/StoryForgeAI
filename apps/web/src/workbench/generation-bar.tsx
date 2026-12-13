// ============================================================================
// M3c-5 T10 · 生成前知识注入 · 生成前确认条（工作台挂载）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.3
//
// 职责：
//   - 展示本轮待带入条目（「将带入：标题（类型）、…」），提供 生成 / 更改 / 清空
//   - 挂载后向服务端解析注入包（knowledgeClient.fetchKnowledgeInjection），
//     用于确认展示；任何失败（含开关关闭的 503 KNOWLEDGE_INJECTION_DISABLED）都静默降级：
//     不清空选择、不展示错误，仅按本地 selection 显示标题（fail-open）
//   - 无选中条目时整条不渲染（返回 null）
//   - 生成失败时保留选择（onGenerateStarted），并在条内以 role=alert 展示错误
// 说明：文案字面量为验收口径，测试按此断言，勿随意改写。
// ============================================================================

import { useEffect, useState } from 'react';
import { Button } from '@storyforge/ui';
import type { KnowledgeInjectionRef } from '@storyforge/contracts';
import { knowledgeClient } from '../knowledge/knowledge-client';
import { GENERATION_SELECTION_LIMIT, type GenerationSelectionItem } from './generation-selection';
import './generation-bar.css';

interface Props {
  /** 当前作品 id（注入包按作品解析） */
  workId: string;
  /** 本轮已选待带入条目（空时不渲染整条） */
  selection: GenerationSelectionItem[];
  /** 因超过上限而被移除的条目数 */
  rejectedCount: number;
  onGenerate: () => void | Promise<void>;
  onOpenDrawer: () => void;
  onClear: () => void;
  /** M-Rec-1 T06：逐条移除（确认条 chip 的 ×）；父级同步清 extras 与确认条 */
  onRemove: (entryId: string) => void;
  /** 生成提交失败：父级据此保留本轮选择，便于重试 */
  onGenerateStarted: () => void;
  /** 生成成功：父级清空本轮选择 */
  onGenerateSuccess: () => void;
}

/** 待带入条目 chip：标题（类型）+ 逐条移除按钮 */
function SelectionChip({
  entry,
  onRemove
}: {
  entry: GenerationSelectionItem;
  onRemove: (entryId: string) => void;
}) {
  return (
    <span className="generation-bar__chip" data-testid={`generation-bar-chip-${entry.entry_id}`}>
      <span className="generation-bar__chip-label">
        {entry.title}（{entry.entry_type}）
      </span>
      <button
        type="button"
        className="generation-bar__chip-remove"
        aria-label={`移除 ${entry.title}`}
        title={`移除 ${entry.title}`}
        onClick={() => onRemove(entry.entry_id)}
      >
        ×
      </button>
    </span>
  );
}

/** 生成前确认条：展示将带入条目 + 生成/更改/清空；注入包解析失败静默降级 */
export function GenerationBar({
  workId,
  selection,
  rejectedCount,
  onGenerate,
  onOpenDrawer,
  onClear,
  onRemove,
  onGenerateStarted,
  onGenerateSuccess
}: Props) {
  // 注入包引用（解析成功后的原文摘要来源）；仅用于展示，失败保持空
  const [refs, setRefs] = useState<KnowledgeInjectionRef[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // 依赖条目 id 序列：顺序变化即重新解析（items 引用可能变但 id 序列不变时无需重发）
  const entryIds = selection.map((entry) => entry.entry_id).join(',');

  useEffect(() => {
    if (selection.length === 0) return;
    let cancelled = false;
    setRefs([]);
    void knowledgeClient
      .fetchKnowledgeInjection(workId, selection.map((entry) => entry.entry_id))
      .then((injection) => {
        if (!cancelled) setRefs(injection.refs);
      })
      .catch(() => {
        // fail-open：开关关闭（503 KNOWLEDGE_INJECTION_DISABLED）或网络异常时按本地 selection 展示，不清空、不提示
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId, entryIds]);

  if (selection.length === 0) return null;

  async function handleGenerate(): Promise<void> {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      await onGenerate();
      onGenerateSuccess();
    } catch (cause) {
      onGenerateStarted();
      setError(cause instanceof Error ? cause.message : '任务发起失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="generation-bar" data-testid="generation-bar">
      <div className="generation-bar__list" data-testid="generation-bar-list">
        <span className="generation-bar__list-label">将带入：</span>
        {selection.map((entry) => (
          <SelectionChip key={entry.entry_id} entry={entry} onRemove={onRemove} />
        ))}
      </div>
      {refs.length > 0 ? (
        <p className="generation-bar__refs" aria-hidden="true">
          {refs.length} 条已解析
        </p>
      ) : null}
      {rejectedCount > 0 ? (
        <p className="generation-bar__notice" role="status">
          最多带入 {GENERATION_SELECTION_LIMIT} 条，已移除 {rejectedCount} 条
        </p>
      ) : null}
      {error ? (
        <p className="generation-bar__error" role="alert">生成失败：{error}</p>
      ) : null}
      <div className="generation-bar__actions">
        <Button variant="primary" size="sm" loading={submitting} onClick={() => void handleGenerate()}>
          生成
        </Button>
        <Button variant="secondary" size="sm" title="打开知识库抽屉调整待带入条目" onClick={onOpenDrawer}>
          更改
        </Button>
        <Button variant="ghost" size="sm" aria-label="清空待带入条目" onClick={onClear}>
          清空
        </Button>
      </div>
    </div>
  );
}