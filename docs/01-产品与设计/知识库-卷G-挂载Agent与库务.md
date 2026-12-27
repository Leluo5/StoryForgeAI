# 知识库 · 卷 G · 挂载 Agent 与库务

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 变更：2026-12-22（D-11=A / D-6）按七项决策回写——库务任务落独立 `knowledge_jobs` + `kb.*` 命名空间，**不扩 `ai_tasks.scope`**；「信任自动标」作者级 `trust_auto_tag`（默认 off）**已交付**：`GET/PUT /api/v1/knowledge/settings` + `site_config.trust_auto_tag`（迁移 `1762800003400`），仅 `kb.auto_tag` 自动 apply；**前端面板已交付（2026-12-22）**：库务任务面板顶部开关 + `result.meta.auto_apply` 展示（见 §3.5）。  
> 项目：StoryForgeAI  
> 类型：产品 + 技术设计（卷 G · G1 单卷权威）  
> 合并策略：**N2（有界）** — 本文件承载原「挂载 Agent 设计」全文；**ContextPort 不并入**（G2 独立专文）  
> 源分册：知识库模块挂载Agent设计.md  
> **必读 #2**：[ContextPort 服务端自调机制](./ContextPort服务端自调机制.md)  
> **契约**：[接口契约 §5.7](../02-技术与架构/接口契约.md)  
> 交界：[卷 D 标签/信任自动标](./知识库-卷D-标签与自动打标.md) · [卷 F 加入生成](./知识库-卷F-工作台智能推荐.md#part-f4-extras) · [子图注入流程](./子图图谱-卷S2-注入流水线.md#part-s2-pipeline)  
> 关联：[体系总览](./知识库体系整合优化总览.md) · [卷册门户](./知识库-卷册门户.md)  
> 追溯：[知识库文档簇-追溯表与后续批次](../03-规划与路线/知识库文档簇-追溯表与后续批次-2026-12-21.md)

---

## 卷册导读

| 分册 | 位置 | 说明 |
|------|------|------|
| **G1 本卷** | 下文第一部 | 三种挂载语义、双端口、可换模型、批量限流、信任自动标、Context HTTP 策略、K-Agent、D29 |
| **G2** | [ContextPort 服务端自调机制](./ContextPort服务端自调机制.md) | Worker 自调、fail-open、与 Subgraph 组合、实现落点 — **独立文件** |
| **G3** | [接口契约 §5.7](../02-技术与架构/接口契约.md) | HTTP context/jobs/apply/dismiss |

### 为何 ContextPort 不并入（维持规划 G1）

| 理由 | 说明 |
|------|------|
| 演进节奏 | 挂载偏产品/Job/绑定；ContextPort 偏编排运行时与性能 |
| 读者 | 写任务 Worker 实现者常只开 G2 |
| 已落地注记 | G2 含步 1/2/4 实现章节，并入会冲淡 Job 主线 |

### 冲突裁决

1. 代码 + 契约 §5.7  
2. **本卷（G1）**  
3. ContextPort 专文（G2）  
4. 卷 D / 卷 F 交界分册  

---

## 第一部　挂载 Agent 设计 {#part-g1-mount}

> 源分册：`知识库模块挂载Agent设计.md`（N2 并入；快照 `_archive/knowledge-cluster/2026-12-21-n2-G/`）


---

### 一、目标与边界

#### 1.1 目标

| 目标 | 说明 |
|------|------|
| 统一执行体 | 库务能力（拆分/打标/关联）进入与创作工具同一套 Agent/工具注册表 |
| 统一供料 | 任意写作/角色/剧情 Agent 经同一 Context 端口只读取知识切片 |
| 可配置 | 作者可为知识工具绑定执行 Agent（模型/启停），变更即生效于新任务 |
| 不挡写 | Context 失败 fail-open；库务失败保留原文 + flags |
| 不直写脏 | Agent 默认不直写 L0 条目；经确认或明确授权路径落库 |

#### 1.2 非目标（本期不做）

- 知识库模块内独立 Agent 运行时或第二套任务队列  
- 角色 Agent 静默 PATCH 知识条目 / 关系  
- 用「问库聊天室」替代方案 D 抽屉检索（可后置）  
- 多库务 Agent 互相改同一条目的无仲裁并发写  

#### 1.3 与既有边界的关系

| 既有口径 | 本设计态度 |
|----------|------------|
| 知识 → 角色上下文只读 | **保持**；写仅提案或入库授权路径 |
| 图谱 L0/L1/L2，Agent 读切片 | **保持**；character 仍走子图注入 |
| 加入生成 → extras | **并入** ContextPort |
| 自动打标规则+LLM | **产品化**为 knowledge.* 工具 + JobPort |
| M3b 工具↔Agent 绑定 | **扩展** knowledge 工具分组 |

---

### 二、三种挂载语义（全部采纳）

| 语义 | 含义 | 主载体 |
|------|------|--------|
| **A. 上下文挂载** | Agent 读知识库 | `KnowledgeContextPort` |
| **B. 领域 Agent** | 对库执行拆分/打标/关联等 | `KnowledgeJobPort` + 独立 `knowledge_jobs`（`kind=kb.*`，不占 `ai_tasks.scope`） |
| **C. 配置挂载** | 工具绑定执行 Agent | M3b 工具注册表 `knowledge.*` |

三者共享同一 Agent 注册与任务基座，不分裂真相源。

---

### 三、架构：双端口 + 一注册表

```text
                    ┌─────────────────────────────────┐
                    │  Agent 注册表 / 工具绑定（M3b 扩展） │
                    │  writing.*  |  knowledge.*         │
                    └────────────────┬──────────────────┘
                                     │ agent_id
              ┌──────────────────────┼──────────────────────┐
              ▼                                             ▼
┌──────────────────────────┐                 ┌──────────────────────────┐
│ KnowledgeContextPort       │                 │ KnowledgeJobPort          │
│ 只读供料                   │                 │ 库务任务（建议/授权写入）  │
│ 召回 · scope · 预算        │                 │ kb.* task                 │
└────────────┬─────────────┘                 └────────────┬─────────────┘
             │ prompt 切片                                  │ suggestion / draft
             ▼                                              ▼
   子图块 +【参考素材】+ 设定卡                      待审 → 确认 → L0 Entry/Tag/Link
```

#### 3.1 KnowledgeContextPort（语义 A）

**职责**：为任意下游任务组装只读知识上下文。

```ts
interface KnowledgeContextRequest {
  authorId: string;
  workId?: string;
  /** 默认 work；无 workId 时仅 global */
  scope?: 'work' | 'global' | 'work_then_global';
  taskType: string; // scene_write | roleplay | plot_derive | duet | kb_qa | ...
  sceneIds?: string[];
  focusIds?: string[];
  /** 与 GenerationExtras 对齐 */
  extraFocusIds?: string[];
  extraEntryIds?: string[];
  extraContextTags?: string[];
  queryText?: string;       // 近文/选区摘要，可选
  maxChars?: number;        // 默认与子图预算协调，如 800
  maxEntries?: number;      // 非角色参考条默认 6
  includeSubgraph?: boolean; // 默认 true（有 focus/scene 时）
  tagFilter?: TagFilterSpec;
}

interface KnowledgeContextResult {
  subgraphBlock?: string;           // 关系子图序列化，可空
  referenceBlocks: Array<{
    entryId: string;
    title: string;
    type: string;
    snippet: string;
    source: 'extra' | 'retrieve' | 'pin';
  }>;
  settingCards?: Array<{ entryId: string; title: string; bullets: string[] }>;
  meta: {
    graphVersion?: string;
    entryIds: string[];
    truncated: boolean;
    chars: number;
    scopeUsed: string;
  };
}
```

**组装顺序（归一）**：

1. 合并种子：`focus ∪ scene ∪ extraFocus`  
2. 若 `includeSubgraph`：调用既有 `SubgraphInjectFacade`（策略按 taskType，默认 E）  
3. 参考条目：`extraEntryIds` 优先，再按推荐/检索补齐至 `maxEntries`（跳过已在子图人设中完整展开的 character，避免重复）  
4. 设定类（worldbuilding / faction / location / rule 等）可压成短设定卡  
5. 总字符超限：先砍 retrieve，再砍 extra 中非 pin，**不砍子图 P0/P1 硬块**（与子图截断规则一致）  
6. 任一子步骤失败：该块置空，`meta` 记原因，**不抛错阻断写作**

**默认 scope**：有 `workId` 时 `work_then_global`（作品引用优先，全局仅补相关且受预算约束）；纯管理端问答可 `global`。

#### 3.2 KnowledgeJobPort（语义 B）

**职责**：发起并 consummate 库务 AI 任务。

```ts
type KnowledgeJobKind =
  | 'kb.type_detect'
  | 'kb.structure'
  | 'kb.auto_tag'
  | 'kb.link_suggest'
  | 'kb.consistency_check';

interface KnowledgeJobCreate {
  kind: KnowledgeJobKind;
  entryId?: string;          // 单条
  entryIds?: string[];       // 批量（上限另定，如 50）
  workId?: string;
  payload?: Record<string, unknown>; // 原文片段、强制 type 等
  agentId?: string;          // 省略则按工具绑定解析
}
```

**与 `ai_tasks` 对齐**：

| 字段 | 约定 |
|------|------|
| `scope` | **不适用**：库务任务落独立 `knowledge_jobs`（`kind=kb.*`），**不扩 `ai_tasks.scope` 枚举**（D-11=A，2026-12-22 拍板） |
| `kind` / `tool_name` | 上表 KnowledgeJobKind |
| `agent_id` | 工具绑定解析结果 |
| 结果 | 不直写正文；写入 `result` JSON（structured 草案、tags 建议、links 建议、一致性报告） |
| 消费 | 作者确认应用 / 驳回；或「入库确认」路径一次性授权应用 |

**落库规则**：

| 路径 | 是否直接写 L0 |
|------|----------------|
| 用户点击「确认结构化入库」且任务成功 | 是（视为授权） |
| 详情页「应用建议标签 / 应用关联」 | 是（单次确认） |
| 后台 Worker 自动打标 | 默认只写建议（`suggested_tags`/Job result）；**信任自动标 off**；on 时仅自动 `merge_empty_only`（见 §3.5） |
| 一致性检查 | **只读报告**，不改条目 |

失败：条目保留 `raw`/原文，`flags` 含 `structure_failed` / `tag_failed` 等；队列可重试（有界）。

#### 3.3 配置挂载（语义 C）

扩展 M3b 工具注册表，新增分组 `knowledge`：

| tool_name | 展示名 | 默认说明 |
|-----------|--------|----------|
| `kb.type_detect` | 类型判定 | 入库前 |
| `kb.structure` | 结构化拆分 | 入库 |
| `kb.auto_tag` | 自动打标 | 入库 / 重新建议 |
| `kb.link_suggest` | 关联建议 | 详情 / 批量 |
| `kb.consistency_check` | 一致性巡检 | 命令 / 后置 |

- 每个工具：默认 Agent、启停、模型参数（复用 M3b 字段）  
- **Agent 管理**面板增加「知识库」分组  
- 方案 C 不维护第二套绑定；最多提供「打开 Agent 管理」入口  
- 变更只影响**新任务**；进行中任务不改绑  

**开放问题 1（已冻结）：库务支持可换模型**

| 项 | 口径 |
|----|------|
| 结论 | **支持可换模型**，不固定死内置单一模型流水线 |
| 换模路径 | ① 工具绑定不同执行 Agent（Agent 上挂 provider/model/参数）② 单次 Job 可选覆写 `agent_id` |
| 解析序 | 请求 `agent_id` → 工具默认绑定 Agent → **系统内置兜底 Agent**（保证开箱能跑） |
| 模型参数 | 以执行 Agent 的模型配置为准（温度、max tokens 等）；不在 Job 上另拆一套自由 JSON 参数表（与 M3b 一致） |
| 外置通道 | K-Agent-0～2 允许绑 M3b 已接通的外置 Agent；通道不可用时回落系统兜底并记 `meta`/`partial` 日志 |
| 非目标 | 不为每个 kind 硬编码不可替换的模型调用；提示词模板可版本化，但**执行端必须可切换** | 

##### 3.3.1 实现状态（2026-12-20 · 步 3 后端）

> 本步只交付后端绑定表、契约与接口；前端「Agent 管理 · 知识库分组 + 选择器」另派，不在本步。

| 项 | 落点 | 说明 |
| --- | --- | --- |
| 绑定表 | 迁移 `1762800003000-knowledge-tool-bindings` + `knowledge-tool-binding.entity.ts` | `knowledge_tool_bindings(id, author_id, tool_id, agent_id)`，`UNIQUE(author_id, tool_id)`；`agent_id` 为空 = 显式解绑 |
| 绑定/解绑 | `PATCH /api/v1/ai-tools/:toolId` | body `agent_id` 为 uuid 绑定、`null` 解绑、省略不改；`kb.*` 写绑定表，`ai_tools.agent_id` 仅作 legacy 兜底不改写 |
| 列表与详情 | `GET /api/v1/ai-tools`、`GET /api/v1/ai-agents`、`GET /api/v1/ai-agents/:agentId` | 工具项 `group`；Agent 项 `knowledge_tool_bindable`；工具计数含作者级绑定 |
| 解析序 | `knowledge-agent-jobs.service.ts#resolveAgent` | 请求 `agent_id` → 作者绑定行（`null` 直接兜底）→ legacy `ai_tools.agent_id`（须本作者）→ 系统兜底 |
| D29 | `apps/api/src/agent/knowledge-bindable.ts` | `role_agent` / `character_id` 非空不可绑定、不可执行，409 `AGENT_NOT_BINDABLE` |
| 边界 | 不新增运行态开关、不改已合入迁移 | 绑定只影响新任务；Worker / `result` / apply 与 `link_suggest` 等留步 4 |

---

#### 3.4 批量上限、并发与限流（开放问题 2，已冻结）

> 工程限流与费用配额分离；MVP **只做**批量上限 + 作者并发/分钟限流 + 单条 inflight；**日配额配置项预留，默认不启用硬限制**。

##### 3.4.1 单 Job 批量上限（按 kind）

| kind | `entry_ids` 上限 | 说明 |
|------|------------------|------|
| `kb.auto_tag` | **50** | 与契约初值对齐 |
| `kb.type_detect` | **50** | 轻量 |
| `kb.structure` | **20** | 长文 token 重 |
| `kb.link_suggest` | **20** | 常需多条上下文 |
| `kb.consistency_check` | **10** | 最重；**禁止整库** |

- `entry_id` 与 `entry_ids` 互斥；仅 `entry_id` 视为批量 1。  
- 超限：**422** `BATCH_LIMIT_EXCEEDED`，`details` 含 `kind` / `max` / `got`。  
- **一致性**：「整库」**永不开放**；只接受显式 id 列表 ≤10，或 UI「当前筛选结果前 10 条」解析后传入。对外话术见 [P1 §6](./知识库P1体验文案与错误提示.md)。

##### 3.4.2 父 Job 与进度

- API 仍返回 **一个** `job_id`（父任务）。  
- 内部可按条/按 chunk 拆子执行（如 structure 每 chunk 5 条），父任务聚合 `progress`（如 `12/20`）。  
- 查询/SSE 以父 `job_id` 为准；子任务不强制对前端暴露。

##### 3.4.3 作者并发与速率

| 限制 | 默认 | 超限 |
|------|------|------|
| 同作者库务任务（`knowledge_jobs`）**running** | ≤ **3** | **429** `RATE_LIMITED` |
| 同作者 **queued + running** | ≤ **20** | **429** |
| 同作者创建 Job **次/分钟** | ≤ **30** | **429** |
| 同作者涉及 **条目·次/小时**（Σ 批大小） | ≤ **500** | **429** |
| 同 `entry_id` + 同 kind（或 structure↔auto_tag 链）已 running | 拒第二次 | **409** `JOB_IN_FLIGHT` |

入库自动触发的 auto_tag 计入条目·次；内部可共用同一限流器，避免绕过。

`429` 响应建议带 `details.retry_after_sec`、`limit`（限额名称）、`max`。

##### 3.4.4 队列与费用

- knowledge 任务与写作交互任务 **逻辑隔离或更低优先级**，避免拖死正文 AI。  
- **日配额**：配置项预留（如 `kb_daily_entry_ops`），**默认空/关闭 = 不限制**；MVP 不启用硬日封顶。  
- 人工 `POST .../batch/tags`（无 LLM）不适用上表 LLM 批量上限，可另设写库批量（如 100）。

##### 3.4.5 开放细节结论（按推荐）

| 细节 | 结论 |
|------|------|
| 父 Job vs 仅子任务 | **父 Job 聚合进度**；对外一个 `job_id` |
| 一致性是否整库 | **否**；≤10 或筛选前 10 |
| 硬日配额是否 MVP | **否**；仅预留配置，默认不限制 |

---

#### 3.5 「信任自动标」（开放问题 3，已冻结）

| 项 | 口径 |
|----|------|
| 默认 | **off**（`settings.knowledge.trust_auto_tag = false`） |
| 作用域 | **作者级**；作品级覆盖后置，MVP 不做 |
| off | Job / Worker 只产出 suggestions；**不**改条目已有 tags；须用户 apply 或详情「采用」 |
| on | 任务成功后可 **自动 apply 一次**，且仅 `tag_mode=merge_empty_only`（填空/无标签）；**禁止**因信任开关而 `replace` |
| 与人工 tags | 无论 on/off，**不覆盖**已有人工标签（与总决策一致） |
| 审计 | 自动写入：`knowledge_job_apply`，`target_id=job_id`、`actor_id=作者`、`detail.operator="system"`、`detail.trust_auto_tag=true`、`detail.applied_count` / `detail.applied_entry_ids` |
| 配置入口 | `GET/PUT /api/v1/knowledge/settings`（只读写本人）；文案避免「全权交给 AI」 |
| 回滚 | MVP 不强制「一键撤销自动标」；作者可手动改 tags |

```text
结构化成功 → kb.auto_tag Job（受限流）
  → result.suggestions 始终可用
  → trust_auto_tag ? 自动 apply(merge_empty_only) : 仅缓存/弱提示
```

> **状态（2026-12-22，D-6 前后端均已交付）**：作者级 `trust_auto_tag`（默认 **off**），只作用于 `kb.auto_tag` 的自动 apply；任务级 `tag_mode` 仍管合并方式（缺省 `merge_empty_only`）；D29 不变。实现：契约端点 `GET/PUT /api/v1/knowledge/settings`（`SessionGuard`，写 `CsrfGuard`，只读写本人），存储 `site_config.trust_auto_tag`（迁移 `1762800003400`，无记录读为 `false` 且不落库），`KnowledgeAgentJobExecutor` 在 `kb.auto_tag` 成功后读取并自动 apply（`fields=["tags"]`、`tag_mode=merge_empty_only`），失败不阻断 Job 并回写 `result.meta.auto_apply`。**前端（2026-12-22）**：`apps/web` 知识库管理中心「AI 库务任务」面板顶部新增「信任自动标」开关（默认 off；读写 `GET/PUT /api/v1/knowledge/settings`，带加载 / 保存 / 失败重试），任务详情按 `result.meta.auto_apply` 展示 applied 补齐条数或 failed 原因（failed 提供「人工应用标签」入口，`tag_mode=merge_empty_only`），已自动消费（`consume_action="accept"`）仍按只读展示、不重复弹 apply；未新开页面 / 路由。

**接口与字段（前端已接，2026-12-22）**

| 用途 | 接口 | 字段 |
| --- | --- | --- |
| 读设置 | `GET /api/v1/knowledge/settings` | 响应 `data.trust_auto_tag: boolean`（默认 `false`） |
| 写设置 | `PUT /api/v1/knowledge/settings` | 请求 `{ trust_auto_tag: boolean }`；需 `x-csrf-token`；响应同上；422 参数非法、401 未登录、403 CSRF 缺失 |
| 自动应用结果展示 | `GET /api/v1/knowledge/jobs/:jobId` | `result.meta.auto_apply?: { status: "applied" \| "failed", tag_mode, applied_count, entry_ids, error? }`；`consume_action="accept"` 表示已自动应用 |
| 入口建议 | 知识库设置 / 入库设置 | 开关文案「任务成功后自动应用标签建议（只补空标签，不覆盖已有）」+ 默认 off 说明 |

#### 3.6 Context HTTP 暴露（开放问题 4，已冻结）

| 项 | 口径 |
|----|------|
| HTTP | **保留** `POST /api/knowledge/context`，**允许前端调用**（预览 / 评测 / 调试） |
| 写作主路径 | **服务端编排内聚调用** ContextPort；**不依赖**前端先打 context |
| 前端默认 | 普通「生成」**不强制**预览请求；可选「预览本次知识上下文」再调 |
| 语义 | 与进程内调用 **同一实现、同一截断规则**（契约 §5.7.1） |
| 鉴权 | 登录作者；`work_id` 权限同库务 Job |
| 限流 | 作者级建议 ≤ **60 次/分钟**（宽于 Job 创建）；可短 TTL 缓存 |
| 预览与实注 | MVP **不强制**强一致；同实现降低漂移；后置可传 `context_hint` |
| 失败 | 预览失败不影响生成；生成侧 Context 失败仍 fail-open |

**不采用**：删除 HTTP 仅进程内；或强制每次生成前前端必须调用 context。

---

### 四、与子图 / 推荐 / 图谱的协作

```text
GenerationExtras（用户勾选）
       │
       ├─ extraFocusIds  ──► 子图种子（策略 E/B/C）
       ├─ extraEntryIds  ──► ContextPort 参考块（优先）
       └─ extraContextTags ► TagFilterSpec.contextTags（boost_only）

ContextPort
       ├─ SubgraphInjectFacade  →【关系/人设/硬禁止】
       └─ 条目召回              →【参考素材】【设定卡】

图谱 L0 变更（用户编辑或确认应用库务结果且含 character/relationships）
       └─ 缓存失效 → 下次 L1/注入见新 version
```

| 内容类型 | 进 Prompt 方式 |
|----------|----------------|
| character + relationships | 子图归一 + 注入块 |
| setting / location / rule / technique / … | 参考素材或设定卡 |
| 用户 extras | 优先保留，meta 标记 `source=extra` |

---

### 五、数据与接口要点

#### 5.1 任务 scope（D-11=A，2026-12-22 拍板）

- **不扩 `ai_tasks.scope` 枚举**：库务任务落独立 `knowledge_jobs` 表，用 `kind=kb.*` 命名空间与写作/剧情任务区分；`ai_tasks.scope` 保持现有 7 值（`chapter` / `plot` / `character` / `role_profile` / `workflow_run` / `character_map` / `editor`），**不新增迁移**。
- 列表过滤：库务任务按 `knowledge_jobs.kind LIKE 'kb.%'`（或 `kind` 枚举）筛；若后续需要统一任务中心，用只读聚合视图，不改基表与 `scope` 枚举。
- 消费字段与 M-Ed / M3a 一致处：库务结果「应用」走独立 apply API，不必复用正文 accept；但 **幂等与 ALREADY_CONSUMED 精神对齐**（同一 suggestion 不重复应用）。

#### 5.2 API 契约（已挂接口契约）

权威请求/响应/错误码见 **[接口契约 §5.7](../02-技术与架构/接口契约.md)**（v1.3）：

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/knowledge/context` | ContextPort |
| POST | `/api/knowledge/jobs` | 创建库务任务 |
| GET | `/api/knowledge/jobs/:id` | 状态与结果 |
| POST | `/api/knowledge/jobs/:id/apply` | 应用建议 |
| POST | `/api/knowledge/jobs/:id/dismiss` | 驳回 |
| 既有 | `PATCH /api/v1/ai-tools/:toolId` | `kb.*` 绑定 / 解绑（步 3 实现路径；早期写的 `POST /api/agents/tools/<tool_name>/switch` 在本仓库实为作品级开关，作者级绑定以本行为准） |

编排层也可内嵌调用 ContextPort，字段语义与 §5.7 一致即可。

#### 5.3 审计

- 工具绑定变更：复用 M2/M3b 审计  
- apply 落库：记 entryId、jobId、operator、变更字段摘要  

---

### 六、MVP 切片（全部排入，分交付）

| 切片 | 名称 | 交付物 | 依赖 |
|------|------|--------|------|
| **K-Agent-0** | 注册与配置 | `kb.type_detect` / `structure` / `auto_tag` 注册；Agent 管理「知识库」分组；绑定解析写入任务 | M3b |
| **K-Agent-1** | 只读上下文 | ContextPort v1；对接 GenerationExtras + 子图；写作任务可选附带 referenceBlocks | 子图 Facade、推荐 extras |
| **K-Agent-2** | 入库任务化 | `kb.*` 任务（`knowledge_jobs`）；structure + auto_tag Worker；确认入库 / 应用标签；SSE 进度 | M3a、自动打标流程 |
| **K-Agent-3** | 关联与一致性 | `link_suggest`、`consistency_check`；详情页建议列表；只读报告 | 条目关联模型、正文信号（可与编辑器 W2 合流） |

**建议实施顺序**：0 → 1 → 2 → 3。  
0 与 1 可并行前端骨架；2 替换/包裹现有同步打标与拆分提示词调用。

#### 6.1 各切片完成标准（摘要）

**K-Agent-0**

- [ ] 工具表存在至少 `kb.type_detect` / `kb.structure` / `kb.auto_tag` 且可绑定 Agent  
- [ ] 更换工具默认 Agent 后，新 Job 的 `agent_id` 与模型配置随之变化  
- [ ] 单次 Job 传 `agent_id` 可覆写默认绑定（权限内）  
- [ ] 无绑定或外置通道失败时回落系统内置兜底 Agent，任务仍可创建  
- [ ] 停用工具后发起对应 job 返回 409 `TOOL_DISABLED`  
- [ ] 审计可查绑定变更 

**K-Agent-1**

- [ ] 给定 extras，context 结果含对应 entry 且 meta.entryIds 可追溯  
- [ ] 子图失败时 reference 仍可返回（部分成功）  
- [ ] 超预算截断不删除用户 extra 中 pin/焦点角色关系硬块  
- [ ] 写作主路径在 Port 超时后仍能生成（空知识上下文）  

**K-Agent-2**

- [ ] 入库可走异步 job + 进度；完成后待审或一键确认写入 structured/tags  
- [ ] 失败条目可重试；原文不丢  
- [ ] 与知识库自动打标 JSON Schema / 规则合并行为一致  

**K-Agent-3**

- [ ] 关联建议不自动建边，须 apply  
- [ ] 一致性报告含 entryId/章节定位（能定位到的）与级别  

#### 6.2 实现状态（2026-12-20 · 步 4）

| 项 | 落点 | 说明 |
| --- | --- | --- |
| 执行链路 | `knowledge-agent-job.executor.ts` + `knowledge-job.worker.ts` | `kb.*` 创建即投递 `knowledge-jobs`；Worker 按 kind 分派，产出 §5.7.4 `result`，不直写 L0 |
| 重试/幂等 | `jobs.processor.ts#releaseForRetry` | 有界重试 3 次（BullMQ 指数退避）；同 job 重复投递按状态短路；失败落 `error` + `failed` |
| apply/dismiss | `knowledge-agent-job.consume.service.ts` + `POST /jobs/:jobId/apply|dismiss` | 行锁 + 已消费短路；`consumed_at` / `consume_action`；tags 默认 `merge_empty_only`；links 只在 apply 建边 |
| K-Agent-2 完成标准 | 上述 | 异步 Job + 进度；完成后待审或 apply 写 structured/tags；失败可重试且原文不丢 |
| K-Agent-3 完成标准 | 上述 | 关联建议仅在 apply 建边；一致性报告含 `level` 与 `entry_id`（知识条目无章节定位，`chapter_id` 省略） |
| D29 | 执行前复核 | 角色 Agent 不执行；回落系统兜底并回写任务 `agent_id` |
| 边界 | 不新增运行态开关 | 信任自动标默认 off；D-6（2026-12-22）已补作者级开关与 `kb.auto_tag` 自动 apply（本步之外增量，见 §3.5）；**步 4 前端已交付（2026-12-20）**：`apps/web` 知识库管理中心「库务任务」面板承接创建 / 进度 / 结果 / apply / dismiss，未新开独立页面与路由；**D-6 前端已交付（2026-12-22）**：面板顶部「信任自动标」开关（默认 off，设置读写 + 失败重试）与 `result.meta.auto_apply` 状态展示（failed 提供人工 apply 入口） |

---

### 七、产品决策表（冻结建议）

| 决策点 | 结论 |
|--------|------|
| 是否另起 Agent 运行时 | **否**，复用 M3a/M3b |
| 角色 Agent 写知识库 | **禁止直写**；改档案/关系走用户编辑或提案 apply |
| Context 默认 scope | **work_then_global**（有 workId 时） |
| 自动打标覆盖人工 tags | **默认不覆盖**；仅填空或 suggested 区 |
| 确认入库 | 视为对 structure+tag 的授权写 |
| **库务模型（开放问题 1）** | **已冻结：支持可换模型**；解析序见 §3.3；未配置/通道失败 → 系统内置兜底 Agent |
| **批量上限与限流（开放问题 2）** | **已冻结**；见 **§3.4**；契约 §5.7.2 |
| **信任自动标（开放问题 3）** | **已冻结：默认 off**；on 仅自动 merge_empty_only；见 §3.5 |
| **Context HTTP（开放问题 4）** | **已冻结：保留并对前端可用**；写作主路径服务端自调；见 §3.6 |
| 与 F11 多平台 | K-Agent-0～2 **允许**绑外置 Agent（若 M3b 通道可用）；失败回落内置兜底 |
| Prompt 中角色 vs 设定 | 角色走子图块；设定走参考/设定卡；预算统一裁 |

开放项：无（库务挂载相关开放问题 1～4 均已冻结）。

#### 7.1 裁决（2026-12-20）：D29 口径调整

| 项 | 内容 |
| --- | --- |
| 生效日期 | **2026-12-20**（基线 main `a434e1e`）；本裁决为口径裁决，不改变本文其它结论 |
| 裁决结论 | M3c-3 D29 的口径改为：**只约束「角色 Agent 无知识库写权限」**，**不约束「作者配置的库务工具」**。据此本文 §3.3 配置挂载与 §六 K-Agent-0 的 `kb.type_detect` / `kb.structure` / `kb.auto_tag` 工具注册、工具绑定 Agent 与 `agent_id` 覆写成立，并与 [接口契约 §5.7](../02-技术与架构/接口契约.md) 已冻结的 context / jobs / apply / dismiss 契约对齐 |
| 裁决理由 | ① **目标与手段分离**：D29 要守的是「角色 Agent 不得新增、修改、删除素材」（F1 §2.2-3），该目标已由 `SessionGuard` + `CsrfGuard` + `owner_id` / `work_id + author_id` 归属校验独立成立，不必再以「不注册任何知识库 Agent 工具」作为手段；② **与既有能力冲突**：工具↔Agent 绑定是 M3b 既有能力（`ai_tools.agent_id`，[agent-config-base 迁移](../../apps/api/src/database/migrations/1760200000000-agent-config-base.ts)），用「工具缺失」兜权限会把作者配置库务模型的正常路径一并封死；③ **契约互斥须择一**：接口契约 §5.7 已冻结 context / jobs 契约与「工具绑 Agent / Job 覆写 `agent_id` / 系统兜底」决策表行，与 D29 旧表述互斥，必须择一，本次择契约 |
| 边界（均不变） | ① **角色 Agent 仍不可写库**：知识库工具只能绑作者配置的 `tool_agent`，`role_agent`（含 `character_id` 身份）不绑定任何知识库工具；② 全部写操作仍要求人工会话 + CSRF（`CsrfGuard`），Job 的确认入库 / 应用标签仍为作者显式操作；③ 自动标仍默认 **off**、on 时仅 `merge_empty_only`（§3.5）；④ 角色域不读取知识库、知识库不写角色表（D28）不变 |
| 效力范围 | 本文 §3.3、§六 K-Agent-0 完成标准按本裁决生效；[M3c-3/02-技术方案](../04-功能交付档案/M3c-3-知识库/02-技术方案.md) 的 D29 表述同步修订（保留原文历史行）；接口契约 §5.7 增加状态标注，**端点与字段不变** |

---

### 八、风险与缓解

| 风险 | 缓解 |
|------|------|
| 双重真相（prompt 私写 vs Port） | 写作编排强制经 ContextPort 或 Facade，禁止工具内拼库 |
| 库务写爆 L0 | apply 幂等 + 默认不覆盖人工 tags + 审计 |
| 上下文重复（人设既在子图又在参考） | character 已在子图节点中则 reference 去重 |
| 与旧模块拆分「禁止 import」字面冲突 | 运行时依赖 **契约/端口**，知识模块与 writing 模块仍不互相 import 实现类；编排在 app 层或 `knowledge-context` 应用服务 |

---

### 九、文档与索引回写

| 文档 | 回写内容 |
|------|----------|
| 知识库体系整合优化总览 | 决策表增加 Agent 挂载行；主线「用」指向本文 |
| 知识库与角色图谱文档索引 | §2.x 增加本文；阅读路径补充 |
| 接口契约 | **已补** §5.7（v1.3）：context / jobs / apply / dismiss / `kb.*`；2026-12-20 增「契约已冻结、实现未开工」状态标注；2026-12-22 按 D-11=A 回写「不扩 `ai_tasks.scope`」实现注记 |
| M3c-3 技术方案 | 2026-12-20 按 §7.1 裁决修订 D29 表述（保留原文历史行，标注「2026-12-20 口径调整」） |
| M3b / M3c-3 档案 | 任务规划可挂 K-Agent 切片引用（可选） |

---

### 十、推荐阅读顺序

1. 本文 §二～§四  
2. 多 Agent 图谱共享（L0/L1/L2 只读原则）  
3. 子图归一逻辑梳理 + 自动化构建流程  
4. 推荐加入生成与子图注入对接  
5. 知识库自动打标流程与接口  
6. M3b 需求澄清（工具绑定模型）

---



### 附、2026-12-27 导航补记

| 文档 | 用途 |
| --- | --- |
| [库务 API 速查](./知识库-库务API速查.md) | §5.7 路径 / `kb.*` / 子码一人读页 |
| [知识库 P1 体验文案与错误提示](./知识库P1体验文案与错误提示.md) | 信任标文案 · 子码用户提示 |
| [卷 A · §十三 默认关清单](./知识库体系整合优化总览.md) | 交付≠默认开启（推荐、注入、信任自动标等） |
| [知识库-卷册门户](./知识库-卷册门户.md) | A–H 必读序 |

*v1.0 将三种语义与 K-Agent-0～3 一次定齐；实现按切片交付，规则冲突以本文决策表与图谱/子图专项为准。*
