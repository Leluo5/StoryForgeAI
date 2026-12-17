// M-Rec-1 T05 · recommendation-reducer 单测（八态迁移表 + 竞态 + 换一批 + 角标）
import { describe, expect, it } from 'vitest';
import type { RecommendItem, RecommendResponse } from '@storyforge/contracts';
import {
  BADGE_SCORE_THRESHOLD,
  NEXT_BATCH_CLEAR_THRESHOLD,
  cardStatusOf,
  createRecommendationPanelState,
  recommendationPanelReducer,
  visibleItems
} from './recommendation-reducer';
import type { RecommendationPanelState } from './recommendation-reducer';

function item(id: string, score = 0.6, overrides: Partial<RecommendItem> = {}): RecommendItem {
  return {
    id,
    kind: 'entry',
    type: '设定',
    title: `条目${id}`,
    preview: '',
    score,
    reason: '相关',
    reason_detail: { primary: '主理由', signals: [] },
    actions: ['cite', 'add_to_generation', 'open'],
    in_generation: false,
    downranked: false,
    ...overrides
  };
}

function response(items: RecommendItem[], reqId: string, extra: Partial<RecommendResponse> = {}): RecommendResponse {
  return {
    req_id: reqId,
    items,
    pool_size: items.length,
    degraded: false,
    reasons: [],
    empty_reason: items.length === 0 ? 'no_hint' : null,
    ...extra
  };
}

describe('recommendationPanelReducer · 八态迁移', () => {
  it('OPEN 折叠→opening 并清角标', () => {
    const s = recommendationPanelReducer({ ...createRecommendationPanelState(), badge: 3 }, { type: 'OPEN' });
    expect(s.status).toBe('opening');
    expect(s.badge).toBe(0);
  });

  it('OPENING_DONE opening→loading', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    expect(s.status).toBe('loading');
  });

  it('FETCH_OK 竞态丢弃：reqId 不等不触碰状态', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    const before = s;
    const after = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r2', response: response([item('a')], 'r2') });
    expect(after).toBe(before);
    expect(after.status).toBe('loading');
  });

  it('FETCH_OK 正常返回 ready 且缓存候选', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a'), item('b')], 'r1') });
    expect(s.status).toBe('ready');
    expect(s.items).toHaveLength(2);
    expect(s.cache).toHaveLength(2);
    expect(s.emptyReason).toBeNull();
  });

  it('FETCH_OK 空列表 + cold_start → empty_cold', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, {
      type: 'FETCH_OK', reqId: 'r1',
      response: response([], 'r1', { empty_reason: 'cold_start' })
    });
    expect(s.status).toBe('empty_cold');
    expect(s.emptyReason).toBe('cold_start');
  });

  it('FETCH_OK 空列表 + no_hint → empty_hint', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, {
      type: 'FETCH_OK', reqId: 'r1',
      response: response([], 'r1', { empty_reason: 'no_hint' })
    });
    expect(s.status).toBe('empty_hint');
  });

  it('FETCH_FAIL 有缓存 → stale（展示缓存 + 待刷新）', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a')], 'r1') });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r2' });
    s = recommendationPanelReducer(s, { type: 'FETCH_FAIL', reqId: 'r2' });
    expect(s.status).toBe('stale');
    expect(s.items).toHaveLength(1);
    expect(s.needsRefresh).toBe(true);
  });

  it('FETCH_FAIL 无缓存 → error', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_FAIL', reqId: 'r1', message: '网络断开' });
    expect(s.status).toBe('error');
    expect(s.citeError).toBe('网络断开');
  });

  it('CLOSE 折叠并保留 lastItems 快照基准', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a'), item('b')], 'r1') });
    s = recommendationPanelReducer(s, { type: 'CLOSE' });
    expect(s.status).toBe('collapsed');
    expect(s.open).toBe(false);
    expect(s.cache).toHaveLength(2);
    expect(s.snapshotIds).toEqual(['a', 'b']);
  });

  it('RETRY 仅 error/stale → loading', () => {
    const s: RecommendationPanelState = { ...createRecommendationPanelState(), status: 'error' };
    const afterError = recommendationPanelReducer(s, { type: 'RETRY' });
    expect(afterError.status).toBe('loading');
    const s2: RecommendationPanelState = { ...createRecommendationPanelState(), status: 'stale' };
    const afterStale = recommendationPanelReducer(s2, { type: 'RETRY' });
    expect(afterStale.status).toBe('loading');
    const s3: RecommendationPanelState = { ...createRecommendationPanelState(), status: 'ready' };
    const afterReady = recommendationPanelReducer(s3, { type: 'RETRY' });
    expect(afterReady.status).toBe('ready');
  });
});

