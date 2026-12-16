// M-Ed-3 T04：装饰降级档位与优先级 FSM。
// 纯函数状态机管理 L0–L3，自动判定与手动锁定分离；不读写 DOM、不产生事务。
// 转移规则（设计稿 §三 + 任务规划 T04 完成标准）：
//   L0→L1：文档 > l1DocChars 或锚点 > l1AnchorCount
//   L0/L1→L2：连续 l2ConsecutiveFrames 帧 build > l2BuildMs 或 FPS < l2Fps
//   L2→L1：连续 l2RecoverMs 无异常
//   L2→L3：L2 持续 l3AutoMs
//   L0/L1→L3：手动；L2/L3→L0：手动恢复
//   手动设档后锁定自动判定；仅 FPS < fpsHardFloor 可无视锁定强制降级。
import { DECORATION_CONFIG, type DecorationConfig } from './config';

export type DecorationTier = 'L0' | 'L1' | 'L2' | 'L3';

export const DECORATION_TIER_ORDER: readonly DecorationTier[] = ['L0', 'L1', 'L2', 'L3'];

/** 装饰优先级：P0 评论锚点 > P1 归档命中 > P2 roleMarks > P3 AI 预览 */
export type DecorationPriority = 'P0' | 'P1' | 'P2' | 'P3';

/** 优先级顺序（数值越小优先级越高，先拿到 widget 预算） */
export const DECORATION_PRIORITY_ORDER: readonly DecorationPriority[] = ['P0', 'P1', 'P2', 'P3'];

export interface DecorationPlan {
  tier: DecorationTier;
  /** 本档允许渲染的 widget 数量；0 表示不渲染任何 widget */
  widgetBudget: number;
  /** 允许渲染 widget 的优先级集合（超出者降级为 inline 底纹） */
  allowedWidgetPriorities: readonly DecorationPriority[];
  /** L3 手动性能模式：隐藏全部正文内联装饰（评论仍可从面板访问） */
  hideAll: boolean;
}

/**
 * 各档的装饰生成计划。
 * L0 全量：视口内 widget + inline，widget 上限取配置；
 * L1 轻降级：widget 仅 P0/P1，其余转 inline；
 * L2 重降级：仅保留 P0 评论锚点，其余转 inline；
 * L3 性能模式：隐藏全部正文装饰。
 */
export function planForTier(tier: DecorationTier, config: DecorationConfig = DECORATION_CONFIG): DecorationPlan {
  switch (tier) {
    case 'L0':
      return {
        tier,
        widgetBudget: config.maxWidgetsPerFrame,
        allowedWidgetPriorities: DECORATION_PRIORITY_ORDER,
        hideAll: false
      };
    case 'L1':
      return {
        tier,
        widgetBudget: config.maxWidgetsPerFrame,
        allowedWidgetPriorities: ['P0', 'P1'],
        hideAll: false
      };
    case 'L2':
      return {
        tier,
        widgetBudget: config.maxWidgetsPerFrame,
        allowedWidgetPriorities: ['P0'],
        hideAll: false
      };
    case 'L3':
      return {
        tier,
        widgetBudget: 0,
        allowedWidgetPriorities: [],
        hideAll: true
      };
  }
}

export interface DecorationTierState {
  tier: DecorationTier;
  /** 手动设档后为 true；自动判定不再降级（FPS < fpsHardFloor 除外） */
  manualLocked: boolean;
  /** L2 已持续时长（ms），用于自动进入 L3 */
  l2ElapsedMs: number;
  /** L2 连续无异常时长（ms），达到 l2RecoverMs 自动回 L1 */
  l2CleanMs: number;
  /** 连续慢帧计数 */
  slowFrameCount: number;
}

export function initialTierState(): DecorationTierState {
  return { tier: 'L0', manualLocked: false, l2ElapsedMs: 0, l2CleanMs: 0, slowFrameCount: 0 };
}

/**
 * 自动降级预热判定：编辑器挂载后的首屏窗口内（autoTierWarmupMs）不采信 buildSample。
 * 章节打开时的首次排版与装饰构建受文档体量、机器负载影响，不代表持续性能；
 * 若据此降到 L2，大章节会在高负载环境下一打开就隐藏角色归档 widget（回归见 med3-decorations E2E）。
 */
export function isAutoTierWarmup(
  elapsedSinceMountMs: number,
  config: DecorationConfig = DECORATION_CONFIG
): boolean {
  return elapsedSinceMountMs < config.autoTierWarmupMs;
}

/** 阈值事件：文档字符数与锚点总数（判定 L0→L1） */
export interface ThresholdEvent {
  type: 'threshold';
  docChars: number;
  anchorCount: number;
}

