# 章节与剧情真实模型接入

> 版本：v1.2 · 状态：生效（2026-12-19）
> 变更：v1.2（2026-12-19）新增 §四 4.2 聊天室推衍 Provider（F6）：复用 `AI_LLM_PROVIDER` / `AI_OPENAI_*` 与既有 OpenAI 兼容客户端，未配置或调用失败回退 Mock 并记录原因，chat-room 端点响应形状不变。v1.1（2026-12-16）新增 §七 FreeCN LLM Router 接入示例（环境变量、同机 / 容器网络、连通与最小对话验证、失败取证）。v1.0（2026-12-16）首版。
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：技术文档（AI 模型接入）
> 适用范围：章节 AI 创作（`AI_MODEL_PROVIDER`）、剧情推衍 / 自动建树（`PLOT_MODEL_PROVIDER`）与剧情推衍聊天室（`CHAT_ROOM_LLM_PROVIDER`）的真实模型装配、提示词、超时重试与错误映射
> 维护：02-技术与架构｜关联：[AI 任务与修订数据模型基线](./AI任务与修订数据模型基线.md)、[M3a 技术方案](../04-功能交付档案/M3a-AI创作基座/02-技术方案.md)、[M3c-1 技术方案](../04-功能交付档案/M3c-1-剧情/02-技术方案.md)、[环境与依赖部署手册](../07-上线与运维/环境与依赖部署手册.md)

---

## 一、结论与范围

章节与剧情两类模型端口默认仍可运行 Mock；配置 OpenAI 兼容凭据后自动切换真实模型，凭据缺失或测试环境回退 Mock。灰度开关（`KNOWLEDGE_INJECTION`、`CHARACTER_MEMORY`、`AI_SUBGRAPH_INJECTION` 等）与任务状态机、失败重试语义不变。

- 章节：`AiModelContext` → 提示词 → OpenAI 兼容 `/v1/chat/completions` → Markdown 正文 → ProseMirror 候选文档 → 既有修订集映射。
- 剧情：`PlotStepContext` / `PlotTreeContext` → 提示词 → JSON 输出 → 结构归一 / 契约校验 → 既有落库链路。
- 聊天室（F6）：`ChatRoomModelContext` → 提示词 → OpenAI 兼容对话 → 本轮推衍正文；未配置或调用失败回退 Mock，房间继续「一步一断」推进。
- 不在本范围：作者级模型凭据（`site_config`）与多厂商 SDK；外部系统服务端实现不在本仓库。

## 二、装配与降级

模块 `ai-task.module.ts` 用工厂装配两个 DI 令牌，`chat-room.module.ts` 用同一套装配口径装配聊天室令牌；装配函数是纯函数，便于单测隔离全局 `env`。

| 条件 | 章节 | 剧情 | 聊天室 |
| --- | --- | --- | --- |
| `NODE_ENV=test` | Mock（400ms 延迟） | Mock（200ms 延迟） | Mock |
| 开关为 `mock` | Mock | Mock | Mock |
| 开关为 `auto` / `openai` 且有凭据 | 真实 Provider | 真实 Provider | 真实 Provider + 失败回退 Mock |
| 开关为 `openai` 但凭据缺失 | Mock + 启动日志告警 | Mock + 启动日志告警 | Mock + 启动日志告警 |
| 开关为 `auto` 但凭据缺失 | Mock | Mock | Mock + 启动日志记录原因 |

> 【注意】凭据缺失一律回退 Mock，保证服务可正常启动；`openai` 只表示「声明走真实」，不是启动硬失败。
> 【注意】章节 / 剧情在凭据齐全但上游失败时向上抛错（交给 BullMQ 退避重试）；聊天室没有队列重试，失败即回退 Mock 并写一条 `warn` 日志（含错误码与原因），房间仍正常推进。

装配入口：

