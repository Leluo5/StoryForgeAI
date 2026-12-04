// M-Ed-4 T04：联动事件类型与选区分类。
// 真源：写作工作台 M-Ed-4 §三（推荐入口）、§2（知识组）；技术方案 §4.1 联动事件。
// 只定义类型与纯函数（分类），不依赖 React / ProseMirror，便于单测。

/** 联动广播的选区类型：只广播类型，不广播全文（技术方案 §4.1） */
export type SelectionKind = 'paragraph' | 'name' | 'term';

/** 联动上下文：选区变化时广播给左右栏订阅者的最小载荷 */
export interface SelectionContext {
  type: SelectionKind;
  /** 选区文本（截断 80 字，M-Ed-4 §2.1） */
  text: string;
  from: number;
  to: number;
  chapterId: string;
}

/** 联动事件名（技术方案 §4.1） */
export const LINKAGE_SELECTION_CONTEXT = 'selection:context';
export const LINKAGE_SELECTION_CLEAR = 'selection:clear';

/** 联动事件联合 */
export type LinkageEvent =
  | { type: typeof LINKAGE_SELECTION_CONTEXT; context: SelectionContext }
  | { type: typeof LINKAGE_SELECTION_CLEAR };

/** 选区文本截断上限（M-Ed-4 §2.1：搜索知识库 query ≤80 字） */
export const SELECTION_TEXT_LIMIT = 80;

/** 人名判定：常见人名后缀（用于区分「人名」与「普通段落/设定词」） */
const NAME_SUFFIXES = ['小姐', '先生', '同学', '老师', '博士', '教授', '妈妈', '爸爸', '爷爷', '奶奶', '哥哥', '姐姐', '弟弟', '妹妹'];
/** 人名判定：2–3 字姓名（可含 1 个间隔号「·」，如「林晚·苏」= 4 字符）；4 字以上多为词组/成语，不作人名粗判 */
const NAME_CHARS = /^[\u4e00-\u9fa5]{2,3}(?:·[\u4e00-\u9fa5]{1,2})?$/;

/**
 * 选区类型分类（纯函数，仅作粗判）。
 * - 2–3 字纯汉字（含间隔号）→ name（人名候选；订阅方按角色列表精确确认）
 * - 含对话特征（引号、冒号 + 口语词）或长度 > 20 → paragraph
 * - 带人名后缀 → name
 * - 其余（4 字及以上无特征、含空格等）→ term（设定词/短语）
 * 仅作粗判；精确命中由订阅方（角色卡/推荐）按各自数据源确认。
 */
export function classifySelection(text: string): SelectionKind {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 'paragraph';
  // 2–4 字纯汉字：先当人名候选（角色卡/推荐再精确确认）
  if (trimmed.length <= 4 && NAME_CHARS.test(trimmed)) return 'name';
  // 对话特征：引号或冒号后带口语词；长文本视为段落
  const hasQuote = /["「『“]/.test(trimmed) || /["」』”]/.test(trimmed);
  const hasDialogue = /[:：]/.test(trimmed) && /(说|道|问|答|喊|笑|叹|应)/.test(trimmed);
  if (hasQuote || hasDialogue || trimmed.length > 20) return 'paragraph';
  // 含人名后缀：视为人名
  if (NAME_SUFFIXES.some((s) => trimmed.endsWith(s))) return 'name';
  // 其余短文本：设定词/术语
  return 'term';
}

/**
 * 构建联动上下文：截断文本 + 分类。
 * from/to 为文档坐标，chapterId 由发布方注入。
 */
export function buildSelectionContext(
  text: string,
  from: number,
  to: number,
  chapterId: string
): SelectionContext {
  const limited = text.slice(0, SELECTION_TEXT_LIMIT);
  return {
    type: classifySelection(limited),
    text: limited,
    from,
    to,
    chapterId
  };
}
