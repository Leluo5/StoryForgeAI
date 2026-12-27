# 知识库 · 库务 API 速查

> 版本：v1.0 · 状态：速查（2026-12-27）  
> 真源：[接口契约](../02-技术与架构/接口契约.md) **§5.7** 与 `packages/contracts`；产品边界见 [卷 G](./知识库-卷G-挂载Agent与库务.md)。  
> 本文只做人读索引，**不**替代契约字段表。路径以现网 `/api/v1` 为准（文中部分历史写法省略 `v1`）。

---

## 1. 双端口一览

| 端口 | 用途 | 是否写 L0 |
| --- | --- | --- |
| **ContextPort** | 写作/生成只读供料 | 否 |
| **Knowledge Job（库务）** | 拆分 / 打标 / 关联等异步任务 | 仅经 **apply**（或信任自动标的受限自动 apply） |

库务任务落独立表 `knowledge_jobs`，`kind = kb.*`；**不**占用 `ai_tasks.scope = knowledge`。

---

## 2. Context（读）

| 方法 / 路径 | 说明 |
| --- | --- |
| `POST /api/v1/knowledge/context` | 解析知识上下文（HTTP 可选；**写作主路径服务端自调**） |

- 有 `workId` 时范围口径：**work_then_global**（自有 ∪ 私有 ∪ 引用）  
- 作者级限流：`KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE`（默认 30；`0` 关闭）；超限 429 + `KNOWLEDGE_CONTEXT_RATE_LIMITED`  

---

## 3. 库务 Job（写意图）

| 方法 / 路径 | 说明 |
| --- | --- |
| `POST /api/v1/knowledge/jobs` | 创建任务（选 `kind`、范围、可选 `agent_id`） |
| `GET /api/v1/knowledge/jobs/:jobId` | 任务详情 / 进度视图 |
| `GET /api/v1/knowledge/jobs` | 列表（可选 `entry_id` / kind 等过滤） |
| `GET /api/v1/knowledge/jobs/:jobId/events` | **SSE** 进度（`event` / `id` / `data` 帧格式见契约 v1.3.9） |
| `POST /api/v1/knowledge/jobs/:jobId/apply` | 确认落库（按字段 / `tag_mode`） |
| `POST /api/v1/knowledge/jobs/:jobId/dismiss` | 驳回；已消费不可再 apply |

### 3.1 `kb.*` kind（工具）

| kind | 用途 |
| --- | --- |
| `kb.type_detect` | 类型识别 |
| `kb.structure` | 结构化抽取 |
| `kb.auto_tag` | 自动打标建议 |
| `kb.link_suggest` | 关联建议 |
| `kb.consistency_check` | 一致性检查 |

创建后入队 `knowledge-jobs`，Worker 执行；默认 **不直写** 条目，待 apply。

### 3.2 限流与冲突（摘要）

| 情况 | 子码 / 行为 |
| --- | --- |
| 批量超过 kind 上限 | `BATCH_LIMIT_EXCEEDED` |
| 作者速率 / 并发超限 | `RATE_LIMITED` |
| 同条目同 kind 进行中 | `JOB_IN_FLIGHT` |
| 角色身份 Agent 绑库务工具 | `AGENT_NOT_BINDABLE` |
| 结果不可 apply / 已消费 | `KNOWLEDGE_JOB_NOT_APPLICABLE` / `ALREADY_CONSUMED` |
| 字段不合法 | `KNOWLEDGE_JOB_INVALID_FIELDS` |

分 kind 批量上限与作者 running 上限见契约 §5.7.2 / 卷 G（如 50/50/20/20/10 量级与 running≤3 等，**以契约表为准**）。

---

## 4. 信任自动标（作者设置）

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET /api/v1/knowledge/settings` | 读 `trust_auto_tag` |
| `PUT /api/v1/knowledge/settings` | 写 `trust_auto_tag`（CSRF） |

- **默认 off**  
- **on** 时：仅 `kb.auto_tag` 成功后自动 apply 一次，且 `tag_mode = merge_empty_only`（不覆盖已有人工标签）

---

## 5. 工具绑定（配置挂载）

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET /api/v1/ai-tools?group=knowledge` | 列出知识库工具分组 |
| `PATCH /api/v1/ai-tools/:toolId` | 绑定 / 解绑执行 Agent（作者级） |
| `GET /api/v1/ai-agents?knowledge_tool_bindable=...` | 可绑库务的 Agent 列表 |

解析序（模型）：请求 `agent_id` → 工具默认绑定 → 系统内置兜底。

---

## 6. 常与库务一起用的条目 / 引用 API（非 Job）

| 方法 / 路径 | 说明 |
| --- | --- |
| `GET /api/v1/knowledge` | 列表（scope 分区） |
| `POST /api/v1/knowledge` | 创建条目 |
| `DELETE /api/v1/knowledge/:id` | 删除（注意作品内两级删除产品规则） |
| `POST /api/v1/works/:workId/knowledge-refs` | 收录引用（幂等） |
| `DELETE /api/v1/works/:workId/knowledge-refs/:entryId` | 取消引用（不删全局正文） |
| `POST /api/v1/knowledge/:id/tags` | 标签增量 |
| `POST /api/v1/knowledge/batch/tags` | 批量标签 |
| `POST /api/v1/knowledge/:id/tags/suggest` | 建议（默认不写库） |

推荐面板：`POST /api/v1/works/:workId/recommend`（受 `RECOMMENDATION_V1` 门禁）。

---

## 7. 前端入口（实现注记）

- 知识库管理中心「库务任务」面板：创建 / SSE 进度 / 按 kind 渲染 result / apply / dismiss  
- 不新开独立路由；与方案 C 管理页同域  

---

## 8. 相关文档

| 文档 | 用途 |
| --- | --- |
| [卷 G · 挂载 Agent 与库务](./知识库-卷G-挂载Agent与库务.md) | 产品与限流、D29 |
| [ContextPort 服务端自调机制](./ContextPort服务端自调机制.md) | 写作主路径供料 |
| [卷 A · §十三 默认关清单](./知识库体系整合优化总览.md) | 交付≠默认开启 |
| [接口契约 §5.7](../02-技术与架构/接口契约.md) | 字段与错误码全文 |
| [知识库 P0 预发核对清单](../07-上线与运维/知识库P0预发核对清单-2026-12-27.md) | 放量序 · D19 · Context 限流 |
| [知识库 P1 体验文案与错误提示](./知识库P1体验文案与错误提示.md) | 子码中文提示 · 信任标文案 |

---

*速查维护：契约 §5.7 变更时同步本页路径表；细节冲突以契约与 contracts 为准。*
