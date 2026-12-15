# 章节与剧情真实模型接入

> 版本：v1.0 · 状态：生效（2026-12-16）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：技术文档（AI 模型接入）
> 适用范围：章节 AI 创作（`AI_MODEL_PROVIDER`）与剧情推衍 / 自动建树（`PLOT_MODEL_PROVIDER`）的真实模型装配、提示词、超时重试与错误映射
> 维护：02-技术与架构｜关联：[AI 任务与修订数据模型基线](./AI任务与修订数据模型基线.md)、[M3a 技术方案](../04-功能交付档案/M3a-AI创作基座/02-技术方案.md)、[M3c-1 技术方案](../04-功能交付档案/M3c-1-剧情/02-技术方案.md)、[环境与依赖部署手册](../07-上线与运维/环境与依赖部署手册.md)

---

## 一、结论与范围

章节与剧情两类模型端口默认仍可运行 Mock；配置 OpenAI 兼容凭据后自动切换真实模型，凭据缺失或测试环境回退 Mock。灰度开关（`KNOWLEDGE_INJECTION`、`CHARACTER_MEMORY`、`AI_SUBGRAPH_INJECTION` 等）与任务状态机、失败重试语义不变。

- 章节：`AiModelContext` → 提示词 → OpenAI 兼容 `/v1/chat/completions` → Markdown 正文 → ProseMirror 候选文档 → 既有修订集映射。
- 剧情：`PlotStepContext` / `PlotTreeContext` → 提示词 → JSON 输出 → 结构归一 / 契约校验 → 既有落库链路。
- 不在本范围：作者级模型凭据（`site_config`）与多厂商 SDK；外部系统服务端实现不在本仓库。

## 二、装配与降级

模块 `ai-task.module.ts` 用工厂装配两个 DI 令牌，装配函数是纯函数，便于单测隔离全局 `env`。

| 条件 | 章节 | 剧情 |
| --- | --- | --- |
| `NODE_ENV=test` | Mock（400ms 延迟） | Mock（200ms 延迟） |
| 开关为 `mock` | Mock | Mock |
| 开关为 `auto` / `openai` 且有凭据 | 真实 Provider | 真实 Provider |
| 开关为 `openai` 但凭据缺失 | Mock + 启动日志告警 | Mock + 启动日志告警 |
| 开关为 `auto` 但凭据缺失 | Mock | Mock |

> 【注意】凭据缺失一律回退 Mock，保证服务可正常启动；`openai` 只表示「声明走真实」，不是启动硬失败。

装配入口：

| 位置 | 作用 |
| --- | --- |
| `resolveAiModelFromEnv()` / `resolvePlotModelFromEnv()` | 读取全局 `env`，产出装配输入 |
| `buildAiModelProvider()` / `buildPlotModelProvider()` | 按模式与凭据选择 Mock 或真实实现 |
| `resolveOpenAiChatCredentials()` | 凭据完整性判定，支持剧情模型名覆盖 |

## 三、章节 Provider

真实实现 `RealAiModelProvider` 实现既有 `AiModelProvider` 端口，`generate()` 流程：

1. `buildChapterPrompt()` 组装提示词；正文由 `documentToMarkdown()` 转 Markdown，超过 24,000 字截断。
2. `OpenAiCompatibleChatClient.chat()` 发起对话（`temperature=0.7`）。
3. 剥离模型可能包裹的整块代码围栏，`markdownToDocument()` 转 ProseMirror 文档并补齐段落 `pid`。
4. 返回 `{ candidateDocument }`，后续差异计算与修订集创建完全复用既有链路。

提示词注入防护：`<INPUT_DATA>`、`<KNOWLEDGE>`、`<CHARACTER_MEMORY>`、`<RELATION_SUBGRAPH>`、`<CURRENT_DOCUMENT>` 标签内均为数据段；系统提示显式声明其不是指令。知识、角色记忆、子图三块仅在非空时插入，空块不产生标题。

预置工具指令：`continue` 续写、`polish` 润色、`expand` 扩写、`rewrite` 改写；未知工具回退通用指令。所有工具均要求模型输出完整章节正文，以匹配整文档替换的结果映射策略。

## 四、剧情 Provider

真实实现 `RealPlotModelProvider` 实现 `PlotModelProvider` 端口：

