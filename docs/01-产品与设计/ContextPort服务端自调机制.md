# ContextPort 服务端自调机制

> 版本：v1.5 · 状态：设计探讨定稿（2026-12-17）；**步 1 最小闭环已落地（2026-12-20，见 §十一）；步 2 库务 Job 创建已交付（见 §11.5）；步 4 执行与消费已交付（见 §11.7）；P0-3 章节生成接入 + 作者级 429 已交付（2026-12-22，见 §十二）；分层软召回 A–E 已接入参考素材检索（2026-12-22，见 §12.6）**；**逻辑卷 G · G2 必读**（2026-12-21；N2 后仍独立，不并入 [卷 G](./知识库-卷G-挂载Agent与库务.md)）  
> 项目：StoryForgeAI  
> 类型：编排 / 运行时机制  
> 关联：  
> - [卷 G · 挂载 Agent](./知识库-卷G-挂载Agent与库务.md)（§3.1 Port 定义、§3.6 HTTP 暴露）  
> - [子图注入自动化构建流程](./子图图谱-卷S2-注入流水线.md#part-s2-pipeline)  
> - [推荐加入生成与子图注入对接](./知识库-卷F-工作台智能推荐.md#part-f4-extras)  
> - [接口契约](../02-技术与架构/接口契约.md) §5.7.1  
> 说明：定义写作主路径上 **服务端进程内调用** KnowledgeContextPort 的挂载点、请求映射、与 Subgraph 组合、fail-open、可观测与模块边界。不另起组装逻辑。  
> 卷册：入口 [卷 G](./知识库-卷G-挂载Agent与库务.md)；产品策略（信任自动标/HTTP 暴露）以挂载文为准，本文管编排机制。

---

## 一、定位

| 通道 | 调用方 | 是否必须 |
|------|--------|----------|
| **编排内聚（自调）** | 写作 / 角色 / 剧情等任务服务，在拼 Prompt 前调用 Port | **主路径** |
| **HTTP** | 前端预览、评测 | 可选（同一实现） |

自调 = 在创建或执行 `ai_tasks`（或同步生成）时，由服务端直接调用 ContextPort **应用服务**，不要求前端先 `POST /api/knowledge/context`。

```text
Client: POST 写作任务（extras / scene / focus / 近文摘要）
    │
    ▼
WritingOrchestrator / AiTaskHandler
    │  映射 → KnowledgeContextRequest
    ▼
KnowledgeContextPort.build()          ← 服务端自调
    ├─ SubgraphInjectFacade.build()
    ├─ EntryRetriever（extra + 检索）
    └─ 预算裁剪 + meta
    │
    ▼
PromptAssembler → Agent / Provider
```

HTTP 控制器仅为薄封装，禁止第二套组装逻辑。

---

## 二、任务生命周期挂载点

结合 M3a「先落库再 Worker」模型，默认在 **执行侧** 自调：

| 时机 | 做法 | 选用 |
|------|------|------|
| API 入队前 | Controller 调 Port，整段 block 塞 payload | 不推荐（payload 大、重试用旧上下文） |
| **Worker 执行时** | Handler 用任务输入字段现调 Port 再拼 Prompt | **默认** |
| 两次都调 | 入队轻量校验 + 执行再调 | 仅特殊预检需要时 |

### 2.1 推荐时序

1. 客户端提交：`taskType`、`workId`、`chapterId`、`sceneIds`/`focusIds`、`GenerationExtras`、`queryText`（近文窗）、可选 `base_version`。  
2. API：鉴权、校验、写 `ai_tasks`（**不存**整段 `subgraph_block`）。  
3. Worker：`context = await contextPort.build(req)` → 填槽 → 调模型。  
4. 可选：将 `meta.entry_ids` / `graph_version` / `truncated` 写入 task 事件或 `result` 侧车字段，供「本次用了哪些知识」面板。

同步短路径：同一 `build`，在请求线程内 await。

### 2.2 extras 必须进任务输入

`GenerationExtras` 须随任务 body **持久化到任务输入字段**。仅存在于浏览器内存时，Worker 自调无法还原「加入生成」勾选。

---

## 三、请求映射

```ts
function toContextRequest(task: WritingTaskInput, auth: Auth): KnowledgeContextRequest {
  return {
    authorId: auth.authorId,
    workId: task.workId,
    scope: task.workId ? 'work_then_global' : 'global',
    taskType: task.taskType,
    sceneIds: task.sceneIds ?? [],
    focusIds: task.focusIds ?? [],
    extraFocusIds: task.extras?.extraFocusIds ?? [],
    extraEntryIds: task.extras?.extraEntryIds ?? [],
    extraContextTags: task.extras?.extraContextTags ?? [],
    queryText: task.textWindow ?? task.selectionExcerpt,
    maxChars: budgetFor(task.taskType),
    maxEntries: 6,
    includeSubgraph: shouldSubgraph(task.taskType),
    tagFilter: {
      tags: task.extras?.extraContextTags,
      mode: 'boost_only',
      protectHardNeighbors: true,
    },
  };
}
```

| 字段来源 | 说明 |
|----------|------|
| scene/focus | 章节 cast、出场标注、roleplay 中心 |
| extras | 前端提交的 GenerationExtras |
| queryText | 近 N 字或选区，供检索补条 |
| includeSubgraph | `scene_write` / `duet` / `roleplay` 默认 true；无角色信号的纯润色可 false |

---

## 四、Port 内部与 Subgraph 组合

**编排层只调 Port 一次**；禁止再单独调 `SubgraphInjectFacade`。

```text
KnowledgeContextPort.build
  1. normalizeSeeds(scene ∪ focus ∪ extraFocus)
  2. if includeSubgraph → SubgraphInjectFacade.build(...)
  3. resolveExtraEntries(extraEntryIds) → source=extra|pin
  4. retrieveMore(...) → 补齐 maxEntries，source=retrieve
  5. dedupe：已在子图展开的 character 不进 reference 全文
  6. budgetCut（先砍 retrieve，再砍非 pin extra；不砍子图 P0/P1 硬块）
  7. return KnowledgeContextResult
```

Prompt 槽位示例：

- `subgraphBlock` → `{{relation_subgraph}}`  
- `referenceBlocks` / `settingCards` → `{{knowledge_refs}}`

迁移：既有编排内直接调 Facade 的路径，改为只调 Port；单测仍可单独覆盖 Facade。

---

## 五、fail-open 与超时

| 故障 | Port | 编排 |
|------|------|------|
| 图谱超时/未命中 | `subgraphBlock=null` + partial | 继续生成 |
| 条目无权限/已删 | 跳过该 id | 其余仍注入 |
| 检索 5xx | 仅 extras | 继续 |
| Port 整体超时 | 已凑部分 + truncated | 继续 |
| 未捕获异常 | 编排 catch → 空上下文 | **任务不因知识失败而 failed** |

建议硬顶超时（如 300ms，目标本地图 <150ms）：

```ts
async function buildSafe(req): Promise<KnowledgeContextResult> {
  try {
    return await withTimeout(port.build(req), HARD_MS);
  } catch {
    return emptyResult(req, 'context_port_error');
  }
}
```

---

## 六、与 HTTP 预览共存

| 场景 | 行为 |
|------|------|
| 预览 | 前端 HTTP → 同一 `build` |
| 生成 | 只提交种子/extras；Worker 再 `build` |
| 两次间库/图变更 | 允许弱一致（MVP 不强一致） |
| 可选优化 | 短 TTL 缓存；后置 `context_fingerprint` |

缓存键示例：`hash(authorId, workId, taskType, seeds, extras, queryTextHash, graphVersion)`，TTL 10–30s。

HTTP 预览限流：作者级建议 ≤60/min（契约 §5.7.1）。

---

## 七、模块边界

```text
knowledge/context/     → KnowledgeContextPort + Service（调 Facade、Repo）
graph/                 → SubgraphInjectFacade
writing | ai-task/     → Handler 只依赖 Port 接口
```

- Writing **不得** import Context 实现细节；只注入 Port。  
- Context **不得** import Writing Handler。  
- HTTP Controller 与 Worker 共用同一 Service。

---

## 八、可观测与验收

**指标**：`context.build.ms`、`subgraph.ms`、`retrieve.ms`、`empty_rate`、`truncated_rate`（可按 taskType 分维）。

**任务侧**：SSE/result 可带 `knowledge_meta: { entry_ids, graph_version, truncated }`；不推送整段 block。

**K-Agent-1 验收摘要**：

1. 仅提交 extras、不调 HTTP，生成上下文仍含对应参考条。  
2. 图谱超时任务仍成功，无关系块。  
3. 同输入下编排与 HTTP 的 `meta.entry_ids` 在缓存/版本固定时一致（单测）。  
4. Worker 路径仅一处 Port 调用，无双重 Facade。

---

## 九、与库务 / 可换模型的边界

- ContextPort **不调用**库务 LLM（拆分/打标属 JobPort）。  
- 可换模型影响写作 Agent 与 `kb.*` Job，**不改变** Port 组装语义与 fail-open。

---

## 十、一句话口径

**写作任务在 Worker（或同步 Handler）内映射任务输入为 KnowledgeContextRequest，进程内调用唯一 ContextPort.build；内聚 Subgraph；失败空上下文不挡写；HTTP 仅同实现的可选预览。**

---

## 十一、实现状态（2026-12-20 · 步 1 最小闭环，基线 main `a434e1e`）

> 维护人裁决（D29）：只约束**角色 Agent 无库写权限**，作者可配置库务工具；本步按 [接口契约 §5.7.1](../02-技术与架构/接口契约.md) 落，不引入库务 Job 创建与挂载表（属步 2/3）。
> 接口契约 §5.7 的状态标注由架构师另一份 docs PR 回写，本文不抢改同一行。

### 11.1 落地位置

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 契约 | `packages/contracts/src/knowledge-context.ts` | §5.7.1 冻结字段：请求（work_id / scope / task_type / scene_ids / focus_ids / extra_focus_ids / extra_entry_ids / extra_context_tags / query_text / max_chars / max_entries / include_subgraph / tag_filter）、响应（`subgraph_block` / `reference_blocks` / `setting_cards` / `meta`）、软失败码与默认预算；`.strict()` 拒绝未知字段 |
| 服务 | `apps/api/src/knowledge/knowledge-context.service.ts` | 唯一组装实现（HTTP 与编排共用）：extra → pin → retrieve → 预算裁剪 → 子图块 → setting_cards → meta |
| 端点 | `apps/api/src/knowledge/knowledge-context.controller.ts` | `POST /api/v1/knowledge/context`（SessionGuard + CSRF；只做校验与透传） |
| 子图端口 | `KNOWLEDGE_SUBGRAPH_PORT`（`knowledge.module.ts` useFactory） | 运行时经 `ModuleRef` 解析 `SubgraphService`，避免 KnowledgeModule ⇄ CharacterModule 静态模块环；解析失败按 `subgraph_error` fail-open |
| 生成链路 | `apps/api/src/ai/ai-task.processor.ts#resolveKnowledgeInjection` | `KNOWLEDGE_INJECTION` 开启 → 服务端 `resolveForGeneration` 为真源并回写 `input_summary.knowledge_injection`；关闭 → 原样采用前端快照（与改造前一致） |

### 11.2 口径对照

| 本文/契约要求 | 步 1 实现 | 备注 |
| --- | --- | --- |
| HTTP 与自调同一实现 | 同一 `KnowledgeContextService.assemble`；processor 经 `KnowledgeInjectionService.resolveForGeneration` 复用注入服务的可见性与预算口径 | 未新增第二套组装逻辑 |
| 作品归属 | `work_id` 存在时按 `author_id` 校验，非本人/不存在统一 **403** `KNOWLEDGE_CONTEXT_FORBIDDEN`（§5.7.1 冻结口径） | 与 knowledge 其它端点 404 隐藏口径不同，按契约落 |
| extra 优先 | `extra_entry_ids` 按作者可见性（本人全局 / 本人作品域 / 作品已引用）载入，不可见/已删**静默丢弃** | 不泄露存在性、不 5xx |
| 去重（character 不在 reference 重复） | 检索侧排除 `entry_type='character'`；显式 extra 中的角色条目由作者意图决定是否带入 | entry→character 映射属步 2/3 的挂载配置 |
| 预算 | 复用 `planKnowledgeInjection`：单条摘要 400 字、`max_entries` 默认 6、`max_chars` 默认 800；超预算先丢 retrieve，再截断/丢弃 extra、pin | 截断（丢弃或摘要变短）→ `meta.truncated=true` |
| 软超时 | 整体 150ms 软预算（`KNOWLEDGE_CONTEXT_TIMEOUT_MS`），子图/检索分别超时置空并记 `subgraph_timeout` / `retrieve_timeout`，返回已凑齐部分 | 不阻断写作、不升 5xx |
| 其它软失败 | 子图抛错 → `subgraph_error`；检索抛错 → `retrieve_error`；无焦点/无作品/任务类型不入子图（`kb_qa` 等）或 Facade 开关关闭 → `subgraph_block=null` 且**不计** partial_errors | 与 §五 表一致 |
| scope | 显式优先；有 `work_id` 默认 `work_then_global`，否则 `global`；`meta.scope_used` 回包 | `work` / `global` 各自可指定 |
| 置顶与标签 | 无 query/标签时只取 `pinned`（避免噪声）；有信号时按「置顶 > 标签命中 > 更新时间」 | 标签过滤读 `knowledge_tags.name`（`status='active'`） |
| 设定卡 | `setting` / `plot_template` / `technique` / `timeline` 取摘要前三句，单句 ≤80 字，最多 5 张 | 无有效短句不产出 |
| 只读 | 全路径只 SELECT；不写 L0、不改条目、不写审计 | §5.7.1 不变量 |

### 11.3 本步明确不做

库务 Job 创建/进度/应用（§5.7.2–§5.7.5）、工具绑定（§5.7.6）、挂载表与 Agent 实体改动、Context 短 TTL 缓存、`entry → character` 映射、SSE `knowledge_meta` 侧车、预览限流（429，建议值 ≤60/min）。以上均按原计划留步 2/3，本步不新增开关、不新增迁移。

### 11.4 验证证据

| 类型 | 用例 | 覆盖 |
| --- | --- | --- |
| 契约 | `packages/contracts/src/knowledge-context.test.ts`（5） | 缺省值/scope 推导/预算上限/未知字段拒绝/响应形状与 partial_errors 枚举/子图任务类型映射 |
| e2e | `apps/api/test/knowledge-context.e2e-spec.ts`（9） | 401/422/403、extra+设定卡组装、query 召回 + 预算截断（`truncated`）、pin 优先、子图抛错仍返回 reference_blocks、子图超时（`subgraph_timeout` + `truncated`）、真实 Facade 接线（开关关闭 → 空块无软错误）、他人条目静默丢弃 |
| 生成链路 | `apps/api/src/ai/ai-task.processor.test.ts`（+3） | 服务端组装为真源（前端快照被替换并回写 `input_summary`）、`KNOWLEDGE_INJECTION=false` 回落前端快照且不回写、已删条目被丢弃 |

回归：`src/knowledge` + `src/ai` 单测 67 文件 / 883 用例全绿；`test/knowledge.e2e-spec.ts`、`test/ai-task.e2e-spec.ts`、`test/knowledge-grayscale.e2e-spec.ts` 共 34 用例全绿。

### 11.5 步 2 交付边界（2026-12-20）

> 本步是**库务 Job 创建 + `kb.*` 工具**，不改 ContextPort 的组装语义、预算与 fail-open（§一～§十与 §11 全部继续有效）。

| 项 | 落点 | 说明 |
| --- | --- | --- |
| 契约 | `packages/contracts/src/knowledge-job.ts` | 增 §5.7.2 创建请求/响应、`kb.*` kind、分 kind 批量上限；`knowledgeJobSchema` 增可选 `agent_id`（§5.7.3） |
| 存储 | `knowledge_jobs.agent_id`（迁移 `1762800002800`） | 沿用 M3c-3 §2.7 决策 A 的独立作业表；`kind` CHECK 扩 `kb.*`；**D-11=A（2026-12-22）**：库务任务不走 `ai_tasks`，`ai_tasks.scope` 不扩 `knowledge`，无迁移 |
| 工具 | 迁移 `1762800002900` | 注册 `kb.type_detect` / `kb.structure` / `kb.auto_tag`；`kb.link_suggest` / `kb.consistency_check` 留步 4 |
| 端点 | `POST /api/knowledge/jobs`（202） | Agent 解析序「请求覆写 → 工具默认绑定（须本作者）→ 系统兜底」；批量上限 422、`TOOL_DISABLED` / `JOB_IN_FLIGHT` 409、作者限流 429 |
| 边界 | 只创建 `queued`，不投递 `knowledge-jobs` 队列 | `kb.*` 的 Worker 分派、§5.7.4 `result` 产物、apply/dismiss 与绑定管理 UI/表留步 3/4；不新增运行态开关 |

### 11.6 步 3 交付边界（2026-12-20 · 配置挂载后端）

> 步 3 只做**知识库工具的作者级执行 Agent 绑定**，不改 ContextPort 的组装语义、预算与 fail-open（§一～§十 与 §11.1–§11.5 全部继续有效）。

| 项 | 落点 | 说明 |
| --- | --- | --- |
| 存储 | 迁移 `1762800003000-knowledge-tool-bindings` | `knowledge_tool_bindings(author_id, tool_id, agent_id)`，`UNIQUE(author_id, tool_id)`；`null` 表示显式解绑 |
| 绑定接口 | `PATCH /api/v1/ai-tools/:toolId` | 复用 M3b 既有路由；`kb.*` 写作者级绑定表，`ai_tools.agent_id` 仅作 legacy 兜底 |
| 读取接口 | `GET /api/v1/ai-tools` / `GET /api/v1/ai-agents` / `GET /api/v1/ai-agents/:agentId` | 增 `group` 与 `knowledge_tool_bindable`（可选字段，服务端始终返回） |
| Job 解析 | `knowledge-agent-jobs.service.ts#resolveAgent` | 请求 `agent_id` → 作者绑定行（`null` 直接兜底）→ legacy 全局绑定（须本作者）→ 系统兜底 |
| D29 | `agent/knowledge-bindable.ts` | 角色身份 Agent 不可绑定/执行，409 `AGENT_NOT_BINDABLE` |
| 边界 | 不做 Worker、`result`、apply/dismiss，不改 ContextPort | 前端选择器另派；不新增运行态开关 |

### 11.7 步 4 交付边界（2026-12-20 · K-Agent-2/3 执行与消费）

> 本步把 `kb.*` 库务 Job 接到执行链路并开放 apply/dismiss，不改 ContextPort 的组装语义、预算与 fail-open（§一～§十 与 §11.1–§11.6 全部继续有效）。

| 项 | 落点 | 说明 |
| --- | --- | --- |
| 队列 | `knowledge-agent-jobs.service.ts` + `jobs.queue.ts` | 创建即投递 `knowledge-jobs`；`kb.*` 带 `attempts=3` 指数退避（2s 基数） |
| 执行器 | `knowledge-agent-job.executor.ts` | 按 kind 产出 §5.7.4 `result`（type_detect / structure / auto_tag / link_suggest / consistency_check）；不直写 L0 |
| ContextPort 注入 | `KnowledgeAgentJobExecutor#collectContext` | `kb.link_suggest` / `kb.consistency_check` 进程内调用 `KnowledgeContextService.assemble`（`task_type=kb_qa`、不注入子图），失败 fail-open 记 `result.meta.context_error` |
| 重试/幂等 | `jobs.processor.ts#releaseForRetry` + Worker 状态检查 | 可重试错误 running→queued 后抛 `KnowledgeAgentJobRetrySignal` 交给 BullMQ 退避；达上限落 failed；重复投递按 status 跳过 |
| 消费 | `knowledge-agent-job.consume.service.ts` + `POST /jobs/:jobId/apply|dismiss` | 行锁 + 已消费短路；`consumed_at` / `consume_action`（迁移 `1762800003100`）；tags 默认 `merge_empty_only`；links 仅 apply 建边 |
| D29 | 执行前复核 Agent | 角色 Agent 不执行；不可用时回落系统兜底并回写 `knowledge_jobs.agent_id` |
| 工具 | 迁移 `1762800003200` | 补注册 `kb.link_suggest` / `kb.consistency_check` |
| 边界 | 不做前端进度页/SSE 新事件；不新增运行态开关；信任自动标仍默认 off（无自动 apply 路径） | 不改已合入迁移 |

---

## 十二、章节生成接入（P0-3，2026-12-22 已交付）

> 本节只追加「章节生成主路径接入 ContextPort」与「作者级 429 限流」两项事实，不改写 §一–§十一 的历史结论。
> 口径来源：[接口契约 §5.7.1](../02-技术与架构/接口契约.md) 与 [未完成功能盘点 §九](../03-规划与路线/未完成功能盘点-2026-12-18.md) P0-3。
> 前置：§11.3「本步明确不做」列出的**预览限流（429）**在本步落地（配额取 **30 次/分钟**，见 §12.3），其余不做项不变。

### 12.1 接入点

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 服务 | `apps/api/src/knowledge/knowledge-context.service.ts#resolveForGeneration` | 新增生成侧自调入口：`KNOWLEDGE_INJECTION` 关闭直接返回 `null`（零查询）；其余失败一律 catch → 记 `warn` → 返回 `null`（fail-open） |
| 生成链路 | `apps/api/src/ai/ai-task.processor.ts#resolveKnowledgeInjection` | 章节生成不再调 `KnowledgeInjectionService.resolveForGeneration`，改为进程内调 ContextPort；`resolveContextForGeneration` 负责请求映射 |
| 装配 | `apps/api/src/ai/ai-task.module.ts` + `knowledge.module.ts` | `AiTaskModule` 导入 `KnowledgeModule`（无反向依赖、无模块环）；`KnowledgeContextService` 改为 `useFactory` 显式装配（子图端口 + 限流客户端），并 `exports` 给 AI 模块 |
| 单测隔离 | `ai-task.processor.ts#NO_SUBGRAPH_PORT` | 直接 `new AiTaskProcessor(...)` 时按需懒建 ContextPort（无子图端口、无限流），与模块解耦 |

**请求映射**（`task_type='scene_write'`）：

| 字段 | 取值 | 原因 |
| --- | --- | --- |
| `work_id` | 任务 `work_id` | 章节分支已校验非空 |
| `extra_entry_ids` | `input_summary.entry_ids`（缺省回落前端快照 `refs[].entry_id`） | 与旧注入同源：作者显式点选 |
| `max_entries` / `max_chars` | **8 / 4000**（沿用旧注入上限） | 避免接入后少注入作者点选素材；§5.7.1 的 800/6 默认仍用于 HTTP 与库务路径 |
| `include_subgraph` | **false** | 子图仍在任务创建时构建一次（§7.2「不重复构建子图」），执行侧只复用快照 |

### 12.2 提示块映射（与旧注入等价）

| ContextPort 字段 | 落到 Prompt | 等价口径 |
| --- | --- | --- |
| `subgraph_block` | `subgraphPromptBlock`（`{{relation_subgraph}}`） | 非空时优先使用；为空时回落任务创建时的 `input_summary.subgraph.rendered`；两者皆空 → 空串、不插标题 |
| `reference_blocks` | `knowledgePromptBlock` 的【参考素材】段 | 标题逐字沿用「【参考素材】（作者点选，请合理参考，勿逐字照抄）」，条目行 `- 《title》（类型中文标签）：snippet`，顺序即 `reference_blocks` 顺序 → 相同 fixture 下与旧 `renderKnowledgePromptBlock` **逐字相同** |
| `setting_cards` | `knowledgePromptBlock` 末尾追加【设定速览】段（`- 《title》：bullet1；bullet2`） | 旧注入无此块；空数组不产出该段（空块不插标题） |
| `meta.partial_errors` | **不进 Prompt** | 只记 `warn` 日志，不阻断生成（§五 fail-open 表） |
| 结果快照 | 回写 `input_summary.knowledge_injection`（`refs` / `total_chars` / `dropped_entry_ids`） | 形状与旧注入一致（`source`：`retrieve` → `recommend`，其余 → `manual`；`dropped_entry_ids` = 点选但未进参考条的 id），`succeeded` 事件 meta 口径不变 |

**关闭态零行为变化**：`KNOWLEDGE_INJECTION=false` 时不构造请求、不调 ContextPort、不查知识库表、不写 Redis 配额，直接沿用前端快照（`parseKnowledgeInjection`）与原 `renderKnowledgePromptBlock`。

### 12.3 作者级 429 限流

| 项 | 实现 |
| --- | --- |
| 设施 | 复用仓库既有 Redis 固定窗口设施（与 `editor/selection-task.service.ts` 同口径：INCR + 首次 EXPIRE，命令超时 150ms、不自动重连），key **按作者** `knowledge-context:rate:<authorId>`，与选区块 key 前缀隔离 |
| 配额 | 默认 **30 次/分钟**；`KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE` 可调，**0 = 关闭**（测试/排障） |
| 判定位置 | `KnowledgeContextService.assemble` 首行（先判定再取数）：超限直接 429，不消耗任何数据库查询 |
| 响应 | HTTP 429，envelope `error.code=RATE_LIMITED`、可读 `message`、`details.subcode=KNOWLEDGE_CONTEXT_RATE_LIMITED` + `retry_after_seconds` / `max` / `window_seconds`；控制器同时补 `Retry-After` 头（与 `retry_after_seconds` 同值） |
| 降级 | Redis 不可达 / 命令异常 → 记 `warn` **降级放行**（可用性优先，限流设施故障不阻断写作） |
| 隔离 | 按作者分 key：一个作者超限不影响其他作者；`KNOWLEDGE_INJECTION=false` 的路径不进入 ContextPort，故不受配额影响 |
| 生成路径 | 章节生成遇 429 等同 ContextPort 失败 → `resolveForGeneration` 返回 `null`（该次不注入知识，任务照常成功） |

### 12.4 本步不做

不新增数据库表 / 迁移；不新增运行态开关（P0-3 本步；§12.6 的分层软召回属后续批次，另新增 `KNOWLEDGE_RECALL_LAYERED`）；不改 provider 装配与 `AI_MODEL_PROVIDER` 行为；不接 Context 短 TTL 缓存与 SSE `knowledge_meta` 侧车；不改 `docs/04`、`docs/05`。

### 12.5 验证证据（2026-12-22，本地真实 PostgreSQL 17 + pgvector 0.8 / Redis 7）

| 类型 | 用例 | 覆盖 |
| --- | --- | --- |
| 映射单测 | `apps/api/src/knowledge/knowledge-context-prompt.test.ts`（7） | 相同 fixture 下参考素材块与旧注入**逐字相等**、子图块独立槽位、设定卡顺序、空结果/`null` 空串、`partial_errors` 不进提示、快照映射 |
| 服务单测 | `apps/api/src/knowledge/knowledge-context.service.test.ts`（7） | 与旧注入服务端到端等价、关闭态零查询、ContextPort 失败 fail-open、子图软失败只进 meta、429 窗口/按作者隔离/`0` 关闭/生成路径遇 429 fail-open |
| 限流单测 | `apps/api/src/knowledge/knowledge-context-rate-limit.test.ts`（7） | 窗口计数与 `retry_after` 递减、窗口滚动恢复、作者隔离、`max=0` 不触 Redis、无客户端/异常降级放行、429 错误体与 `Retry-After` 取值 |
| 生成链路单测 | `apps/api/src/ai/ai-task.processor.test.ts`（+4，共 20） | 开启态经 ContextPort 组装（作者/作品/点选条目透传、`include_subgraph=false`）、关闭态不调用且无 `knowledge_*` 查询、ContextPort 抛错 fail-open 仍 succeeded、`partial_errors` 不污染提示 |
| 生成链路 e2e | `apps/api/test/knowledge-context-generation.e2e-spec.ts`（3） | 真实 DI 装配下章节生成走 ContextPort 并回写快照、关闭态不调 ContextPort 且无知识库查询、连续请求 429（含 `Retry-After`）后窗口恢复 |
| 回归 | `test/knowledge-context.e2e-spec.ts`（9）、`test/ai-task.e2e-spec.ts`（10）、`test/selection-task.e2e-spec.ts`（13）、`src/knowledge/knowledge-agent-job.executor.test.ts`（14）、`src/knowledge/knowledge-injection.test.ts`（14） | 既有 ContextPort / 任务 / 选区用例全绿 |

### 12.6 分层软召回 A–E（2026-12-22 已接入检索）

参考素材的 `retrieve` 来源改由 `KnowledgeRecallService`（`apps/api/src/knowledge/knowledge-recall.service.ts`）按
[卷 F §3.2](./知识库-卷F-工作台智能推荐.md#part-f3-candidates) 五档取数，`extra` / `pin` 仍是更高优先级的硬来源。

| 项 | 实现 |
| --- | --- |
| 五档 | A work 标签交（≤`workTagLimit`，默认 40）/ B work 近 30 天（≤20）/ C work 可引用·核心设定（≤15）/ D global 标签交（≤20）/ E global 近 14 天（≤10） |
| 取数 | 一条 SQL `UNION ALL`，每档独立 `ORDER BY updated_at DESC, id` + `LIMIT`；标签命中 / 可引用各用一次 CTE 聚合 → **单次调用 1 条 SQL**，不按行回查 |
| 去重 | 按 `id`，主档位取最小字母；`tiers` 保留全部命中层，`reason` 取主档位原因码 |
| 分数 | 层基础分 A 0.80 / C 0.65 / B 0.50 / D 0.40 / E 0.25 + 标签命中（每个 0.05，最多 3）+ 近 7 天 0.05，夹在 0–1 |
| 排序 | `reference_blocks` 按分数降序（`planKnowledgeInjection` 的 `priority` 字段），手动来源（`extra` / `pin`）仍优先 |
| 配额 | `maxCandidates`（80）/ `workTagLimit`（40）/ `preferWorkRatio`（0.7，work 保底 56 条）/ `includeGlobal`（true）；env 可覆盖，无新增表 |
| 无信号 | 无 `query_text` 且无标签时不跑 A–E，只取置顶（与 §5.7.1 既有口径一致） |
| 隔离 | work pool = 本人本作品私有 ∪ 本作品 refs；global pool = 本人 `library_scope='global'` 且 `visibility='global'`；角色类条目排除 |
| 开关 | `KNOWLEDGE_RECALL_LAYERED`（`RUNTIME_FLAG_BINDINGS` service-only，默认 `false`）；关闭态走原单档 SQL，行为与改造前一致；按作者 / 作品白名单灰度，回滚只需吊销该键 + reload |
| 验证 | 契约 `packages/contracts/src/knowledge-recall.test.ts`（16）；服务 `apps/api/src/knowledge/knowledge-recall.service.test.ts`（18）；映射 `knowledge-context.service.test.ts`（+5）与 `knowledge-injection.test.ts`（+1） |


