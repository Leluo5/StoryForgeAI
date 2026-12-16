# ContextPort 服务端自调机制

> 版本：v1.0 · 状态：设计探讨定稿（2026-12-17）  
> 项目：StoryForgeAI  
> 类型：编排 / 运行时机制  
> 关联：  
> - [知识库模块挂载Agent设计](./知识库模块挂载Agent设计.md)（§3.1 Port 定义、§3.6 HTTP 暴露）  
> - [子图注入自动化构建流程](./子图注入自动化构建流程.md)  
> - [推荐加入生成与子图注入对接](./推荐加入生成与子图注入对接.md)  
> - [接口契约](../02-技术与架构/接口契约.md) §5.7.1  
> 说明：定义写作主路径上 **服务端进程内调用** KnowledgeContextPort 的挂载点、请求映射、与 Subgraph 组合、fail-open、可观测与模块边界。不另起组装逻辑。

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
