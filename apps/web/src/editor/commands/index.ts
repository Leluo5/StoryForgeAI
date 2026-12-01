// T05 命令注册表统一出口（apps/web/src/editor/commands/）
export { createCommandRegistry, groupOrder } from './registry';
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