/** 构建/帧率采样事件：判定慢帧与 FPS（判定 L1→L2、L2 恢复、硬降级） */
export interface BuildSampleEvent {
  type: 'buildSample';
  buildMs: number;
  fps: number;
  elapsedMs: number;
}

/** 手动设档：锁定自动判定（FPS < fpsHardFloor 除外） */
export interface ManualSetEvent {
  type: 'manualSet';
  tier: DecorationTier;
}

/** 手动恢复：解除锁定并回到 L0 */
export interface RestoreEvent {
  type: 'restore';
}

/** 时间推进：L2 计时（tick 或 buildSample 均可驱动） */
export interface TickEvent {
  type: 'tick';
  elapsedMs: number;
}

export type DecorationTierEvent = ThresholdEvent | BuildSampleEvent | ManualSetEvent | RestoreEvent | TickEvent;

const TIER_RANK: Record<DecorationTier, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };

function resetL2Fields(state: DecorationTierState): DecorationTierState {
  return { ...state, l2ElapsedMs: 0, l2CleanMs: 0, slowFrameCount: 0 };
}

/**
 * 纯函数转移：输入状态与事件，返回新状态（不可变）。
 * 手动锁定仅阻断「自动升级档位」（threshold / buildSample），
 * 不阻断 manualSet / restore，也不阻断 FPS < fpsHardFloor 的强制降级。
 */
export function reduceTier(
  state: DecorationTierState,
  event: DecorationTierEvent,
  config: DecorationConfig = DECORATION_CONFIG
): DecorationTierState {
  switch (event.type) {
    case 'manualSet': {
      // 手动设档：锁定自动判定；设到 L0 也锁定（仅 FPS<15 可打破）。
      return {
        tier: event.tier,
        manualLocked: true,
        l2ElapsedMs: 0,
        l2CleanMs: 0,
        slowFrameCount: 0
      };
    }

    case 'restore': {
      return initialTierState();
    }

    case 'threshold': {
      // 仅在 L0 时判定进 L1；已降级或被锁定时不主动升档。
      if (state.tier !== 'L0' || state.manualLocked) return state;
      const heavy = event.docChars > config.l1DocChars || event.anchorCount > config.l1AnchorCount;
      return heavy ? { ...state, tier: 'L1', slowFrameCount: 0 } : state;
    }

    case 'buildSample': {
      const slowFrame = event.buildMs > config.l2BuildMs;
      const lowFps = event.fps > 0 && event.fps < config.l2Fps;
      const hardFloor = event.fps > 0 && event.fps < config.fpsHardFloor;

      // 硬降级：无视锁定（仅 FPS < fpsHardFloor），强制进 L2。
      if (hardFloor) {
        return { ...state, tier: 'L2', slowFrameCount: 0, l2ElapsedMs: 0, l2CleanMs: 0 };
      }

      // 手动锁定：仅阻断自动升档（慢帧 / FPS / L2 自动恢复），不阻断上面的硬降级。
      if (state.manualLocked) return state;

      const nextSlowCount = slowFrame ? state.slowFrameCount + 1 : 0;
      const reachedL2 = nextSlowCount >= config.l2ConsecutiveFrames || lowFps;

      if (state.tier === 'L2') {
        // L2 中：异常重置无异常恢复计时；无异常时累计恢复计时，达到 l2RecoverMs 回 L1。
        if (slowFrame || lowFps) {
          return { ...state, slowFrameCount: nextSlowCount, l2CleanMs: 0 };
        }
        const l2CleanMs = state.l2CleanMs + event.elapsedMs;
        if (l2CleanMs >= config.l2RecoverMs) {
          return { tier: 'L1', manualLocked: state.manualLocked, l2ElapsedMs: 0, l2CleanMs: 0, slowFrameCount: 0 };
        }
        return { ...state, slowFrameCount: 0, l2CleanMs };
      }

      // L0/L1：连续慢帧或 FPS 过低 → 进 L2；未触发则更新计数。
      if (reachedL2) {
        return { ...state, tier: 'L2', slowFrameCount: 0, l2ElapsedMs: 0, l2CleanMs: 0 };
      }
      return { ...state, slowFrameCount: nextSlowCount };
    }

    case 'tick': {
      if (state.tier !== 'L2') return state;
      // 只负责 L2 持续时长 → L3；恢复计时由 buildSample 的无异常分支驱动。
      const l2ElapsedMs = state.l2ElapsedMs + event.elapsedMs;
      if (l2ElapsedMs >= config.l3AutoMs) {
        return { ...state, tier: 'L3', l2ElapsedMs, slowFrameCount: 0 };
      }
      return { ...state, l2ElapsedMs };
    }
  }
}
