// ───────────────────────────── 字数统计（T04） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.11 口径——计入中文标点，排除空白与换行；与导出口径同源。
// 纯函数，不依赖 DOM。

/** 单个字符是否计为字数：排除空白与换行（含全角空格、制表符、零宽），其余全计入 */
function isCountableChar(char: string): boolean {
  // \s 覆盖空格、\t、\n、\r、\f、\v；另排除零宽空格/连字符（\u200B-\u200F、\uFEFF）
  if (/\s/.test(char)) return false;
  if (/[\u200B-\u200F\uFEFF]/.test(char)) return false;
  return true;
}

/**
 * 规范化字数：排除空白与换行后逐字计数（§3.11 口径）。
 * 中文标点计入；英文按字符计（与导出/编辑同源，不按词）。
 * 使用码点迭代，避免代理对（如 emoji）被拆成两个计数单元。
 */
export function countCharacters(text: string): number {
  let count = 0;
  for (const char of text) {
    if (isCountableChar(char)) count += 1;
  }
  return count;
}

/**
 * 今日新增字数：只累计正向增量（§3.11「只累计正向增量」）。
 * 以打开章节时的字数快照为基线；返回 max(0, current - baseline)。
 */
export function todayDelta(baseline: number, current: number): number {
  return Math.max(0, current - baseline);
}