describe('recommendationPanelReducer · 换一批 exclude', () => {
  function toReady(): ReturnType<typeof createRecommendationPanelState> {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a'), item('b'), item('c')], 'r1') });
    return s;
  }

  it('NEXT_BATCH exclude = 当前展示并进入 loading', () => {
    let s = toReady();
    s = recommendationPanelReducer(s, { type: 'NEXT_BATCH' });
    expect(s.status).toBe('loading');
    expect(s.excludeIds).toEqual(['a', 'b', 'c']);
    expect(s.nextBatchCount).toBe(1);
  });

  it('连续达到阈值清空 exclude 防挖空', () => {
    let s = toReady();
    for (let i = 0; i < NEXT_BATCH_CLEAR_THRESHOLD; i += 1) {
      s = recommendationPanelReducer(s, { type: 'NEXT_BATCH' });
    }
    expect(s.nextBatchCount).toBe(0);
    expect(s.excludeIds).toEqual([]);
  });
});

describe('recommendationPanelReducer · 角标', () => {
  it('折叠态 ready 且存在 score>阈值的新 id → 角标数字', () => {
    let s = createRecommendationPanelState();
    // 折叠态背景刷新：面板未打开（open=false），首次快照为空 → 新候选全部计入
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a', 0.8), item('b', 0.2)], 'r1') });
    expect(s.badge).toBe(1); // 仅 0.8 超阈值
  });

  it('已见 id 不再计入角标（相对快照）', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a', 0.9)], 'r1') });
    expect(s.badge).toBe(1);
    // 折叠时把当前展示 id 存为角标基准
    s = recommendationPanelReducer(s, { type: 'CLOSE' });
    expect(s.snapshotIds).toEqual(['a']);
    // 下一轮出现新 id 'b'，'a' 已见
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r2' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r2', response: response([item('a', 0.9), item('b', 0.7)], 'r2') });
    expect(s.badge).toBe(1); // 仅 b 新
  });

  it('打开态不显示角标', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'OPEN' });
    s = recommendationPanelReducer(s, { type: 'OPENING_DONE' });
    s = recommendationPanelReducer(s, { type: 'FETCH_START', reqId: 'r1' });
    s = recommendationPanelReducer(s, { type: 'FETCH_OK', reqId: 'r1', response: response([item('a', 0.9)], 'r1') });
    expect(s.badge).toBe(0); // open=true
  });
});

describe('recommendationPanelReducer · 操作态', () => {
  it('CITE_SUCCESS 标已引用并清 citing', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'CITE_START', id: 'a' });
    expect(cardStatusOf(s, 'a')).toBe('citing');
    s = recommendationPanelReducer(s, { type: 'CITE_SUCCESS', id: 'a' });
    expect(cardStatusOf(s, 'a')).toBe('cited');
  });

  it('CITE_FAIL 清 citing 并记录错误', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'CITE_START', id: 'a' });
    s = recommendationPanelReducer(s, { type: 'CITE_FAIL', id: 'a', message: '网络错误' });
    expect(cardStatusOf(s, 'a')).toBe('idle');
    expect(s.citeError).toBe('网络错误');
  });

  it('ADD_GENERATION 标「已加入」', () => {
    let s = createRecommendationPanelState();
    s = recommendationPanelReducer(s, { type: 'ADD_GENERATION', id: 'a' });
    expect(cardStatusOf(s, 'a')).toBe('added');
  });
});

describe('visibleItems · 默认 5 条 / 展开全部', () => {
  it('未展开只显示前 5 条，展开显示全部', () => {
    const items = Array.from({ length: 8 }, (_, i) => item(`id${i}`));
    const state = { ...createRecommendationPanelState(), items };
    expect(visibleItems(state, false)).toHaveLength(5);
    expect(visibleItems(state, true)).toHaveLength(8);
  });
});
