// AI 任务事件读取（纯函数，无 IO）
// 依据：docs/04-功能交付档案/M3c-13-右侧面板强化/02-技术方案.md（生成态条带）
// 口径：AiTask 契约没有 progress 字段，进度只来自 progress 事件 payload；
//       生成面板与右栏条带共用同一解析，避免两处口径漂移。

/** 从进度事件 payload 提取 0-100 的百分比，缺省用 null 表示未知 */
export function extractTaskProgress(payload: Record<string, unknown>): number | null {
  const value = payload.progress ?? payload.percent ?? payload.progress_pct;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(100, Math.max(0, value));
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.min(100, Math.max(0, parsed));
  }
  return null;
}

/** 终态集合：收到这些状态后条带转为完成确认或失败角标 */
export function isTerminalTaskStatus(status: string): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled';
}
