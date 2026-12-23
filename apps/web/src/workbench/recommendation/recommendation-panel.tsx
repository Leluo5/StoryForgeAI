// ============================================================================
// M-Rec-1 T05 · 推荐面板（八态渲染 + 防抖 + reqId 竞态 + 换一批 + 角标）
// 依据：docs/01-产品与设计/工作台推荐候选集与面板状态机.md §五 组件树 §六 状态机
//       docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §四 §五
//
// 职责：
//   - 八态：collapsed 条带 / opening / loading 骨架 3 条 / ready / stale 缓存弱提示 /
//     error 插画+重试 / empty_cold 冷启动+去录入 / empty_hint 继续写作（§6.1）
//   - 防抖：文本 800ms、角色 300ms（§6.3）；reqId 竞态丢弃（G2）
//   - 换一批：exclude = 当前展示 ∪ 本批，连续 3 次清空（§6.3）
//   - 角标：ready 且存在 score>0.5 的新 id → 折叠条带角标，打开后清零（§6.4）
//   - 三动作：引用（createRefs 通路）/ 加入生成（GenerationExtras）/ 查看（知识抽屉定位）
//   - 失败不阻塞编辑器：error/stale 只影响本面板（D01）
//
// 依赖：recommendation-reducer（状态机）、recommendation-client（数据访问）、
//       generation-extras-store（双向同步）、RecommendCard（卡片）、knowledge-client（引用）。
// ============================================================================

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Button } from '@storyforge/ui';
import type { RecommendContextInput, RecommendItem, RecommendSurface } from '@storyforge/contracts';
import { RECOMMEND_DISPLAY_DEFAULT, RECOMMEND_RETURN_MAX } from '@storyforge/contracts';
import { knowledgeClient } from '../../knowledge/knowledge-client';
import { fetchRecommend, reportEvents } from './recommendation-client';
import {
  CHARACTER_DEBOUNCE_MS,
  NEXT_BATCH_CLEAR_THRESHOLD,
  TEXT_DEBOUNCE_MS,
  cardStatusOf,
  createRecommendationPanelState,
  isReasonOpen,
  recommendationPanelReducer,
  visibleItems
} from './recommendation-reducer';
import { generationExtrasStore } from './generation-extras-store';
import { RecommendCard } from './recommend-card';
import { resetRecommendFeedback, submitRecommendFeedback } from './recommendation-feedback-client';
import type { RecommendFeedbackReason } from '@storyforge/contracts';
import './recommendation-panel.css';

/** 面板外部注入的推荐上下文来源（工作台按当前章节/光标/角色填充） */
export interface RecommendationContextSource {
  textWindow?: string;
  sceneCharacterIds?: string[];
  sceneCharacterNames?: string[];
  workTags?: string[];
  chapterTags?: string[];
  recentRefIds?: string[];
}

export interface RecommendationPanelProps {
  workId: string;
  chapterId: string | null;
  surface: RecommendSurface;
  /** 推荐功能开关（关闭时整块不渲染，D13 fail-open） */
  enabled: boolean;
  /** 上下文快照 + 版本号；版本号变化触发防抖刷新（文本 800ms / 角色 300ms） */
  context: RecommendationContextSource;
  contextVersion: number;
  /** 展示原始权重（设置开启） */
  showWeights?: boolean;
  /** 抽屉内嵌推荐条：挂载即展开并请求（默认 false，右栏仍从折叠条带开始） */
  autoOpen?: boolean;
  /** 「查看」：打开知识库抽屉并定位条目 */
  onOpen: (entryId: string) => void;
  /** 「去录入」（冷启动）：打开知识库抽屉快速录入 */
  onEnterContent?: () => void;
}

/** loading 骨架条数（§6.1：骨架 3 条） */
const SKELETON_COUNT = 3;

/** 展开后的骨架占位文案（避免 a11y 空标签） */
function SkeletonList() {
  return (
    <div className="recommend-panel__skeleton" aria-hidden="true">
      {Array.from({ length: SKELETON_COUNT }).map((_, index) => (
        <div key={index} className="recommend-panel__skeleton-card">
          <span className="recommend-panel__skeleton-line recommend-panel__skeleton-line--title" />
          <span className="recommend-panel__skeleton-line" />
          <span className="recommend-panel__skeleton-line recommend-panel__skeleton-line--short" />
        </div>
      ))}
    </div>
  );
}