| 位置 | 作用 |
| --- | --- |
| `resolveAiModelFromEnv()` / `resolvePlotModelFromEnv()` / `resolveChatRoomLlmFromEnv()` | 读取全局 `env`，产出装配输入 |
| `buildAiModelProvider()` / `buildPlotModelProvider()` / `buildChatRoomLlmProvider()` | 按模式与凭据选择 Mock 或真实实现 |
| `resolveOpenAiChatCredentials()` | 凭据完整性判定，支持剧情模型名覆盖 |

## 三、章节 Provider

真实实现 `RealAiModelProvider` 实现既有 `AiModelProvider` 端口，`generate()` 流程：

1. `buildChapterPrompt()` 组装提示词；正文由 `documentToMarkdown()` 转 Markdown，超过 24,000 字截断。
2. `OpenAiCompatibleChatClient.chat()` 发起对话（`temperature=0.7`）。
3. 剥离模型可能包裹的整块代码围栏，`markdownToDocument()` 转 ProseMirror 文档并补齐段落 `pid`。
4. 返回 `{ candidateDocument }`，后续差异计算与修订集创建完全复用既有链路。

提示词注入防护：`<INPUT_DATA>`、`<KNOWLEDGE>`、`<CHARACTER_MEMORY>`、`<RELATION_SUBGRAPH>`、`<CURRENT_DOCUMENT>` 标签内均为数据段；系统提示显式声明其不是指令。知识、角色记忆、子图三块仅在非空时插入，空块不产生标题。

预置工具指令：`continue` 续写、`polish` 润色、`expand` 扩写、`rewrite` 改写；未知工具回退通用指令。所有工具均要求模型输出完整章节正文，以匹配整文档替换的结果映射策略。

## 四、剧情与聊天室 Provider

### 4.1 剧情

真实实现 `RealPlotModelProvider` 实现 `PlotModelProvider` 端口：

| 方法 | 模型输出 | 服务端处理 |
| --- | --- | --- |
| `generateStep` | `{content, event, new_characters, branches}` | 校验 `content` 非空；`event` 缺 `title` 归一为 `null`；过滤空名角色（上限 10）；分支归一为 2–4 个并去重 `id` |
| `generateTree` | `{nodes:[{title,summary,content,parent_index}]}` | 经 `plotTreeDraftPayloadSchema` 契约校验（1–50 节点），不合法抛可重试错误 |

