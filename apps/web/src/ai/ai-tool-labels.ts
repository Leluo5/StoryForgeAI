// M3c-13 A-4 · 生成态条带与生成面板共用的工具中文名
// 依据：docs/04-功能交付档案/M3c-13-右侧面板强化/02-技术方案.md（补充切片）
// 口径：条带只读展示任务名，不新增第二套工具清单；未知工具原样展示。

import type { AiTool } from '@storyforge/contracts';

const TOOL_LABELS = {
  continue: '续写',
  rewrite: '改写',
  expand: '扩写',
  polish: '润色'
} as const;

export function aiToolLabel(tool: AiTool): string {
  return (TOOL_LABELS as Record<string, string>)[tool] ?? tool;
}
