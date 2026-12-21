// ─────────────── 生成前确认条（右栏五级优先级 ②，布局避让 §五）───────────────
// 真源：docs/01-产品与设计/知识库-卷E-展示与工作台入口.md `#part-e4-layout` §五：
//   「GenerationExtrasBar 固定在推荐列表上方，高度约 36–40px，不随列表滚动消失」。
// 职责：只读展示本轮「加入生成」的条数，并提供清空入口；不改变面板身份（跨面协议 §六）。
// 数据来自 generation-extras-store（会话态单例），与推荐面板「加入生成」同一事实来源。

import { useSyncExternalStore } from 'react';
import { generationExtrasStore } from './recommendation/generation-extras-store';
import './generation-extras-bar.css';

export function GenerationExtrasBar() {
  const state = useSyncExternalStore(generationExtrasStore.subscribe, generationExtrasStore.getState);
  const count = state.extras.extra_entry_ids.length + state.extras.extra_focus_ids.length;
  if (count === 0) return null;

  return (
    <div className="generation-extras-bar" role="status" aria-label={`已加入生成 ${count} 条`}>
      <span className="generation-extras-bar__count">已加入生成 {count} 条</span>
      <button
        type="button"
        className="generation-extras-bar__clear"
        onClick={() => generationExtrasStore.dispatch({ type: 'CLEAR' })}
      >
        清空
      </button>
    </div>
  );
}