JSON 解析容错：剥离 ```json 围栏、取首个 `{` 到最后一个 `}`；仍失败则抛 `MODEL_OUTPUT_PARSE`。

### 4.2 聊天室（F6）

真实实现 `RealChatRoomLlmProvider` 实现 `ChatRoomLlmProvider` 端口（`derive()`）：

1. `buildChatRoomPrompt()` 把 `ChatRoomModelContext` 组装为 JSON 数据段，字段固定为 `work_id` / `room_id` / `step_no` / `random_seed` / `prompt` / `roles` / `context_node_ids` / `history`；历史只带最近 10 步，单条正文与 `prompt` 超长截断。
2. 复用 `OpenAiCompatibleChatClient` 发起对话（`temperature=0.8`），请求体仍走 `buildChatCompletionBody()` 字段白名单（未指定 `max_tokens` 则不写入），不新增请求字段。
3. 输出即本轮推衍正文（去首尾空白，空正文抛 `EMPTY_RESPONSE`）；说话人沿用 Mock 口径取 `roles[0]`，无角色时为 `narrator`。

提示词注入防护：`prompt`、`roles`、`history` 等都在 user 消息的 JSON 数据段内，系统提示显式声明其不是指令。

降级：`FallbackChatRoomLlmProvider` 包装真实通道，调用失败（`AUTH` / `RATE_LIMITED` / `TIMEOUT` / `UPSTREAM` / `EMPTY_RESPONSE` 等）时写一条 `warn` 日志（含 `room_id`、`step_no`、错误码与原因）后调用既有 `MockChatRoomLlmProvider`，因此 `step` / `continue` 仍按「一步一断」返回 `{ room, event }`，6 个 chat-room 端点的请求 / 响应形状不变。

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
| `AI_LLM_PROVIDER` | 否 | `auto` | 章节与聊天室模型开关：`auto` / `openai` / `mock` |
| `PLOT_LLM_PROVIDER` | 否 | `auto` | 剧情模型开关：`auto` / `openai` / `mock` |
| `AI_OPENAI_BASE_URL` | 真实模型时必填 | 无 | OpenAI 兼容服务地址，可带或不带 `/v1` |
| `AI_OPENAI_API_KEY` | 真实模型时必填 | 无 | API Key，仅通过环境变量注入 |
| `AI_OPENAI_MODEL` | 真实模型时必填 | 无 | 对话模型名；FreeCN 路由器可填 `auto` 由路由服务选模型 |
| `AI_OPENAI_TIMEOUT_MS` | 否 | `120000` | 单次请求超时，上限 600000 |
| `AI_OPENAI_MAX_RETRIES` | 否 | `2` | 可重试错误的额外重试次数，上限 5 |
| `PLOT_OPENAI_MODEL` | 否 | 复用 `AI_OPENAI_MODEL` | 剧情任务模型名覆盖 |

> 【禁止】不要把真实 `API Key` 写入 `.env.example`、代码或文档；仓库只保留变量名与空值模板。

## 七、FreeCN LLM Router 接入示例

FreeCN LLM Router 在本机提供 OpenAI 兼容接口，`model=auto` 时由路由服务自动选择模型。该方式只改环境变量，不改代码。

### 7.1 后端环境变量

仓库根目录 `.env` 或部署环境注入以下变量；真实 key 只放本地 `.env` 或密钥管理系统，`<FREECN_API_KEY>` 为占位符，禁止把真实值写进仓库。

```bash
AI_LLM_PROVIDER=openai
PLOT_LLM_PROVIDER=openai
AI_OPENAI_BASE_URL=http://127.0.0.1:8787/v1
AI_OPENAI_API_KEY=<FREECN_API_KEY>
AI_OPENAI_MODEL=auto
# 可选：剧情模型同样交给路由服务自动选择
PLOT_OPENAI_MODEL=auto
```

> 【注意】若路由器未启用鉴权，`AI_OPENAI_API_KEY` 也必须填一个非空占位值（如 `local-dev`）。凭据完整性判定要求 baseUrl、apiKey、model 三者齐全，任一为空会回退 Mock。

可选调优：`AI_OPENAI_TIMEOUT_MS`（默认 `120000`）、`AI_OPENAI_MAX_RETRIES`（默认 `2`）。

> 【禁止】不要把真实 `API Key` 写入 `.env.example`、代码、文档或 Git；本仓库只保留占位符。

### 7.2 同机与容器网络

| API 运行位置 | 建议地址 | 说明 |
| --- | --- | --- |
| 与 router 同一台宿主机（非容器） | `http://127.0.0.1:8787/v1` | 本机回环直接可用 |
| 容器内（Docker Desktop） | `http://host.docker.internal:8787/v1` | `127.0.0.1` 指向容器自身，必须换成宿主机别名 |
| 容器内（Linux host 网络） | `http://127.0.0.1:8787/v1` | 容器使用 host 网络后共享宿主机回环 |
| 与 router 同一 compose 网络 | `http://<router-service>:8787/v1` | 用服务名访问，需显式暴露端口 |

容器方案落地要点：

- Docker Desktop：`host.docker.internal` 默认可用；Linux 上部分环境需在 `docker run` 加 `--add-host=host.docker.internal:host-gateway`，或在 compose 中配置 `extra_hosts: ["host.docker.internal:host-gateway"]`。
- host 网络：`docker run --network host ...` 或 compose 的 `network_mode: host`（Linux 支持，Docker Desktop 不支持）。
- 无论采用哪种方式，router 必须监听 `0.0.0.0`（或宿主机网卡地址），只监听 `127.0.0.1` 时容器侧不可达。

### 7.3 验证步骤

以下命令在 API 所在环境执行；容器内验证时把地址替换为 §7.2 对应地址。命令中的 `$AI_OPENAI_API_KEY` 需先导出到当前 shell（如 `set -a; source .env; set +a`）。

