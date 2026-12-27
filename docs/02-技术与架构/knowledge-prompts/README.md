# knowledge-prompts

知识库类型判定、结构化拆分与**自动打标建议**的 TypeScript 提示词常量。

## 文件

| 文件 | 说明 |
|------|------|
| `types.ts` | 类型枚举、`CHARACTER_P0_FIELDS` |
| `typeDetection.ts` | 类型判定 system prompt + `buildTypeDetectionUserPrompt` |
| `structuredPrompts.ts` | 十一类结构化拆分 prompt + 组装函数 |
| `tagSuggestion.ts` | 自动打标 system prompt + `buildTagSuggestionUserPrompt` |
| `tagDictionary.ts` | 系统预置词表、同义词、类型先验、`matchTagsByDictionary` |
| `tagSuggestionParse.ts` | JSON 解析、规则+LLM 合并、`pickPrefillSlugs` |
| `index.ts` | 统一导出 |

## 使用示例

```ts
import {
  TYPE_DETECTION_SYSTEM_PROMPT,
  buildTypeDetectionUserPrompt,
  getStructuredSystemPrompt,
  buildStructuredUserPrompt,
  TAG_SUGGESTION_SYSTEM_PROMPT,
  buildTagSuggestionUserPrompt,
  type KnowledgeEntryType,
} from './knowledge-prompts';

// 1) 判定类型
const detectUser = buildTypeDetectionUserPrompt(title, rawContent);
// messages: [{ role: 'system', content: TYPE_DETECTION_SYSTEM_PROMPT }, { role: 'user', content: detectUser }]

// 2) 按类型结构化
const type: KnowledgeEntryType = 'character';
const system = getStructuredSystemPrompt(type);
const user = buildStructuredUserPrompt(type, title, rawContent);

// 3) 自动打标建议（在 type + structured 之后）
import {
  matchTagsByDictionary,
  parseTagSuggestionResult,
  mergeTagSuggestions,
  pickPrefillSlugs,
} from './knowledge-prompts';

const ruleHits = matchTagsByDictionary(`${title}\n${rawContent}`, {
  type,
  excludeNames: new Set(existingTagNames),
});
const tagUser = buildTagSuggestionUserPrompt({
  type,
  title,
  existingTagNames,
  allowedTagNames: ['玄幻', '反转', '悬念', '可引用'],
  structuredDigest: optionalSummary,
  contentExcerpt: rawContent.slice(0, 2000),
});
// LLM → raw text → parseTagSuggestionResult → mergeTagSuggestions(ruleHits, llm, { existingTagNames, allowedTagNames })
// pickPrefillSlugs(merged, { threshold: 0.8, allowedTagNames })
```

## 文档同源

- `01-产品与设计/知识库-卷H-提示词示例.md#part-h-fewshot`（v2.0）
- `01-产品与设计/知识库-卷H-提示词示例.md#part-h-split`（v2.0，已同步）
- `01-产品与设计/知识库-卷D-标签与自动打标.md#part-d3-prompt`（v1.0）
- `01-产品与设计/知识库-卷D-标签与自动打标.md#part-d2-flow`（v1.0）
- `01-产品与设计/知识库-卷D-标签与自动打标.md#part-d0-system`

修改提示词时请 **同时更新文档与本目录常量**，避免漂移。

## 与文档树的关系

本目录在 **文档 SSOT** 中仅保留本 README 作为索引。表中的 `.ts` 源文件以 **业务仓** `packages/` / `apps/api` 侧实现为准（历史曾设想把常量副本放在 `docs/02/.../knowledge-prompts/`，当前未同步副本）。
设计卷中的提示词正文见 [知识库-卷H-提示词示例](../../01-产品与设计/知识库-卷H-提示词示例.md)与 [知识库-卷D-标签与自动打标](../../01-产品与设计/知识库-卷D-标签与自动打标.md)。
