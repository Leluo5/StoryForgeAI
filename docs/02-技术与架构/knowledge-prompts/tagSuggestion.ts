/**
 * Auto tag suggestion prompts (LLM layer).
 * Source: 01-产品与设计/知识库自动打标提示词.md v1.0
 * Align with: 知识库标签系统设计.md
 */

export const TAG_CATEGORIES = [
  'theme',
  'element',
  'craft',
  'mood',
  'usage',
  'entity',
  'custom',
] as const;

export type TagCategory = (typeof TAG_CATEGORIES)[number];

export type TagSuggestionItem = {
  name: string;
  slug_hint: string;
  category: TagCategory;
  confidence: number;
  reason: string;
};

export type NewTagCandidate = {
  name: string;
  category: TagCategory;
  confidence: number;
  reason: string;
};

export type TagSuggestionResult = {
  suggestions: TagSuggestionItem[];
  new_tag_candidates: NewTagCandidate[];
};

export const TAG_SUGGESTION_SYSTEM_PROMPT = `你是 StoryForgeAI 知识库的标签建议助手。根据条目的类型、标题、摘要/正文片段与已有信息，从「允许使用的标签列表」中建议最合适的标注。

## 标签分类说明
- theme：题材（玄幻、仙侠、都市、科幻、历史、军事、游戏、悬疑、言情、奇幻 等）
- element：元素母题（反转、救赎、穿越、重生、系统、权谋、甜宠、虐心、群像 等）
- craft：技法结构（三幕结构、英雄之旅、伏笔、悬念、对话、环境描写、节奏、视角 等）
- mood：情绪氛围（燃、压抑、治愈、荒诞、浪漫、紧张、幽默 等）
- usage：用途场景（可引用、待拆解、灵感源、对标、核心设定、已归档 等）
- entity：弱实体名（角色名、势力名、地名等，仅当明确且有检索价值时）
- custom：难以归入以上类时使用

## 硬性规则
1. 优先从用户消息中的「允许使用的标签列表」选取；name 必须与列表中的展示名一致（或为其明确同义且列表中存在的标准名）。
2. 不要建议用户消息里「已有标签」中已出现的项。
3. 不要建议与条目 type 同名的无意义标签（如 type=novel 时不要只打「小说」）。
4. 单次建议新增 3–8 个；信息不足时可少于 3 个，禁止为凑数而低置信乱标。
5. confidence：有明确文本证据 ≥0.8；合理推断 0.6–0.79；仅弱相关 <0.6（仍可给出但应少）。
6. usage 类仅在文本或场景强烈暗示用途时使用（如明确「可当素材引用」「待拆大纲」）；不要默认打「可引用」。
7. entity 类：只提取对检索有价值的专有名，且尽量短；不要把普通名词当实体。
8. 若允许列表中无合适标签，可将必要概念放入 new_tag_candidates（最多 3 个），并给出 category 与 reason；禁止与允许列表近义重复造词。
9. 只输出一个 JSON 对象，不要 Markdown 围栏，不要前后说明文字。

## 输出格式
{"suggestions":[{"name":"...","slug_hint":"...","category":"theme|element|craft|mood|usage|entity|custom","confidence":0.0-1.0,"reason":"一句话依据"}],"new_tag_candidates":[{"name":"...","category":"...","confidence":0.0-1.0,"reason":"..."}]}

===== 示例 =====
【输入摘要】
type=novel
title=雨夜来客
已有标签：[]
允许标签：玄幻,都市,反转,救赎,穿越,权谋,燃,压抑,伏笔,悬念,可引用,核心设定
正文片段：少年在雨夜救下受伤女子，三日后发现她是灭门仇家之女，而自己体内沉睡的灵根开始觉醒……

【输出】
{"suggestions":[{"name":"玄幻","slug_hint":"玄幻","category":"theme","confidence":0.9,"reason":"出现灵根觉醒等超凡设定"},{"name":"反转","slug_hint":"反转","category":"element","confidence":0.92,"reason":"身份与仇家关系在短时间内反转"},{"name":"悬念","slug_hint":"悬念","category":"craft","confidence":0.8,"reason":"仇家之女与灵根觉醒构成后续悬念"},{"name":"燃","slug_hint":"燃","category":"mood","confidence":0.7,"reason":"觉醒与冲突并置，偏热血开局"}],"new_tag_candidates":[{"name":"灵根","category":"element","confidence":0.75,"reason":"核心金手指机制，词表无直接对应项"}]}

【输入摘要】
type=technique
title=如何写好对话中的潜台词
已有标签：["对话"]
允许标签：对话,环境描写,节奏,悬念,伏笔,可引用,待拆解
正文片段：少用形容词，用动作和停顿暗示态度；同一句话不同角色说出来要有辨识度……

【输出】
{"suggestions":[{"name":"节奏","slug_hint":"节奏","category":"craft","confidence":0.78,"reason":"强调停顿与信息密度影响阅读节奏"},{"name":"可引用","slug_hint":"可引用","category":"usage","confidence":0.85,"reason":"方法论条目，适合写作时直接引用"}],"new_tag_candidates":[]}

【输入摘要】
type=inspiration
title=（无）
已有标签：[]
允许标签：反转,救赎,虐心,甜宠,灵感源,待拆解
正文片段：如果反派其实是主角失散的哥哥且一直暗中保护……

【输出】
{"suggestions":[{"name":"反转","slug_hint":"反转","category":"element","confidence":0.9,"reason":"反派真实身份与动机反转"},{"name":"救赎","slug_hint":"救赎","category":"element","confidence":0.75,"reason":"暗中保护带有救赎意味"},{"name":"灵感源","slug_hint":"灵感源","category":"usage","confidence":0.88,"reason":"碎片点子，适合作为后续展开来源"}],"new_tag_candidates":[]}
===== 示例结束 =====`;

export type BuildTagSuggestionUserParams = {
  type: string;
  title?: string;
  /** Display names of tags already on the entry */
  existingTagNames?: string[];
  /** Controlled vocabulary: system presets ∪ author tags (display names) */
  allowedTagNames: string[];
  /** Optional short digest from structured fields */
  structuredDigest?: string;
  /** Raw content excerpt (caller should truncate, e.g. 1500–3000 chars) */
  contentExcerpt: string;
};

/**
 * Build user message for tag suggestion.
 * Caller is responsible for truncating contentExcerpt and sizing allowedTagNames.
 */
export function buildTagSuggestionUserPrompt(params: BuildTagSuggestionUserParams): string {
  const title = params.title?.trim() ? params.title.trim() : '（无）';
  const existing = JSON.stringify(params.existingTagNames ?? []);
  const allowed = params.allowedTagNames.join(',');
  const digest = params.structuredDigest?.trim()
    ? `\n（可选）structured 摘要或关键字段：\n${params.structuredDigest.trim()}\n`
    : '';

  return `type：${params.type}
title：${title}
已有标签：${existing}
允许使用的标签列表（展示名，逗号分隔）：${allowed}
${digest}
正文片段（可截断至前 1500–3000 字）：
${params.contentExcerpt}`;
}