1. 连通性：`curl -sS http://127.0.0.1:8787/v1/models`，返回模型列表即通；401 时先检查 key 与鉴权头。

```bash
curl -sS http://127.0.0.1:8787/v1/models
```

2. 最小对话：`model=auto`，确认返回内容非空。

```bash
curl -sS http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $AI_OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"只回复 ok"}]}'
```

3. 失败取证：保存响应体与响应头，记录 `request_id` 与 `X-Routed-Via`，用于向路由服务维护方定位。

```bash
curl -sS -D /tmp/freecn-headers.txt \
  -H "Authorization: Bearer $AI_OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"只回复 ok"}]}' \
  http://127.0.0.1:8787/v1/chat/completions -o /tmp/freecn-body.json
grep -i "x-routed-via\|x-request-id" /tmp/freecn-headers.txt
cat /tmp/freecn-body.json
```

响应体中的 `request_id` 字段与响应头 `X-Routed-Via` 必须一并保留；若响应头同时给出 `X-Request-Id`，也一并记录。

4. 服务内验证：发起一次章节 AI 任务，成功时生成待审修订集；失败时查看 `ai_tasks.error` 的 `code`（`AUTH` / `UPSTREAM` / `TIMEOUT` 等）与 `ai_task_events` 的 `failed` 事件。

### 7.4 回退提醒

> 【注意】Mock 回退仍生效：`AI_OPENAI_BASE_URL` / `AI_OPENAI_API_KEY` / `AI_OPENAI_MODEL` 任一缺失时，装配层回退 Mock，服务照常启动。若凭据已配置但 router 运行中不可用，章节 / 剧情任务按 `AUTH` / `UPSTREAM` / `TIMEOUT` 重试或标 `failed`，不会静默改走 Mock；聊天室没有队列重试，按 §4.2 回退 Mock 并写 `warn` 日志（响应形状不变）。需要临时回到 Mock 时，把 `AI_LLM_PROVIDER`（章节 / 聊天室）/ `PLOT_LLM_PROVIDER`（剧情）设为 `mock` 并重启 API。

## 八、验证与回归

| 层 | 用例 |
| --- | --- |
| 客户端单测 | URL 补全、请求组包、401 不重试、429/5xx 退避成功、重试耗尽、超时、空响应、422、网络异常 |
| 章节单测 | 提示词结构、三块注入、注入防护、代码围栏剥离、Markdown 转文档、空响应、非法 Markdown、错误映射、装配回退 |
| 剧情单测 | JSON 容错解析、分支归一与去重、事件与角色归一、契约校验失败、错误映射、装配回退 |
| 聊天室单测 | 提示词字段白名单与历史截断、注入防护声明、真实通道请求构造（端点 / 鉴权头 / 请求体字段）、说话人规则、空响应、错误映射、上游失败回退 Mock + 原因日志、未配置回退、Mock 默认输出不变 |
| 回归 | 测试环境仍为 Mock，AI 任务状态机、chat-room 端点形状、e2e 与全量 `pnpm ci` 行为不变 |

## 九、关联文件

| 文件 | 职责 |
| --- | --- |
| `apps/api/src/ai/openai-chat.client.ts` | OpenAI 兼容客户端：超时、重试、错误分类、凭据解析 |
| `apps/api/src/ai/real-ai-model.provider.ts` | 章节提示词、Markdown 转换、错误映射、装配 |
| `apps/api/src/plot/real-plot-model.provider.ts` | 剧情提示词、JSON 解析与归一、契约校验、装配 |
| `apps/api/src/chat-room/real-chat-room-llm.provider.ts` | 聊天室提示词、失败回退包装、装配 |
| `apps/api/src/ai/ai-task.module.ts` | `AI_MODEL_PROVIDER` / `PLOT_MODEL_PROVIDER` 工厂装配 |
| `apps/api/src/chat-room/chat-room.module.ts` | `CHAT_ROOM_LLM_PROVIDER` 工厂装配 |
| `apps/api/src/config/env.ts` | 新增环境变量与默认值 |
| `.env.example` | 变量模板与说明 |
