// ───────────────────────────── Esc 优先级链（T04） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.6 Esc 优先级链。
// 链：浮层（Modal / 抽屉 / 菜单子级）→ 菜单一级 → AI 预览（M-Ed-2）→ 焦点模式。
// 任何时刻 Esc 只消费最上层的一件事；焦点模式是最后一道，仅在无浮层时退出。

/** Esc 可消费的层类型（按优先级从高到低） */
export type EscLayerKind = 'overlay' | 'menu-sub' | 'menu-root' | 'ai-preview';

/** 打开的层（按打开顺序，索引 0 为最上层） */
export interface EscLayer {
  kind: EscLayerKind;
}

export interface EscResolution {
  /** 应被关闭的最上层索引；null 表示无浮层可关 */
  closeIndex: number | null;
  /** 无浮层可关且焦点模式开启时，退出焦点模式 */
  exitFocusMode: boolean;
}

/**
 * 解析一次 Esc 应消费什么（§3.6：只消费最上层一件事）。
 * @param stack 当前打开的层（索引 0 为最上层）；通常为空数组
 * @param focusMode 焦点模式是否开启
 */
export function resolveEscTarget(stack: readonly EscLayer[], focusMode: boolean): EscResolution {
  if (stack.length > 0) {
    return { closeIndex: 0, exitFocusMode: false };
  }
  if (focusMode) {
    return { closeIndex: null, exitFocusMode: true };
  }
  return { closeIndex: null, exitFocusMode: false };
}

/** 子菜单收起优先于一级菜单（§3.6 菜单子级 → 菜单一级） */
export function menuCloseChain(stack: readonly EscLayer[]): EscLayer[] {
  // 返回收起一级后的层栈：逐级收起（子级先、一级后）
  const hasSub = stack.some((layer) => layer.kind === 'menu-sub');
  if (hasSub) {
    return stack.filter((layer) => layer.kind !== 'menu-sub');
  }
  return stack.filter((layer) => layer.kind !== 'menu-root');
}
