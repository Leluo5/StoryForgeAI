import type {
  PlotFactCheckupSeverity,
  PlotFactEventType,
  PlotFactKnowledgeState,
  PlotFactStatus
} from '@storyforge/contracts';

// M3c-6 T08 读者信息差前端共享展示常量（作品级视图与编辑器侧栏共用）。
// 标签由前端维护，契约只定义枚举与取值（设计 §5.1 / §7）。

/** 知情事件类型中文名（设计 §4.2 / §7.2） */
export const FACT_EVENT_TYPE_LABEL: Record<PlotFactEventType, string> = {
  reader_learn: '读者获知',
  character_learn: '角色获知',
  character_forget: '角色遗忘',
  character_false_belief: '角色误信',
  character_use: '角色使用'
};

/** 事件类型缩写（地图/紧凑列表用，两字） */
export const FACT_EVENT_TYPE_ABBR: Record<PlotFactEventType, string> = {
  reader_learn: '读知',
  character_learn: '获知',
  character_forget: '遗忘',
  character_false_belief: '误信',
  character_use: '使用'
};

/** 知识状态中文名（设计 §三：unaware / knows / false_belief） */
export const KNOWLEDGE_STATE_LABEL: Record<PlotFactKnowledgeState, string> = {
  unaware: '不知道',
  knows: '知道',
  false_belief: '误信'
};

/** 事实状态中文名（设计 §4.1） */
export const FACT_STATUS_LABEL: Record<PlotFactStatus, string> = {
  active: '启用',
  archived: '已归档'
};

/** 体检严重度中文名（与钩子体检同构） */
export const FACT_SEVERITY_LABEL: Record<PlotFactCheckupSeverity, string> = {
  error: '错误',
  warning: '警告',
  info: '提示'
};

/** 体检规则中文名（设计 §6.2：F-01–F-05） */
export const FACT_ISSUE_LABEL: Record<string, string> = {
  'F-01': '角色使用未知事实',
  'F-02': '读者早于计划揭示获知',
  'F-03': '事实从未向读者揭示',
  'F-04': '角色误信未纠正',
  'F-05': '戏剧反讽'
};

/** 事件是否需要角色：只有 reader_learn 不带角色（设计 §4.2 CHECK 约束） */
export function eventRequiresCharacter(type: PlotFactEventType): boolean {
  return type !== 'reader_learn';
}

/** 事件类型缩写文案（未知类型回退原文，避免契约新增枚举时抛错） */
export function eventTypeLabel(type: string): string {
  return FACT_EVENT_TYPE_LABEL[type as PlotFactEventType] ?? type;
}
