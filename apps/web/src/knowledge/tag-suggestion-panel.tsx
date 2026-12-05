// ============================================================================
// M3c-5 知识库增强 · T08 详情建议区（02-技术方案.md §6.2）
//
// 职责：条目详情标签区下方的标签建议面板。
//       - 挂载后拉取一次 pending 建议，每条渲染为一枚虚线 Chip（名称 / 置信度 / 来源 / 理由）
//       - 逐条采纳或忽略：decide({ ids:[id], action:'accept'|'ignore' })
//       - 顶部「全部采纳高置信」：把所有 confidence >= 0.8 的建议一次性 decide
//       - 「生成建议」手动触发 suggest（默认只返回不写库）；「预填高置信」带 apply_prefill
//       - 429 限流（KNOWLEDGE_TAG_SUGGEST_RATE_LIMITED）与 409
//         （KNOWLEDGE_TAG_SUGGEST_ALREADY_DECIDED）有专属提示
//       - 空态 / 加载态沿用现有骨架语义（role=status + Spinner）
// ============================================================================

import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import type { KnowledgeTagCandidate, KnowledgeTagSuggestion } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { knowledgeClient } from './knowledge-client';
import './tag-suggestion-panel.css';

/** 高置信阈值（后端预填阈值一致：≥0.8 才自动预填） */
const HIGH_CONFIDENCE = 0.8;

const SOURCE_LABEL: Record<KnowledgeTagSuggestion['source'], string> = {
  rule: '规则',
  llm: '模型',
  both: '规则+模型'
};

function confidenceText(value: number): string {
  return `${Math.round(value * 100)}%`;
}

interface TagSuggestionPanelProps {
  entryId: string;
  /** 采纳后通知父级刷新条目（标签会变化） */
  onTagsChanged: () => void;
}