export function RecommendationPanel({
  workId,
  chapterId,
  surface,
  enabled,
  context,
  contextVersion,
  showWeights = false,
  autoOpen = false,
  onOpen,
  onEnterContent
}: RecommendationPanelProps) {
  const [state, dispatch] = useReducer(
    recommendationPanelReducer,
    undefined,
    createRecommendationPanelState
  );
  const [expanded, setExpanded] = useState(false);
  // W20 T03：三档负反馈的本地回显（服务端系数/冷却为准；提交失败回退按钮态）
  const [feedbackGiven, setFeedbackGiven] = useState<Record<string, RecommendFeedbackReason>>({});
  // 最新上下文与 reqId（请求发起时的快照，供竞态与 exclude 使用）
  const contextRef = useRef<RecommendationContextSource>(context);
  contextRef.current = context;
  // 上一次渲染的上下文：判断「仅文本变化」需与旧值比较，
  // contextRef.current 在渲染时已同步为最新值，直接比较会恒为文本未变。
  const prevContextRef = useRef<RecommendationContextSource>(context);
  const stateRef = useRef(state);
  stateRef.current = state;
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 首次打开后发一次请求；后续按上下文版本号防抖刷新
  const inited = useRef(false);

  const latestReqId = useCallback((): string => {
    const next = crypto.randomUUID();
    dispatch({ type: 'FETCH_START', reqId: next });
    return next;
  }, []);

  const runFetch = useCallback((excludeOverride?: string[]): void => {
    const reqId = latestReqId();
    const { textWindow, sceneCharacterIds, sceneCharacterNames, workTags, chapterTags, recentRefIds } = contextRef.current;
    const body: RecommendContextInput = {
      ...(chapterId ? { chapter_id: chapterId } : {}),
      text_window: textWindow ?? '',
      scene_character_ids: sceneCharacterIds ?? [],
      scene_character_names: sceneCharacterNames ?? [],
      work_tags: workTags ?? [],
      chapter_tags: chapterTags ?? [],
      recent_ref_ids: recentRefIds ?? [],
      // 换一批：dispatch(NEXT_BATCH) 在批处理内不会同步更新 stateRef，
      // 故由调用方预计算 exclude 传入，避免读取到滞后的旧值（G2 竞态口径）
      exclude_ids: excludeOverride ?? stateRef.current.excludeIds,
      surface,
      limit: RECOMMEND_RETURN_MAX,
      req_id: reqId
    };
    void fetchRecommend(workId, body)
      .then((response) => dispatch({ type: 'FETCH_OK', reqId, response }))
      .catch((cause: unknown) => dispatch({
        type: 'FETCH_FAIL',
        reqId,
        message: cause instanceof Error ? cause.message : '推荐加载失败'
      }));
  }, [chapterId, surface, workId, latestReqId]);

  // 曝光上报：ready 后批量上报 impress（可丢，D10），失败静默
  useEffect(() => {
    if (state.status !== 'ready' || state.items.length === 0) return;
    void reportEvents(workId, state.items.map((item, position) => ({
      type: 'impress' as const,
      entry_id: item.id,
      ...(chapterId ? { chapter_id: chapterId } : {}),
      position,
      ts: Date.now()
    }))).catch(() => {
      // 事件可丢：上报失败不影响面板（D10）
    });
    // 仅在一轮 ready 后上报一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, state.items]);

  // 抽屉推荐条：挂载即展开（collapsed → opening），随后复用同一「首次打开」effect 发请求
  useEffect(() => {
    if (!enabled || !autoOpen) return;
    dispatch({ type: 'OPEN' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, autoOpen]);

  // 首次打开：立即请求（opening → loading）
  useEffect(() => {
    if (!enabled) return;
    if (state.status === 'opening') {
      dispatch({ type: 'OPENING_DONE' });
      runFetch();
      inited.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status, enabled]);

  // 上下文变更防抖：角色 300ms、文本 800ms（§6.3）。首次初始化不防抖。
  useEffect(() => {
    if (!inited.current) return;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    const prev = prevContextRef.current;
    const isTextOnly =
      (prev.textWindow ?? '') !== (context.textWindow ?? '') &&
      (prev.sceneCharacterIds ?? []).join(',') === (context.sceneCharacterIds ?? []).join(',');
    // 记录本次为下一次的「旧上下文」
    prevContextRef.current = context;
    // 角色变化用短防抖，文本变化用长防抖
    const delay = isTextOnly ? TEXT_DEBOUNCE_MS : CHARACTER_DEBOUNCE_MS;
    dispatch({ type: 'CONTEXT_CHANGED' });
    debounceTimer.current = setTimeout(() => {
      if (stateRef.current.open) runFetch();
    }, delay);
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextVersion]);

  // 卸载清理定时器
  useEffect(() => () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
  }, []);

  /** 引用：复用知识库「引用到作品」通路，成功后标记已引用并上报 cite 事件 */
  const handleCite = useCallback(
    async (item: RecommendItem): Promise<void> => {
      if (!workId || stateRef.current.citingIds.includes(item.id)) return;
      dispatch({ type: 'CITE_START', id: item.id });
      try {
        await knowledgeClient.createRefs(workId, { entry_ids: [item.id] });
        dispatch({ type: 'CITE_SUCCESS', id: item.id });
        void reportEvents(workId, [{ type: 'cite', entry_id: item.id, ...(chapterId ? { chapter_id: chapterId } : {}), ts: Date.now() }])
          .catch(() => {});
      } catch (cause: unknown) {
        dispatch({
          type: 'CITE_FAIL',
          id: item.id,
          message: cause instanceof Error ? cause.message : '引用失败'
        });
      }
    },
    [workId, chapterId]
  );

  /** 加入生成：契约版 GenerationExtras（entry → extra_entry_ids，character → extra_focus_ids） */
  const handleAddGeneration = useCallback((item: RecommendItem): void => {
    if (item.kind === 'character') {
      generationExtrasStore.dispatch({ type: 'ADD_FOCUS', id: item.id, label: item.title });
    } else {
      generationExtrasStore.dispatch({ type: 'ADD_ENTRY', item });
    }
    dispatch({ type: 'ADD_GENERATION', id: item.id });
    void reportEvents(workId, [{ type: 'add_gen', entry_id: item.id, ...(chapterId ? { chapter_id: chapterId } : {}), ts: Date.now() }])
      .catch(() => {});
  }, [workId, chapterId]);

  // W20 T03：三档负反馈——先回显按钮态，再提交；失败回退（不改正文、不删条目）
  const handleFeedback = useCallback(async (entryId: string, reason: RecommendFeedbackReason): Promise<void> => {
    setFeedbackGiven((prev) => ({ ...prev, [entryId]: reason }));
    try {
      await submitRecommendFeedback(workId, entryId, reason);
    } catch {
      setFeedbackGiven((prev) => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
    }
  }, [workId]);

  // 恢复默认偏好：清空本作品全部负反馈，面板回到无降权态
  const handleResetFeedback = useCallback(async (): Promise<void> => {
    try {
      await resetRecommendFeedback(workId);
      setFeedbackGiven({});
    } catch {
      // 失败保留原回显，用户可重试
    }
  }, [workId]);

  if (!enabled) return null;

  // ── collapsed：条带 + 角标（§6.1）
  if (state.status === 'collapsed') {
    return (
      <section className="recommend-panel is-collapsed" aria-label="智能推荐">
        <button
          type="button"
          className="recommend-panel__trigger"
          onClick={() => dispatch({ type: 'OPEN' })}
        >
          <span className="recommend-panel__trigger-label">智能推荐</span>
          {state.badge > 0 && (
            <span className="recommend-panel__badge" aria-label={`${state.badge} 条新推荐`}>{state.badge}</span>
          )}
        </button>
      </section>
    );
  }

  const items = visibleItems(state, expanded);
  const canExpand = state.items.length > RECOMMEND_DISPLAY_DEFAULT;
  const hasActions = state.items.length > 0 && state.items.some((item) => item.actions.includes('cite') || item.actions.includes('add_to_generation'));

  return (
    <section className={`recommend-panel is-${state.status}`} aria-label="智能推荐">
      <header className="recommend-panel__header">
        <h2 className="recommend-panel__title">智能推荐</h2>
        <div className="recommend-panel__toolbar">
          {state.status === 'ready' && canExpand && (
            <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded((prev) => !prev)}>
              {expanded ? '收起' : `展开全部 ${state.items.length}`}
            </Button>
          )}
          {state.status === 'ready' && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                // 与 reducer NEXT_BATCH 同口径预计算：当前展示 ∪ 本批；连续 3 次清空防挖空
                const nextCount = state.nextBatchCount + 1;
                const reached = nextCount >= NEXT_BATCH_CLEAR_THRESHOLD;
                const exclude = reached
                  ? []
                  : [...state.excludeIds, ...state.items.map((item) => item.id)];
                dispatch({ type: 'NEXT_BATCH' });
                runFetch(exclude);
              }}
            >
              换一批
            </Button>
          )}
          <Button variant="ghost" size="sm" aria-label="折叠推荐面板" onClick={() => dispatch({ type: 'CLOSE' })}>
            折叠
          </Button>
          {state.status === 'ready' ? (
            <Button variant="ghost" size="sm" onClick={() => void handleResetFeedback()}>
              恢复默认偏好
            </Button>
          ) : null}
        </div>
      </header>

      {/* stale：展示缓存 + 弱提示（§6.1） */}
      {state.status === 'stale' && (
        <p className="recommend-panel__notice" role="status">网络不稳，显示缓存</p>
      )}

      {/* loading / opening：骨架 3 条，保留上一版列表（不闪空） */}
      {(state.status === 'loading' || state.status === 'opening') && (
        <SkeletonList />
      )}

      {/* error：无缓存时插画 + 重试，不阻塞编辑器（§6.1 / G1） */}
      {state.status === 'error' && (
        <div className="recommend-panel__empty" role="alert">
          <p className="recommend-panel__empty-icon" aria-hidden="true">✦</p>
          <p className="recommend-panel__empty-title">推荐加载失败</p>
          {state.citeError && <p className="recommend-panel__empty-hint">{state.citeError}</p>}
          <p className="recommend-panel__empty-hint">编辑器不受影响，可稍后重试。</p>
          <Button variant="primary" size="sm" onClick={() => { dispatch({ type: 'RETRY' }); runFetch(); }}>
            重试
          </Button>
        </div>
      )}

      {/* empty_cold：冷启动文案 + 去录入（§6.1） */}
      {state.status === 'empty_cold' && (
        <div className="recommend-panel__empty">
          <p className="recommend-panel__empty-title">还没有可推荐的内容</p>
          <p className="recommend-panel__empty-hint">先录入一些设定或角色，推荐会更准。</p>
          {onEnterContent && (
            <Button variant="primary" size="sm" onClick={onEnterContent}>去录入</Button>
          )}
        </div>
      )}

      {/* empty_hint：有上下文但无命中（§6.1） */}
      {state.status === 'empty_hint' && (
        <div className="recommend-panel__empty">
          <p className="recommend-panel__empty-title">暂时没有合适的推荐</p>
          <p className="recommend-panel__empty-hint">继续写作以获得推荐</p>
        </div>
      )}

      {/* ready：卡片列表 */}
      {state.status === 'ready' && items.length > 0 && (
        <div className="recommend-panel__list">
          {items.map((item) => (
            <RecommendCard
              key={item.id}
              item={item}
              surface={surface}
              status={cardStatusOf(state, item.id)}
              reasonOpen={isReasonOpen(state, item.id)}
              showWeights={showWeights}
              onToggleReason={(id) => dispatch({ type: 'TOGGLE_REASON', id })}
              onCite={(candidate) => void handleCite(candidate)}
              onAddGeneration={handleAddGeneration}
              onOpen={onOpen}
              onFeedback={(entryId, reason) => void handleFeedback(entryId, reason)}
              feedbackGiven={feedbackGiven[item.id]}
            />
          ))}
          {hasActions && state.citeError && (
            <p className="recommend-panel__cite-error" role="alert">{state.citeError}</p>
          )}
        </div>
      )}

      {/* 降级提示（一跳失败 / 行为库不可用，弱提示不阻断） */}
      {state.degraded && state.status === 'ready' && (
        <p className="recommend-panel__notice" role="status">部分推荐来源暂不可用，结果可能不完整</p>
      )}
    </section>
  );
}