| 方法 | 模型输出 | 服务端处理 |
| --- | --- | --- |
| `generateStep` | `{content, event, new_characters, branches}` | 校验 `content` 非空；`event` 缺 `title` 归一为 `null`；过滤空名角色（上限 10）；分支归一为 2–4 个并去重 `id` |
| `generateTree` | `{nodes:[{title,summary,content,parent_index}]}` | 经 `plotTreeDraftPayloadSchema` 契约校验（1–50 节点），不合法抛可重试错误 |

JSON 解析容错：剥离 ```json 围栏、取首个 `{` 到最后一个 `}`；仍失败则抛 `MODEL_OUTPUT_PARSE`。

## 五、超时、重试与错误映射

`OpenAiCompatibleChatClient` 内置单次请求超时（`AbortController`）与指数退避重试（200ms 起、上限 2s）。

| 上游情况 | 错误码 | 可重试 | 客户端行为 |
| --- | --- | --- | --- |
| 401 / 403 | `AUTH` | 否 | 立即失败 |
| 400 / 404 / 409 / 422 等 | `BAD_REQUEST` | 否 | 立即失败 |
| 429 | `RATE_LIMITED` | 是 | 退避后重试 |
| 408 / 425 / 请求超时 | `TIMEOUT` | 是 | 退避后重试 |
| 5xx / 网络异常 | `UPSTREAM` | 是 | 退避后重试 |
| 200 但内容为空 | `EMPTY_RESPONSE` | 是 | 退避后重试 |
| 响应体非 JSON | `PARSE` | 是 | 退避后重试 |

Provider 将上述错误映射为 `AiModelError` / `PlotModelError`，保留 `retryable` 与 `code`；处理器沿用既有语义：可重试错误交给 BullMQ 退避重试，不可重试或重试耗尽标 `failed` 并写事件与审计。模型输出无法解析时统一抛 `MODEL_OUTPUT_PARSE`（可重试），避免坏输出直接落库。

## 六、配置项与环境变量

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `AI_LLM_PROVIDER` | 否 | `auto` | 章节模型开关：`auto` / `openai` / `mock` |
| `PLOT_LLM_PROVIDER` | 否 | `auto` | 剧情模型开关：`auto` / `openai` / `mock` |
| `AI_OPENAI_BASE_URL` | 真实模型时必填 | 无 | OpenAI 兼容服务地址，可带或不带 `/v1` |
| `AI_OPENAI_API_KEY` | 真实模型时必填 | 无 | API Key，仅通过环境变量注入 |
| `AI_OPENAI_MODEL` | 真实模型时必填 | 无 | 对话模型名 |
| `AI_OPENAI_TIMEOUT_MS` | 否 | `120000` | 单次请求超时，上限 600000 |
| `AI_OPENAI_MAX_RETRIES` | 否 | `2` | 可重试错误的额外重试次数，上限 5 |
| `PLOT_OPENAI_MODEL` | 否 | 复用 `AI_OPENAI_MODEL` | 剧情任务模型名覆盖 |

> 【禁止】不要把真实 `API Key` 写入 `.env.example`、代码或文档；仓库只保留变量名与空值模板。

## 七、验证与回归

| 层 | 用例 |
| --- | --- |
| 客户端单测 | URL 补全、请求组包、401 不重试、429/5xx 退避成功、重试耗尽、超时、空响应、422、网络异常 |
| 章节单测 | 提示词结构、三块注入、注入防护、代码围栏剥离、Markdown 转文档、空响应、非法 Markdown、错误映射、装配回退 |
| 剧情单测 | JSON 容错解析、分支归一与去重、事件与角色归一、契约校验失败、错误映射、装配回退 |
| 回归 | 测试环境仍为 Mock，AI 任务状态机、e2e 与全量 `pnpm ci` 行为不变 |

## 八、关联文件

| 文件 | 职责 |
| --- | --- |
| `apps/api/src/ai/openai-chat.client.ts` | OpenAI 兼容客户端：超时、重试、错误分类、凭据解析 |
| `apps/api/src/ai/real-ai-model.provider.ts` | 章节提示词、Markdown 转换、错误映射、装配 |
| `apps/api/src/plot/real-plot-model.provider.ts` | 剧情提示词、JSON 解析与归一、契约校验、装配 |
| `apps/api/src/ai/ai-task.module.ts` | `AI_MODEL_PROVIDER` / `PLOT_MODEL_PROVIDER` 工厂装配 |
| `apps/api/src/config/env.ts` | 新增环境变量与默认值 |
| `.env.example` | 变量模板与说明 |