/** 标签建议面板（M3c-5 T08）。仅当 knowledge-tag-v2 开关打开时由详情区挂载。 */
export function TagSuggestionPanel({ entryId, onTagsChanged }: TagSuggestionPanelProps) {
  const [suggestions, setSuggestions] = useState<KnowledgeTagSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [candidates, setCandidates] = useState<KnowledgeTagCandidate[]>([]);
  const [candidatesLabel, setCandidatesLabel] = useState<string | null>(null);

  /** 重新拉取 pending 建议列表 */
  const refresh = useCallback(async () => {
    try {
      const items = await knowledgeClient.listEntryTagSuggestions(entryId, { status: 'pending' });
      setSuggestions(items);
      setError(null);
      setRetryable(false);
    } catch (cause) {
      // 列表接口失败也给出可重试的通用文案
      setError(mapError(cause, '标签建议加载失败，请重试。'));
      setRetryable(true);
    } finally {
      setLoading(false);
    }
  }, [entryId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** 逐条或批量采纳 / 忽略 */
  async function decide(ids: string[], action: 'accept' | 'ignore') {
    if (ids.length === 0) return;
    setDeciding(true);
    try {
      await knowledgeClient.decideEntryTagSuggestions(entryId, { ids, action });
      const accepted = action === 'accept';
      setSuggestions((prev) => prev.filter((item) => !ids.includes(item.id)));
      if (accepted) onTagsChanged();
    } catch (cause) {
      const message = mapError(cause, '操作失败，请重试。');
      if (isAlreadyDecided(cause)) {
        // 已处理：该条不再展示，但列表文案要给用户看到
        setError(message);
        setRetryable(false);
        void refresh();
      } else {
        setError(message);
        setRetryable(true);
      }
    } finally {
      setDeciding(false);
    }
  }

  /** 手动建议：apply_prefill 为 false 时只返回候选，不写库 */
  async function runSuggest(applyPrefill: boolean) {
    setSuggesting(true);
    setError(null);
    setRetryable(false);
    try {
      const response = await knowledgeClient.suggestEntryTags(entryId, applyPrefill ? { apply_prefill: true } : undefined);
      setCandidates(response.candidates);
      setCandidatesLabel(applyPrefill ? '预填高置信' : '生成建议');
      setSuggestions(response.items);
      if (applyPrefill && response.prefilled.length > 0) onTagsChanged();
    } catch (cause) {
      setError(mapError(cause, '生成建议失败，请重试。'));
      setRetryable(true);
    } finally {
      setSuggesting(false);
    }
  }

  const highConfidence = suggestions.filter((item) => item.confidence >= HIGH_CONFIDENCE);
  const busy = deciding || suggesting;

  return (
    <section className="kb-suggest" aria-label="标签建议">
      <div className="kb-suggest__header">
        <span className="kb-suggest__title">标签建议</span>
        <div className="kb-suggest__actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void runSuggest(false)}
            loading={suggesting}
            disabled={deciding}
          >
            生成建议
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void runSuggest(true)}
            disabled={suggesting || deciding}
            title="把置信度 ≥80% 的建议直接写入条目标签"
          >
            预填高置信
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void decide(highConfidence.map((item) => item.id), 'accept')}
            disabled={deciding || suggesting || highConfidence.length === 0}
            title={highConfidence.length === 0 ? '暂无高置信建议（≥0.8）' : `采纳 ${highConfidence.length} 条高置信建议`}
          >
            全部采纳高置信
          </Button>
        </div>
      </div>

      {error && (
        <div className="kb-suggest__error" role="alert">
          <p>{error}</p>
          {retryable && (
            <Button variant="ghost" size="sm" onClick={() => void refresh()} disabled={busy}>
              重试
            </Button>
          )}
        </div>
      )}

      {loading ? (
        <div className="kb-suggest__state" role="status">
          <Spinner size="sm" label="正在加载标签建议…" />
        </div>
      ) : suggestions.length === 0 && candidatesLabel === null ? (
        <p className="kb-suggest__empty" role="status">暂无标签建议。</p>
      ) : (
        <ul className="kb-suggest__list">
          {suggestions.map((item) => (
            <li key={item.id} className="kb-suggest__chip">
              <span className="kb-suggest__name">{item.name}</span>
              <span className="kb-suggest__confidence">{confidenceText(item.confidence)}</span>
              <span className="kb-suggest__source">{SOURCE_LABEL[item.source]}</span>
              {item.reason && <span className="kb-suggest__reason" title={item.reason}>{item.reason}</span>}
              <span className="kb-suggest__chip-actions">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void decide([item.id], 'accept')}
                  disabled={deciding || suggesting}
                  aria-label={`采纳建议 ${item.name}`}
                >
                  采纳
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void decide([item.id], 'ignore')}
                  disabled={deciding || suggesting}
                  aria-label={`忽略建议 ${item.name}`}
                >
                  忽略
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {candidatesLabel !== null && (
        <div className="kb-suggest__candidates">
          <p className="kb-suggest__candidates-label">{candidatesLabel}候选（不写库，仅作挑选参考）</p>
          {candidates.length === 0 ? (
            <p className="kb-suggest__empty" role="status">没有新的候选标签。</p>
          ) : (
            <ul className="kb-suggest__list">
              {candidates.map((candidate, index) => (
                <li key={`${candidate.name}-${index}`} className="kb-suggest__chip kb-suggest__chip--candidate">
                  <span className="kb-suggest__name">{candidate.name}</span>
                  <span className="kb-suggest__confidence">{confidenceText(candidate.confidence)}</span>
                  {candidate.reason && <span className="kb-suggest__reason" title={candidate.reason}>{candidate.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** 409：同一建议反向操作 / 重复决策 */
function isAlreadyDecided(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === 'KNOWLEDGE_TAG_SUGGEST_ALREADY_DECIDED';
}

/** 错误码到用户文案：限流与「已处理」有专属提示，其余给通用文案 */
function mapError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    if (cause.code === 'KNOWLEDGE_TAG_SUGGEST_RATE_LIMITED') return '建议过于频繁，请 1 分钟后再试';
    if (cause.code === 'KNOWLEDGE_TAG_SUGGEST_ALREADY_DECIDED') return '该建议已处理，列表已刷新。';
    if (cause.status === 429) return '建议过于频繁，请 1 分钟后再试';
    if (cause.status === 409) return '该建议已处理，列表已刷新。';
  }
  return fallback;
}