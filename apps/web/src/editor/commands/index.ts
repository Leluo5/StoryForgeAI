// T05 命令注册表统一出口（apps/web/src/editor/commands/）
export { createCommandRegistry, createEditorCommandRegistry, groupOrder } from './registry';
export type { CommandRegistry } from './registry';
export { buildCommandContext, AI_PARAM_COMMANDS } from './context';
export type { BuildContextInput } from './context';
export { buildCommandTree, filterMenuItems, GROUP_LABELS } from './tree';
export type { SearchMatch } from './tree';
export {
  clearCommandParams,
  formatParamLabel,
  parseParams,
  readCommandParams,
  writeCommandParams,
  PARAMS_STORAGE_PREFIX,
  NEUTRAL_LABEL,
} from './params';
export type { ParamStorage } from './params';
// T09 注释组命令
export { createAnnotateCommands, annotateCommands, annotateAvailability, captureAnchor, captureCoords, todoTitle, runTodoAdd } from './annotate';
export type { AnnotateCommandDeps } from './annotate';
// T10 编辑组命令（剪切/复制/粘贴/加粗/斜体/清除格式）
export {
  createEditCommands,
  editCommands,
  editAvailability,
  schemaSupportsMark,
  chunkInsertText,
  clampRange,
  PASTE_CHUNK_SIZE,
} from './edit';
// T10 导出组命令（复制 Markdown）
export { createExportCommands, exportCommands, exportAvailability, selectionToMarkdown } from './export';
// T15 剧情锚点命令（关联到剧情节点 / 查看所属剧情节点）
export { createPlotCommands, plotCommands, blockAtSelection } from './plot';
export type { PlotSelectionBlock } from './plot';
