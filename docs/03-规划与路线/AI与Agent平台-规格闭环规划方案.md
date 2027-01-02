# AI 与 Agent 平台规格闭环规划方案

> 版本：v1.15 · 状态：验收批次 B 已完成（2026-12-27，TB.1–TB.3 全部完成），验收批次 A / C 待执行（D-1 至 D-10 已全部拍板，2026-12-25；T0.3 / T0.4 已于 2027-01-02 完成，见 §四 回执；F-12 的模型选择与执行接入已转交[模型配置中心](./模型配置中心/README.md)，Agent 模型参数透传由本方案 D-3=A 承接；对话式 Agent 运行时另见[Agent 任务浮窗](./Agent任务浮窗/README.md)；v1.15（2027-01-02）：预发 / 双实例类验收前置挂起裁决——§4.8 批次 A 与 §4.10 TC.3 标注暂缓（①预发 / 真机与②双实例前置挂起、待重启后复排；TC.1 配额类不受影响），零代码；v1.14（2027-01-02）：ArkClaw 通路关闭裁决——TA.2 ArkClaw 问答暂缓（§4.8 / §八 标注），关闭态由既有 `ARKCLAW` service-only 运行态开关默认关承载（404 `ARKCLAW_DISABLED` / 无外部调用 / 无入口零请求，e2e `m3a-ai-capability-off` 已断言），零代码；v1.13（2027-01-02）：T0.3 / T0.4 收口——06 域复跑清单并入[复跑环境与命令清单](../07-上线与运维/复跑环境与命令清单.md)，凭据模板见[外部平台凭据清单模板](../07-上线与运维/外部平台凭据清单模板.md)；v1.12（2026-12-30）：§二 F 表状态列按 §四 任务回执同步，F-12 补 T1.4 完成口径，变更记录补 v1.7 / v1.11 两行）
> 类型：规划与路线
> 适用范围：AI 任务基座与队列、模型接入与模型管理、Agent 管理（版本 / 生命周期 / 分组 / provision）、工具注册与绑定、工作流管理与运行、Flowise / FastGPT / n8n / Coze 多平台协同、ArkClaw 集成、站点配置凭据、域内开关与灰度归属、真实模型与外部平台验收
> 基线：`main` @ `b3bf308`（2026-12-24，PR #170 合并后）；评估文档 [06-AI与Agent平台](./功能域评估/06-AI与Agent平台.md) 的 `59bbb23` 已落后，本方案不沿用其行号，仅作对比说明
> 维护：03-规划与路线｜关联：[AI 与 Agent 平台（评估）](./功能域评估/06-AI与Agent平台.md)、[功能域评估总览](./功能域评估/README.md)、[AI 模型接入](../02-技术与架构/AI模型接入.md)、[总体架构方案](../02-技术与架构/总体架构方案.md)、[灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md)、[默认关能力发布说明](../07-上线与运维/默认关能力发布说明-2026-12-23.md)、[环境与依赖部署手册](../07-上线与运维/环境与依赖部署手册.md)、[回归宣称与证据口径](../08-工作流规范/回归宣称与证据口径.md)、[模型配置中心](./模型配置中心/README.md)、[Agent 任务浮窗](./Agent任务浮窗/README.md)、[文档中心](../README.md)

## 一、目标与衡量指标

### 1.1 目标

06 域评估结论为「有条件通过」，登记的 4 类风险与 2 条验证缺口目前只有风险描述与建议动作，没有批次、出口判据与决策记录。本轮按 `b3bf308` 逐条复核后确认：AI 任务基座、队列与 SSE、模型目录 CRUD、Agent 配置/版本/生命周期/分组/provision、工具注册与绑定、工作流 CRUD 与运行、协同通道与 ArkClaw 在**后端与契约侧均已齐备**；真正的缺口集中在五处——**一批后端能力前端零入口**、**域内没有任何运行态/能力开关载体与灰度归属**、**凭据明文入库且可回读**、**模型选型与实际生成链路脱节**、**真实模型与外部平台未在真实凭据下联调**。本方案据此把缺口转成可执行任务，不改写 AI 任务状态机（queued → running → succeeded/failed/cancelled）、不重构队列与修订集映射、不改写 `docs/04`、`docs/05`。

1. 凭据可控：站点设置接口不再回读完整密钥，明文入库保留为用户已决风险但补齐运维与日志约束，外部平台与 AI 变量全部进 `.env.example` 与部署手册。
2. 能力可关：06 域每个会产生真实模型调用或外部平台调用的能力都有唯一服务端开关键与灰度批次，关闭态端点拒绝、前端入口不渲染、零请求。
3. 已交付可达：Agent 版本/归档/恢复/分组、provision/角色进度/工具开关、工作流运行与运行状态三组后端能力各有最小前端入口（按 D-5、D-9）。
4. 运行可传参：工作流运行支持运行参数与客户端幂等键，重复点击不产生多次上游调用。
5. 成本可计量：AI 任务记录 token 用量，单作者日调用上限可配且超限返回 429，为灰度批次 4 的「成本护栏」提供前提。
6. 数据有保留：`ai_task_events` 有保留期与清理任务，不再无界增长。
7. 部署口径明确：SSE 事件总线外置到 Redis Pub/Sub（D-8=A），多实例下推送成立；断连仍以 `since` 补取兜底，口径写进部署手册而非口头约定。
8. 验收可宣称：真实模型与外部平台各完成一次真实凭据冒烟；06 域 API e2e 与四条页面主路径在 CI 与浏览器上复跑。

明确不做的部分：Agent 编排引擎重写（多步 ReAct / 规划器）、工作流可视化编排画布、Workflow 多平台适配器的实现（若 D-1 选扩展，只做契约与适配层设计，不落实现）、`ai_models` 目录驱动的多 Provider 路由重构（模型选择与执行接入另见[模型配置中心](./模型配置中心/README.md)，本方案不重复排期）、外部平台凭据加密存储（若 D-2 选 B 则单列，不并入批次 1）、Coze / Flowise / FastGPT / n8n 的自建替代、多租户与 RBAC。

### 1.2 衡量指标

指标以批次出口判据的形式落到 §四，验收方式一律为可复跑命令、真实凭据回执或 CI 运行记录。

| 编号 | 衡量指标 | 目标值 | 验证方式 |
| --- | --- | --- | --- |
| G-1 | 凭据回读 | `GET /api/v1/site-config` 响应零密钥字段（`api_key` / `pat` / `token` 只回布尔已配位） | 契约用例 + API 断言 |
| G-2 | 能力开关 | 06 域 4 个能力键 100% 有唯一灰度批次与关闭态证据 | 灰度台账与代码键名逐字比对 |
| G-3 | 已交付可达 | Agent 生命周期、provision、工作流运行各 1 条主路径可在浏览器完成 | 组件测试 + 浏览器 E2E |
| G-4 | 运行参数 | 运行请求体参数透传到上游；同幂等键重复提交只产生 1 次上游调用 | 契约用例 + API e2e |
| G-5 | 成本护栏 | 任务记录 `prompt_tokens` / `completion_tokens`；超日上限 100% 返回 429 | 迁移 + API 测试 |
| G-6 | 数据保留 | `ai_task_events` 保留期可配，清理任务有幂等用例 | 后端用例 + 迁移 |
| G-7 | 真实联调 | 真实模型 1 条链路 + Flowise / FastGPT / n8n 各 1 次冒烟，回执含 provider 与耗时 | 预发环境留档 |
| G-8 | 回归可宣称 | 06 域 11 个 API e2e + 1 个浏览器 spec 在对应 commit 上全绿 | CI 运行记录；已改判：验收批次 B 达成（2026-12-27，TB.1–TB.3 完成，回执见 §4.9 达成记录） |

## 二、现状基线与问题

### 2.1 基线核对说明

评估文档基线为 `main` @ `59bbb23`，已落后较多；本轮基线定为 `main` @ `b3bf308`（2026-12-24，合入 PR #170）。以下行号均以 `b3bf308` 解析，未沿用评估基线行号。本轮按任务要求只出规划，未复跑依赖 PostgreSQL `5433`、Redis `6380` 的 API 测试、API e2e、浏览器 E2E 与真实模型用例。

静态基线（本轮实测文件计数，不含运行时用例数）：契约测试 49 个文件（06 域 6 个：`ai-task`、`agent-config`、`workflow`、`collab`、`arkclaw`、`site-config`）；Web 单测 303 个文件（06 域 14 个：`agent/` 9、`collab/` 5）；API 单测 251 个文件（06 域 39 个：`ai/` 10、`agent/` 6、`collab/` 18 含 `channel/` 与 `retrieval/`、`workflow` 2、`model` 1、`arkclaw` 1、`site-config` 1）；API e2e 87 个（06 域 11 个：`ai-task`、`ai-task-consumption-migration`、`agent-config`、`agent-mgmt`、`model`、`workflow`、`collab-writeback`、`arkclaw`、`site-config`、`knowledge-agent-jobs`、`knowledge-agent-job-execution`）；浏览器 spec 29 个（06 域 1 个：`m3a-ai-creation`）；迁移 86 条。评估文档的用例数回执沿用评估时点，差异只说明基线已前进，不改变缺口判定。

已复核的既有交付（本方案直接引用、不重复立项）：AI 任务六端点与 SSE 补取、幂等与 409 状态机（[ai-task.controller.ts:43](../../apps/api/src/ai/ai-task.controller.ts#L43-L137)）、BullMQ 3 次指数退避（[ai-task.queue.ts:19](../../apps/api/src/ai/ai-task.queue.ts#L19-L28)）、并发上限默认 8（[ai-task.processor.ts:271](../../apps/api/src/ai/ai-task.processor.ts#L271-L280)）、协同校验链五步（[collab-task.service.ts:52](../../apps/api/src/collab/collab-task.service.ts#L52-L98)）、可撤销字段写回（[collab-revert.service.ts:1](../../apps/api/src/collab/collab-revert.service.ts#L1-L20)）、ArkClaw 未配置 503（[arkclaw.service.ts:28](../../apps/api/src/arkclaw/arkclaw.service.ts#L28)）。

### 2.2 缺口条目表

F 条目为本方案的最小收口单元，一项只对应一个可验证的改动或回执。状态按本轮代码核对结果给出，不采信评估文档的「已交付」表述。

| 编号 | 条目 | 当前状态 | 证据（文件与行号） | 类型 | 影响 |
| --- | --- | --- | --- | --- | --- |
| F-01 | 真实模型与 Flowise / FastGPT / n8n / Coze / ArkClaw 未在真实凭据下联调 | 待验收 | [real-ai-model.provider.ts:184](../../apps/api/src/ai/real-ai-model.provider.ts#L184-L194)、[collab-readiness.service.ts:52](../../apps/api/src/collab/collab-readiness.service.ts#L52-L80)、[arkclaw.service.ts:27](../../apps/api/src/arkclaw/arkclaw.service.ts#L27-L57)、[openai-chat.client.ts:231](../../apps/api/src/ai/openai-chat.client.ts#L231-L244) | 验收 | `NODE_ENV=test` 固定 Mock，凭据缺失一律回退 Mock 并只 `warn`；就绪接口只回布尔值，真实连通性、限流、超时与失败率无样本 |
| F-02 | 工作流平台枚举只有 `coze`，页面标签也只映射 Coze | 已落地（批次 4 T4.1–T4.3，D-1=B：`workflowPlatformSchema` 扩 coze / flowise / n8n、`WorkflowPlatformAdapter` 接口与注册表、三家适配器；Flowise / n8n 真实联通待验收 A） | [workflow.ts:20](../../packages/contracts/src/workflow.ts#L20)、[workflow.ts:5](../../packages/contracts/src/workflow.ts#L5-L10)、[workflows-page.tsx:16](../../apps/web/src/agent/workflows-page.tsx#L16)、[workflow-run.handler.ts:21](../../apps/api/src/collab/workflow-run.handler.ts#L21-L21) | 契约/后端 | 契约注释宣称「对齐 F12 概念但精简」，实际只有单值枚举；若产品期望 Flowise / n8n 工作流，需先改契约、再加通道适配器与运行路由，当前无迁移路径 |
| F-03 | 站点配置凭据明文入库且**接口完整回读** | 已落地（批次 1 T1.1 响应脱敏 PR #188 + T1.2 AES-256-GCM 加密存储与存量回填 PR #189） | [site-config.ts:4](../../packages/contracts/src/site-config.ts#L4-L5)、[site-config.ts:56](../../packages/contracts/src/site-config.ts#L56-L65)、[site-config.service.ts:13](../../apps/api/src/site-config/site-config.service.ts#L13-L26)、[admin-page.tsx:52](../../apps/web/src/agent/admin-page.tsx#L52-L60) | 契约/后端/前端 | 评估只登记「明文入库」，本轮核实到更硬的点：`GET /site-config` 把 `llm_config.api_key`、`platform_credentials.*.pat/token/api_key` 原样返回并回填到页面输入框，网络层、浏览器缓存、抓包与录屏都可读到长期凭证 |
| F-04 | Agent / 工具权限边界缺系统性验证（角色 Agent 禁绑知识库工具、停用工具 409、跨作者隔离） | 已落地（批次 2 T2.4 跨作者隔离矩阵 e2e `06-cross-author-isolation.e2e-spec.ts`，D-9=B） | [knowledge-bindable.ts:6](../../apps/api/src/agent/knowledge-bindable.ts#L6-L18)、[agent.service.ts:319](../../apps/api/src/agent/agent.service.ts#L319-L359)、[agent.service.test.ts:436](../../apps/api/src/agent/agent.service.test.ts#L436-L443) | 后端/测试 | 规则已实现且有单测，但没有覆盖「多作者 + 停用工具 + 角色 Agent」组合的 API e2e；部署边界若从单作者内网改公网（01 域 D-1=B），隔离缺口会直接暴露 |
| F-05 | 06 域 11 个 API e2e 未在本轮复跑 | 已落地 | `apps/api/test/ai-task.e2e-spec.ts`、`agent-mgmt.e2e-spec.ts`、`workflow.e2e-spec.ts`、`collab-writeback.e2e-spec.ts`、`arkclaw.e2e-spec.ts` 等 11 个 | 验收 | 验收批次 B TB.1 在 PostgreSQL 5433 + Redis 6380 复跑 11/11 文件全绿（97 tests，0 失败 0 跳过，282.76s）；arkclaw 两处批次 2 测试未同步缺陷已修复（a387f03），回执见 §4.9 达成记录 |
| F-06 | 06 域没有任何运行态/能力开关载体，AI 任务端点无服务端门禁 | 已落地（批次 2 T2.1 四个默认关能力键 `AI_GENERATION` / `COLLAB_AGENT` / `AI_WORKFLOW_RUN` / `ARKCLAW` + T2.2 关闭态与半边收口） | [runtime-flags.ts:97](../../packages/contracts/src/runtime-flags.ts#L97-L182)、[feature-flags.ts:110](../../apps/web/src/editor/feature-flags.ts#L110)、[runtime-flags.ts:151](../../packages/contracts/src/runtime-flags.ts#L151)、[ai-task.controller.ts:53](../../apps/api/src/ai/ai-task.controller.ts#L53-L137) | 配置/后端 | `editor.aiMenu` 是 web-only（默认关）且只挡前端入口；直接调 `POST /works/:workId/chapters/:chapterId/ai-tasks` 仍会真实调用模型并写库。Agent / 模型 / 工作流 / ArkClaw 四页路由无条件挂载（[app.tsx:129](../../apps/web/src/app.tsx#L129-L139)），关闭手段只有改 env 或下线版本 |
| F-07 | 06 域能力在灰度放量计划中无任何批次归属 | 已落地（批次 2 T2.3：灰度放量计划追加「AI 与 Agent 平台能力键归属」小节） | [灰度放量计划:104](../07-上线与运维/灰度放量计划-2026-12-20.md#L104-L113)、[灰度放量计划:185](../07-上线与运维/灰度放量计划-2026-12-20.md#L185-L199) | 文档/配置 | 批次 4 只列 `editor.aiMenu` 等前端键与角色/剧情键；Agent 管理、工具绑定、工作流运行、协同任务、ArkClaw、模型目录均未出现在五批与「暂不放量」清单，等于「无归属即可随时上线、出事无批次可回滚」 |
| F-08 | Agent 版本 / 归档 / 恢复 / 分组：后端齐备，前端零入口 | 已落地（批次 3 T3.1） | [agent-lifecycle.controller.ts:33](../../apps/api/src/agent/agent-lifecycle.controller.ts#L33-L81)、[agent-group.controller.ts:58](../../apps/api/src/agent/agent-group.controller.ts#L58-L141)、[agent-client.ts:57](../../apps/web/src/agent/agent-client.ts#L57-L67) | 前端 | 9 个端点（archive / restore / versions / rollback / 分组树 / 覆盖 / 手动分组 / 设分组）无任何前端调用；作者只能新增与就地编辑，改坏配置无法回滚，Agent 多了无法分组 |
| F-09 | Agent provision / 角色流程进度 / 工具开关：后端齐备，前端零调用 | 已落地（批次 3 T3.2：`agent-workbench-panel.tsx`，门控 `COLLAB_AGENT`） | [agent-provision.controller.ts:47](../../apps/api/src/agent/agent-provision.controller.ts#L47-L130) | 前端 | 6 个端点（provision、bind-roles、reset-default、progress 读/重置、工具开关）在全仓 Web 侧零引用；角色化 Agent 初始化与流程推进只能靠接口手工调 |
| F-10 | 工作流运行与运行状态无前端入口 | 已落地（批次 3 T3.3，门控 `AI_WORKFLOW_RUN`） | [workflow.controller.ts:173](../../apps/api/src/workflow/workflow.controller.ts#L173-L189)、[workflow-run.service.ts:22](../../apps/api/src/workflow/workflow-run.service.ts#L22-L39) | 前端 | 后端 202 入队 + 状态查询已就绪，`workflows-page.tsx` 无「运行」按钮、无运行状态视图，作者无法发起也无法看结果 |
| F-11 | 工作流运行不可传参，且幂等键用时间戳 | 已落地（批次 4 T4.1 运行契约 `parameters` + T4.4 幂等键） | [ai-task.service.ts:493](../../apps/api/src/ai/ai-task.service.ts#L493-L497)、[workflow-run.handler.ts:33](../../apps/api/src/collab/workflow-run.handler.ts#L33-L42)、[workflow-run.service.ts:36](../../apps/api/src/workflow/workflow-run.service.ts#L36) | 契约/后端 | 任务 `input_summary` 只落 `workflow_id / platform / platform_config`，处理器读到的 `parameters` 恒为空；幂等键 `workflow-run:{id}:{Date.now()}` 每次提交都唯一，重复点击 = 多次真实上游调用与多次计费 |
| F-12 | 模型选型与实际生成链路脱节 | 已转交（模型配置中心）；参数透传 T1.4 已完成（2026-12-26，PR #194） | [model.service.ts:93](../../apps/api/src/model/model.service.ts#L93-L118)、[model.entity.ts:7](../../apps/api/src/database/model.entity.ts#L7-L32)、[agent-config.ts:33](../../packages/contracts/src/agent-config.ts#L33-L48)、[real-ai-model.provider.ts:124](../../apps/api/src/ai/real-ai-model.provider.ts#L124-L134)、[site-config.service.ts:23](../../apps/api/src/site-config/site-config.service.ts#L23) | 契约/后端 | `ai_models` 全仓只有自身 CRUD 消费；Agent 的 `model_id` 是自由字符串（默认 `'mock-default'`），`model_config.temperature` 不生效——真实 Provider 把 `temperature` 写死 0.7；`site_config.llm_config` 只写不读（全仓无消费方）。作者在设置页与模型页配的模型不影响任何一次生成 |
| F-13 | 无成本与用量护栏：不记 token、无单作者日上限、无按作者限流 | 已落地（批次 5 T5.1 usage 记账 + T5.2 日上限与按作者并发，D-6=A） | [openai-chat.client.ts:185](../../apps/api/src/ai/openai-chat.client.ts#L185-L201)、[ai-task.entity.ts:22](../../apps/api/src/database/ai-task.entity.ts#L22-L41)、[ai-task.processor.ts:276](../../apps/api/src/ai/ai-task.processor.ts#L276-L280) | 后端/迁移 | 响应只取 `choices[0].message.content`，`usage` 直接丢弃；`ai_tasks` 无 usage / cost 列；并发是进程级全局 8，与作者无关。灰度计划批次 4 前置「成本护栏：单作者日调用上限」当前无落点 |
| F-14 | `ai_task_events` 与历史任务无保留期与清理任务 | 已落地（批次 5 T5.3 `AiTaskRetentionService`，D-7=A） | [ai-task-event.entity.ts:1](../../apps/api/src/database/ai-task-event.entity.ts#L1-L30)、[ai-task.sse.ts:56](../../apps/api/src/ai/ai-task.sse.ts#L56-L65) | 后端 | 事件按 SSE 补取需求 append-only 写入，全仓无 TTL / 清理任务 / 归档策略；单任务多候选与长任务会线性推高表体积，无容量口径 |
| F-15 | SSE 事件总线为进程内 EventEmitter，多实例部署不可用 | 已落地（批次 6 T6.1–T6.3：`AiTaskEventBus` 外置 Redis Pub/Sub；双实例演练待验收 C，按 §5.1 X-1 不宣称「已支持多实例部署」） | [ai-task.sse.ts:12](../../apps/api/src/ai/ai-task.sse.ts#L12-L19)、[灰度放量计划:196](../07-上线与运维/灰度放量计划-2026-12-20.md#L196) | 后端/文档 | 任务在 A 实例消费、SSE 连到 B 实例时收不到推送，只能靠断线重连 + `since` 补取兜底；灰度计划已把「B-4 SSE 事件总线外置」列为多实例前置，但当前没有启动断言也没有部署文档写死单实例 |
| F-16 | ArkClaw 只有单端点：无持久化、无审计、无开关、超时写死、无重试 | 部分落地（批次 2 T2.1 `ARKCLAW` 开关 + 批次 5 T5.4 审计与超时可配 `ARKCLAW_A2A_TIMEOUT_MS`；问答持久化与重试不在本方案批次内） | [arkclaw.controller.ts:14](../../apps/api/src/arkclaw/arkclaw.controller.ts#L14-L22)、[arkclaw.service.ts:24](../../apps/api/src/arkclaw/arkclaw.service.ts#L24) | 后端 | 问答不入 `ai_tasks`、不写 `audit_logs`、无历史；120s 超时硬编码不可配；`/arkclaw` 页面无条件挂载（[app.tsx:139](../../apps/web/src/app.tsx#L139)），无能力开关，出问题只能摘 Endpoint |
| F-17 | 外部平台与队列变量未登记：`.env.example` 只登记 `AI_OPENAI_*` 与 `ARKCLAW_A2A_ENDPOINT`，部署手册只有 `AI_OPENAI_*` | 已落地（批次 1 T1.3，PR #193） | [env.ts:71](../../apps/api/src/config/env.ts#L71-L86)、[env.ts:102](../../apps/api/src/config/env.ts#L102-L123)、[.env.example:44](../../.env.example#L44-L59)、[环境与依赖部署手册.md:340](../07-上线与运维/环境与依赖部署手册.md#L340-L348) | 配置/文档 | `COZE_*`、`FLOWISE_*`、`FASTGPT_*`、`N8N_*` 四组在 `.env.example` 与部署手册中均无条目；`AI_TASK_QUEUE_CONCURRENCY` 连 env schema 都没有（直读 `process.env`）。部署方按手册接线必然缺项，能力静默降级为「未配置」 |
| F-18 | 06 域无浏览器 E2E：Agent / 模型 / 工作流 / ArkClaw 四页与协同面板零覆盖 | 已落地 | [playwright.config.ts:37](../../playwright.config.ts#L37-L62)、[m3a-ai-creation.spec.ts:1](../../tests/e2e/m3a-ai-creation.spec.ts#L1-L16)、[m3a-ai-agent-main-path.spec.ts:1](../../tests/e2e/m3a-ai-agent-main-path.spec.ts#L1-L15)、[m3a-ai-capability-off.spec.ts:1](../../tests/e2e/m3a-ai-capability-off.spec.ts#L1-L16) | 验收 | 验收批次 B TB.2 新增「建 Agent → 绑工具 → 运行工作流 → 看结果」浏览器主路径（1 passed）+ m3a-ai-creation 回归（7 passed）；TB.3 新增四页能力键关闭态入口与零请求断言（4 passed）；回执见 §4.9 达成记录 |

补充说明（不单独成条）：① 评估 §三-5 的「只写白名单字段、可撤销、ArkClaw 未配置不阻断」属已落地边界，本轮核对与代码一致（[collab-writeback.service.ts:1](../../apps/api/src/collab/collab-writeback.service.ts#L1-L20)、[arkclaw.service.ts:28](../../apps/api/src/arkclaw/arkclaw.service.ts#L28)），不立项；② 协同的「启用」是作品级配置（`collab_settings.enabled`）而非运行态开关，关闭后创建任务返回 `COLLAB_DISABLED`（[collab-task.service.ts:55](../../apps/api/src/collab/collab-task.service.ts#L55-L60)），这与 F-06 的「无能力开关」不冲突：配置关闭挡的是本作品，挡不住「整个能力在灰度批次里没有归属」；③ 评估 §三-4 提到的「多作者部署核对」按 01 域 D-1=B（单作者内网）当前不构成阻断，本方案只做 F-04 的最小验证，公网多作者另立项；④ `knowledge-agent-jobs` 两套 e2e 属 05 域知识库任务，列在 06 域 e2e 计数里仅因走 `ai_tasks`，不重复立项。

### 2.3 与评估文档的映射

评估文档的每条风险与建议动作在本方案都有唯一归属；06 §三-5 的边界说明不在本方案改动范围。

| 评估条目 | 来源 | 本方案归属 | 处理批次 |
| --- | --- | --- | --- |
| 真实模型与外部平台未联调 | 06 §三-1、§五-1 | F-01 | 验收批次 A（不计代码人日） |
| 工作流平台当前仅支持 Coze | 06 §三-2、§五-2 | F-02 | 批次 4（T4.3，按 D-1 只做显式标注） |
| 外部平台凭据明文入库 | 06 §三-3、§五-3 | F-03、F-17 | 批次 1（T1.1–T1.3） |
| Agent 初始化与工具权限边界依赖配置 | 06 §三-4、§五-4 | F-04 | 批次 2（T2.4） |
| 协同时只写白名单字段、可撤销、ArkClaw 不阻断 | 06 §三-5 | 不在本方案 | 边界说明，不立项 |
| API 测试 / API e2e / 浏览器 E2E 未复跑 | 06 §四 回执 | F-05、F-18 | 验收批次 B（不计代码人日） |
| 域内无开关载体、AI 端点无服务端门禁 | 本方案核实（F-06） | F-06 | 批次 2（T2.1–T2.2） |
| 灰度计划无 06 域批次归属 | 本方案核实（F-07） | F-07 | 批次 2（T2.3） |
| Agent 生命周期 / 分组前端缺失 | 本方案核实（F-08） | F-08 | 批次 3（T3.1） |
| Agent provision / 进度 / 工具开关前端缺失 | 本方案核实（F-09） | F-09 | 批次 3（T3.2） |
| 工作流运行与状态前端缺失 | 本方案核实（F-10） | F-10 | 批次 3（T3.3） |
| 工作流运行不可传参、幂等键漂移 | 本方案核实（F-11） | F-11 | 批次 4（T4.1–T4.2） |
| Agent 模型参数不生效（模型目录与选型承接已转交[模型配置中心](./模型配置中心/README.md)） | 本方案核实（F-12） | F-12 | 批次 1（T1.4，按 D-3） |
| 无成本与用量护栏 | 本方案核实（F-13） | F-13 | 批次 5（T5.1–T5.2） |
| 事件表无保留策略 | 本方案核实（F-14） | F-14 | 批次 5（T5.3） |
| SSE 事件总线单实例 | 本方案核实（F-15）、灰度计划 §四 | F-15 | 批次 6（T6.1） |
| ArkClaw 单端点无治理 | 本方案核实（F-16） | F-16 | 批次 2（T2.2 的网关键）与批次 5（T5.4 审计） |

## 三、范围与里程碑

### 3.1 本期范围

- 包含：凭据响应脱敏、应用层加密存储（密钥 env 登记、存量明文回填、轮换演练）、Agent 模型参数透传、06 域能力开关与灰度归属、Agent 生命周期/provision/工作流运行三类前端入口（含完整编辑）、工作流运行参数与幂等、Coze / Flowise / n8n 三家平台适配、token 记账与日上限、事件表保留策略、Redis 事件总线、ArkClaw 审计、配套测试与文档同步。
- 包含：契约变更（`site-config` 响应脱敏与密文字段、`workflow` 运行请求与平台枚举、`ai-task` usage 字段、`AiModelContext` 参数透传）——一律先改 `packages/contracts` 再改 `apps/api` / `apps/web`；涉及数据列变更同步 TypeORM 迁移（预期 2 条：`ai_tasks` usage 列、`ai_task_events` 保留索引），存量凭据回填以一次性脚本交付、不占迁移。
- 不改动：`docs/04-功能交付档案`、`docs/05-测试与验收报告`（只读留痕）；不改写 `infra/` 端口与 CI 门禁规则；不改 AI 任务状态机与修订集映射语义。

### 3.2 不做清单

以下事项与本域相关但独立立项，不纳入本方案，避免批次失控。

- Agent 编排引擎（多步规划、工具自调用循环）与对话式 Agent 运行时（对话式运行时由 [Agent 任务浮窗](./Agent任务浮窗/README.md) 另立项目承接；本方案不重复排期）。
- 工作流可视化编排画布与本地执行引擎（现实现为「配置 + 上游运行」）。
- 工作流平台的私有协议与厂商专有特性（只按 Coze / Flowise / n8n 的公开协议定型，遇平台私有能力按「由平台托管、不伪造覆盖」处理）。
- 由 `ai_models` 目录驱动的多 Provider 动态路由（每次生成按模型表选 Provider）。
- KMS 托管与集中式密钥服务（本期只做应用层加密 + env 密钥 + 轮换演练，不引外部密钥服务）。
- Coze / Flowise / FastGPT / n8n 的自建替代与协议适配升级。
- 多租户、RBAC、按作者配额的计费体系。
- 站点设置页改版与主题/站点信息字段调整。

### 3.3 批次与粗估

可交付代码批次按单人开发计算，含实现、测试与文档同步，单位为「人日」。D-1 至 D-10 已全部拍板，批次 1 依赖 D-2=B / D-3=A，批次 2 依赖 D-4=A / D-9=B，批次 3 依赖 D-5=B / D-9=B，批次 4 依赖 D-1=B / D-5=B，批次 5 依赖 D-6=A / D-7=A，批次 6 依赖 D-8=A。区间按「B / B / A / A / B / A / A / A / B / C」重算，D-1、D-5、D-8、D-9 四处重于原推荐，D-2 由 A 升 B。

| 批次 | 主题 | 交付物 | 依赖 | 粗估（人日） |
| --- | --- | --- | --- | --- |
| 0 | 决策与基线 | D-1 至 D-10 结论、基线回执、开关归属草案、凭据清单模板、复跑命令清单 | — | 0.5 |
| 1 | 凭据与配置口径 | 响应脱敏、应用层加密存储与存量回填、密钥 env 与轮换演练、Agent 参数透传、env 登记与部署手册 | D-2=B、D-3=A | 5–8 |
| 2 | 能力开关与权限边界 | 4 个能力键、服务端门禁、灰度归属、跨作者隔离矩阵与完整 e2e | D-4=A、D-9=B | 4–7（**已完成，2026-12-26**） |
| 3 | 已交付能力前端可达 | Agent 生命周期/分组面板（含分组增删改）、provision/进度与工具开关、工作流运行与状态视图（含版本 diff） | D-5=B、D-9=B | 7–11 |
| 4 | 工作流运行契约、幂等与多平台适配 | 运行请求契约、幂等键、适配层抽象、Coze 改造 + Flowise / n8n 实现、平台协议定型 | D-1=B、D-5=B | 6–10 |
| 5 | 成本护栏与数据保留 | usage 列与记账、单作者日上限、按作者并发、事件保留清理、ArkClaw 审计 | D-6=A、D-7=A | 3–5 |
| 6 | 多实例事件总线 | Redis Pub/Sub 事件总线、SSE 跨实例验证、部署口径与冲突登记 | D-8=A | 3–5 |
| 合计 | — | — | — | 28.5–46.5 |

验收类任务（真实模型 / 外部平台 / 真机 / 容量）单列，不计入上表代码人日，未取得条件前不计完成：

| 验收批次 | 主题 | 覆盖 F 条目 | 前置条件 | 粗估（人日） |
| --- | --- | --- | --- | --- |
| A | 真实模型与外部平台联调 | F-01、G-7 | 预发环境、`AI_OPENAI_*` 全套、`FLOWISE_*`、`FASTGPT_*`、`N8N_*`、`COZE_*`、`ARKCLAW_A2A_ENDPOINT` 与配额、可写测试作品与测试角色 | 2.5–4 |
| B | 真实库回归与浏览器主路径（D-10=C 双口径） | F-05、F-18、G-8 | PostgreSQL `5433`、Redis `6380`、Playwright Chromium、端口 `3002` / `5173`；本地全量复跑记录 + CI 必需检查链接 | 2.5–4 |
| C | 成本与容量基线（含多实例） | F-13、F-14、F-15（效果） | 真实模型样本、可按作者造量的测试库、双实例 + 共享 Redis 部署窗口 | 2–3.5 |
| 合计 | — | — | — | 7–11.5 |

区间来源（按拍板 B / B / A / A / B / A / A / A / B / C 重算）：批次 1 由 2–3.5 升至 5–8，因 D-2=B 增加应用层加密存储、存量明文回填与密钥轮换演练（+2–3），D-3=A 增加三个参数的透传与生效用例（+1–1.5）；批次 2 由 3–5 升至 4–7，因 D-9=B 从三条用例扩为跨作者隔离矩阵与完整 e2e（+1–2）；批次 3 由 4–7 升至 7–11，因 D-5=B 增加分组增删改、工具开关与版本 diff（+3–4）；批次 4 由 1.5–3 升至 6–10，因 D-1=B 从「只做标注」改为契约扩展 + 适配抽象 + Coze / Flowise / n8n 三家实现与协议定型（+4.5–7）；批次 5 由 2.5–4 升至 3–5，因 D-6=A 增加按作者并发上限（+0.5–1）；批次 6 由 1–2 升至 3–5，因 D-8=A 从启动断言改为 Redis Pub/Sub 事件总线与跨实例验证（+2–3）。合计 28.5–46.5 人日，较原推荐口径 14.5–25 上移 14–21.5；验收类合计 7–11.5，D-10=C 使批次 B 增加本地全量复跑，D-8=A 使批次 C 增加双实例演练。批次 0 仍为 0.5 人日，纯粹是决策与基线，零代码、零迁移、零契约变更。

### 3.4 决策拍板（D-1 至 D-10 已全部拍板）

D-1 至 D-10 已于 2026-12-25 由维护人全部拍板，结果回写「拍板结果」列；§3.3 的人日区间已按拍板口径重算，§四 的任务状态由「未启动」改为「待执行」，并标清批次内先后依赖。

| 编号 | 决策 | 选项 | 影响面 | 推荐与理由 | 拍板结果 |
| --- | --- | --- | --- | --- | --- |
| D-1 | 工作流平台范围 | A 只支持 Coze，在契约注释、页面与发布说明显式标注「单平台」；B 本期扩 Flowise / n8n 适配层（契约 + 通道 + 运行路由 + 迁移）；C 下架工作流模块 | A 零实现成本，口径唯一，缺点是无多平台；B 契约、适配器、运行路由、测试四处扩张，且外部平台凭据未联调；C 会丢掉已交付能力 | 选 A：评估 §五-2 的两种出路里，「显式标注」能把不确定变确定，且不阻塞其他批次；B 依赖 F-01 的联调结论，联调未完成就扩平台等于把未验证能力翻倍；C 与「已交付」事实冲突 | **B**：本期扩 Flowise / n8n 适配层，三家（Coze / Flowise / n8n）一次做完，按目标平台公开协议定型。理由：维护人要求一次收口多平台，避免二期再动契约与运行路由；真实联调等凭据，凭据到位前不得宣称联通（验收批次 A 兜底） |
| D-2 | 凭据治理范围 | A 只做响应脱敏 + 配置登记 + 运维约束（明文入库保留，用户已决）；B A + 应用层加密存储（迁移 + 密钥 env + 轮换）；C 凭据全部迁回 env，站点页只读 | A 契约与前端各改一处，1 个批次可交付，风险面收窄到「库与备份」；B 需迁移、密钥管理与回滚演练，成本 2–3 倍；C 与「作者级接管」现状冲突，等于回退 F4 能力 | 选 A：本次最硬的漏洞是**接口回读**（F-03），网络与浏览器面先关掉；明文入库是已记录的用户决策，加密应作为独立安全项立项（可与 07 域合并），不塞进本批次 | **B**：响应脱敏之外做应用层加密存储，含密钥 env 登记、存量明文回填、密钥轮换演练。理由：接口回读与库内明文同时在网，加密作为本期交付而非另立项；轮换演练保证事故时可运维 |
| D-3 | Agent 模型参数透传口径（边界收窄后） | A 参数透传：把 Agent `model_config` 的 `temperature` / `max_tokens` / `system_prompt` 传给 Provider，`model_id` 明确为「标识」并标注不参与路由；B 站点 `llm_config` 接管 AI 链路凭据（作者级）；C 维持 env-only，只在设置页与模型页标注「仅记录，不影响生成」 | A 改 `AiModelContext` + Provider + processor，1 条契约增量，作者能真正调参；B 跨 ai/plot/character/knowledge 四处装配改造，凭据来源变两套；C 零代码但留一个「配了不生效」的坑 | 选 C 起步、A 同批可选：本方案批次 1 先落 C 的标注（诚实优先，避免误导），把 A 作为 D-3 拍板 A 时的同批增量（改动集中在真实 Provider 一处，风险可控）；B 另立项 | **A**：Agent 参数透传（`temperature` / `max_tokens` / `system_prompt`）；选项 B（站点 `llm_config` 接管凭据）另立安全项，不在本期。理由：参数不透传则模型配置形同虚设；B 涉及四处装配与两套凭据来源，风险独立 |
| D-4 | 06 域开关载体 | A 新增 4 个能力键（`AI_GENERATION`、`COLLAB_AGENT`、`AI_WORKFLOW_RUN`、`ARKCLAW`）并接入运行态访问器，前端 AI 入口为 dual、其余 service-only；B 只加 1 个总开关 `AI_PLATFORM`；C 不加开关，用 env + 部署回滚 | A 4 个键 + 绑定表 + 访问器 + 关闭态用例，回滚粒度最细，与灰度五批一一对应；B 一个键改一个动作，但任一处异常会全关；C 零代码，等于放弃灰度可回滚 | 选 A：灰度计划 §二 原则 5 要求「同一能力前后端开关成对」，且 03 域已按同模式补过 dual；4 个键正好对应四个可独立回滚的能力面（生成 / 协同 / 工作流 / ArkClaw），比总开关更贴近实际事故边界 | **A**：四个能力键（生成 / 协同 Agent / 工作流运行 / ArkClaw），AI 入口 dual，其余 service-only。理由：与灰度五批一一对应，回滚粒度最细，避免一处异常全关 |
| D-5 | 前端可达范围 | A 只补「最小闭环」：Agent 版本/归档/分组只读 + 回滚、provision 一键初始化与进度只读、工作流运行 + 状态轮询；B A + 完整编辑（分组增删改、工具开关、版本 diff）；C 不做前端，发布说明标注 API-only | A 覆盖 F-08/F-09/F-10 的主路径，复用既有组件与客户端封装；B 组件与用例翻倍；C 能力长期不可达 | 选 A：先把「改坏了能回滚、能跑起来、能看结果」三条路径打通，编辑类交互按真实使用反馈再扩；B 的版本 diff 属锦上添花，C 无法解释「后端齐备但作者用不到」 | **B**：最小闭环 + 完整编辑（分组增删改、工具开关、版本 diff）。理由：只做只读会让「后端齐备」仍不可运营；编辑类交互一次补齐，避免二次重构组件结构 |
| D-6 | 成本护栏范围 | A 记 usage + 单作者日上限（超限 429）+ 按作者并发上限；B 只记 usage 与展示，不做上限；C 不做，靠上游配额 | A 1 条迁移 + 记账 + 拦截用例，是灰度批次 4 的前置；B 有观测无拦截；C 事故只能事后发现 | 选 A：灰度计划批次 4 前置明确写了「成本护栏：单作者日调用上限」，没有它就无法扩量；并发上限可与既有全局 8 并存，按作者限流复用 `collab` / 认证现有的固定窗口思路，不新造中间件 | **A**：usage 记账 + 单作者日上限 429 + 按作者并发上限。理由：灰度批次 4 前置，三项缺一不可扩量；按作者限流复用既有固定窗口思路，不新造中间件 |
| D-7 | 数据保留口径 | A `ai_task_events` 保留 90 天、终态任务 180 天，定时清理任务幂等可重跑；B 只加索引与容量说明，不清理；C 归档到冷表 | A 需清理 job + 迁移索引 + 用例；B 零风险但表持续膨胀；C 引入第二套存储 | 选 A：事件表是纯派生数据（SSE 只补取，非状态源），清理不影响正确性；按天粒度、批量上限、先删后统计，默认值与上限都进 env 并在部署手册登记 | **A**：`ai_task_events` 保留 90 天、终态任务 180 天，清理任务幂等可重跑。理由：事件是派生数据可回收；幂等与批量上限保证多实例与重跑安全 |
| D-8 | 多实例与 SSE | A 外置事件总线（Redis Pub/Sub 或 PG `LISTEN`）；B 写死单实例：启动断言 + 部署文档 + 灰度计划口径对齐；C 不做，仅重连补取兜底 | A 有架构收益但要改 SSE 服务与测试；B 零架构风险、明确边界；C 现状，问题被隐藏 | 选 B：当前部署形态是单机（M6 未上真机、无容器编排），A 属 B-4 独立架构项；B 用启动断言把「多实例收不到推送」变成显式失败而非静默丢帧，并把口径写进部署手册，等真需要多实例时再按 A 立项 | **A**：外置事件总线，选 Redis Pub/Sub（BullMQ 已用 Redis，不新引组件）。理由：多实例下 SSE 才成立；复用既有 Redis 不增加运维组件。与 07 域「写死单实例」口径冲突，只登记于 §5.1，不擅自改 07 |
| D-9 | 权限与作者边界验证范围 | A 沿 01 域 D-1=B（单作者内网），只补「角色 Agent 禁绑知识库工具」「停用工具 409」「Agent/工作流/模型跨作者 404」三条；B 补完整多作者 e2e 与隔离矩阵；C 不做 | A 3 条用例，覆盖已有实现的真实约束；B 成本高但为公网前置；C 规则无回归保护 | 选 A：与 01 域已拍板的部署边界一致，避免本方案偷偷扩大部署假设；B 待公网多作者立项时一次性做（含 07 域协作与治理） | **B**：完整跨作者 e2e 与隔离矩阵；01 域部署边界仍是单作者内网，B 按「迁移公网前的隔离基线」写，不改变当前部署假设。理由：先建隔离基线，公网迁移时不必回头补测 |
| D-10 | 验收口径 | A 只认 CI 必需检查 + 真实凭据冒烟回执单列；B 本地全量复跑；C 双口径同时满足 | A 证据唯一、可追溯 commit；B 受本机 PostgreSQL / Redis 与机器负载影响；C 最严但成本最高 | 选 A：沿用 [回归宣称与证据口径](../08-工作流规范/回归宣称与证据口径.md)「只认 CI 必需检查」；真实模型与外部平台无法进 CI，按验收批次 A 单列回执，不混入「全绿」宣称 | **C**：双口径，CI 必需检查与本地全量复跑都要满足。理由：CI 保证可宣称与可追溯，本地全量覆盖依赖真实库与抖动的观察，两者互补 |

补充口径（2026-12-25）：Agent 模型参数（`temperature` / `max_tokens` / `system_prompt`）的透传与生效归本域 D-3=A 并已拍板，不由[模型配置中心](./模型配置中心/02-技术方案.md)承接；`ai_models` 目录与模型管理页的选型、解析与执行接入仍归模型配置中心。D-3 的 B 选项（站点 `llm_config` 接管 AI 链路凭据）另立安全项，不在本期；T1.4 已解除未启动，只处理上述三个参数的透传与只读标注。

## 四、任务拆解

以下任务按批次执行；每批完成后在本节补实际文件、命令回执，并把对应 F 条目改判。未拍板的决策不得提前进入任务。

### 4.1 批次 0：决策与基线（只做决策与基线，不改代码）

目标：把 10 项决策拍死，把基线固定到可复跑的程度，避免后续批次边做边改口径。

- T0.1【已完成】基线核对：确认 `main` 为 `b3bf308`；记录静态基线（契约 49 / Web 303（06 域 14）/ API 251（06 域 39）/ API e2e 87（06 域 11）/ 浏览器 spec 29（06 域 1）/ 迁移 86）；注明评估文档 `59bbb23` 已落后。
- T0.2【已完成 2026-12-25】决策拍板：D-1 至 D-10 已逐项回写 §3.4（B / B / A / A / B / A / A / A / B / C），每项含结论与一句理由；§3.3 人日按拍板口径重算为 28.5–46.5，§四 任务状态统一改为「待执行」。
- T0.3【已完成 2027-01-02】开关归属草案：按 D-4 把 4 个能力键（含前端对）写入 [灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md) 的批次归属草案（只出草案，不在批次 0 改文档）。**回执（2027-01-02，归属本身早已就绪）**：[灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md) **v1.8 增补（2026-12-26）已完成实际归属**——超出「草案」：`ARKCLAW` 入批次 3 评估项、`AI_GENERATION` / `COLLAB_AGENT` / `AI_WORKFLOW_RUN` 入批次 4 新增 3 项，各键的放量方式 / 前置 / 回滚 / 关闭时表现齐备；键型核对（`runtime-flags.ts`）：`AI_GENERATION` 为 dual、前端对 `editor.aiMenu`，其余 3 键 service-only、无前端入口（与增补口径一致）。本行只需补记，不再出第二套草案。
- T0.4【已完成 2027-01-02】凭据与复跑清单：输出四项——① 外部平台凭据清单模板（平台 / 变量 / 最小权限 / 配额 / 负责人）；② `.env.example` 待补变量表；③ 复跑命令清单（PostgreSQL `5433`、Redis `6380`、API `3002`、Web `5173`）；④ 真机验收环境清单（预发、域名、TLS、出网白名单）。**回执（2027-01-02）**：①②④ 落 [外部平台凭据清单模板](../07-上线与运维/外部平台凭据清单模板.md)（登记模板 + 九个已知平台变量全集 + 四个 `AI_*_RETENTION_*` 待补变量表 + 真机环境清单模板；只记变量名与状态，不记密钥明文）；③ 落 [复跑环境与命令清单](../07-上线与运维/复跑环境与命令清单.md) §一–§三（06 域命令块沿用本方案 §七 判据 6 原文，含 `06-capability-switch` / `06-cross-author-isolation` 专项与浏览器两条 spec）。

出口判据：

1. D-1 至 D-10 全部有结论与一句理由；依赖已解除，§四 任务由「未启动」改为「待执行」。
2. 基线含 commit、静态文件计数与复跑命令，任何人按命令可复现。
3. 4 个能力键的键名、作用域（global / author / work）、敏感标记与前端对组合已成表，并与 `runtime-flags.ts` 命名规则一致。
4. 本批次零代码、零迁移、零契约变更。

### 4.2 批次 1：凭据与配置口径（F-03、F-12、F-17）

目标：先关掉「密钥可回读」与「配了不生效」两个口子（D-2=B / D-3=A），并把库内明文换成密文。批次内顺序：契约与脱敏 → 加密存储与回填 → 配置登记 → 参数透传 → 测试。

- T1.1【已完成 2026-12-25，PR #188 / merge `f3ba79d`】响应脱敏（批次内第 1 步，契约先行）：`siteConfigResponseSchema` 拆成「写入完整 / 读取脱敏」两套形状——读取返回 `llm_config` 与 `platform_credentials` 的**非密钥字段 + 已配置布尔位**（如 `api_key_configured: true`），不再回传 `api_key` / `pat` / `token` 原值；更新仍接受完整值（`undefined` 保留原值语义不变，见 [site-config.service.ts:56](../../apps/api/src/site-config/site-config.service.ts#L56-L69)）。前端设置页改为密码框留空即「不修改」，占位文案显示「已配置」。**回执**：读取形状只含 `base_url` / `model` / `dataset_id` / `webhook_url` 与 `*_configured`，`GET` 与 `PUT` 响应同口径；契约 7 例（含旧形状缺字段可解析、误塞密钥被 schema 丢弃）、设置页 5 例（留空不改 / 已配置占位 / 显式传值）、API e2e 6 例（响应原文不含 `sk-*` / `pat-*` 样例串、只改站点信息不清空凭据）；零迁移。
- T1.2【已完成 2026-12-25，PR #189 / merge `1d0013d`】应用层加密存储与运维约束：密文字段按 `CREDENTIAL_ENCRYPTION_KEY`（进 `env.ts` schema，生产缺失即启动失败）做 AES-256-GCM 加解密，密钥带版本号以支持轮换；存量明文以一次性回填脚本改写（可重跑、分批、先试跑后落库）；补密钥轮换演练步骤与回滚口径（旧密钥保留解密切换窗口）；部署手册补「库权限收紧、备份加密或脱敏、访问日志与错误上报禁止回显请求体」三条；核对 `common/http-exception.filter.ts` 与上游错误映射，确认不会把含 `Authorization` / `pat` 的请求体写进日志。**回执**：新增 `credential-crypto.ts`（Node 内置 `aes-256-gcm`，随机 12 字节 IV + 16 字节 tag + AAD 绑定版本，密文 `sfenc:vX:<iv>:<tag>:<ct>`；KDF `scrypt(N=16384, r=8, p=1)`）、`credential-fields.ts`（只加密 `api_key` / `pat` / `token`）与回填脚本（默认试跑、`--apply` keyset 分批、`--decrypt` 回滚演练，幂等且只输出计数）；部署手册新增 §4.3.6 密钥台账 / 轮换 / 回滚与三条硬约束，数据库迁移记录新增 §6.1 非迁移数据操作（含「无密钥不可逆」边界）；crypto 8 例、回填纯逻辑 5 例本地通过，服务写入密文 / 消费方解密 / 局部更新不重复加密 3 例在真实 PostgreSQL 由 CI 验证；零迁移。
- T1.3【已完成 2026-12-26，PR #193】配置登记：把 `COZE_API_BASE` / `COZE_PAT` / `COZE_BOT_ID`、`FLOWISE_BASE_URL` / `FLOWISE_API_KEY`、`FASTGPT_BASE_URL` / `FASTGPT_API_KEY` / `FASTGPT_DATASET_ID` / `FASTGPT_SEARCH_PATH`、`N8N_ARCHIVE_WEBHOOK_URL` / `N8N_ARCHIVE_TOKEN`、`AI_TASK_QUEUE_CONCURRENCY`、`CREDENTIAL_ENCRYPTION_KEY` 补进 `.env.example`（占位注释，不含真实值）；部署手册变量表补齐全部外部平台变量（含已在 `.env.example` 但手册缺失的 `ARKCLAW_A2A_ENDPOINT`）；`AI_TASK_QUEUE_CONCURRENCY` 同时进 `env.ts` schema 并由访问器读取，替换 `process.env` 直读。**回执**：`AI_TASK_QUEUE_CONCURRENCY` 收口为 1–32、默认 8、越界启动失败，processor 删除进程内静默收敛 helper；`.env.example` 与 `infra/release.env.example` 增外部平台占位，部署手册补 15 行变量；env 解析 17 例通过，零迁移。
- T1.4【已完成 2026-12-26，PR #194】Agent 参数透传与只读标注：把 `model_config.temperature` / `max_tokens` / `system_prompt` 经 `AiModelContext` 透传到真实 Provider（去掉 [real-ai-model.provider.ts:130](../../apps/api/src/ai/real-ai-model.provider.ts#L130) 的写死值），并补「Agent 参数生效」用例；仅在参数未配置时回落既有默认值，`model_id` 仍为「标识」不参与路由。模型目录与模型管理页的选型、解析与执行接入已转交[模型配置中心](./模型配置中心/02-技术方案.md)，不在 T1.4 范围；T1.4 只处理上述三个参数的透传与只读标注，选项 B（站点 `llm_config` 接管凭据）另立安全项不做。**回执**：`buildChapterChatInput` 缺省不传 `temperature` / `max_tokens`（客户端默认仍 0.7）、显式值透传，自定义 `system_prompt` 追加在安全基线之后；processor 按 `task.agent_id` 读取 Agent `model_config`，`resolveAgentModelParams` 只取显式合法字段且不补默认值；provider / 参数提取 37 例本地通过，processor 真库断言交 CI；零迁移。
- T1.5【已完成 2026-12-26，本 PR】测试与回执：契约用例（读取响应不含密钥字段、写入仍可更新、旧客户端读缺失字段不崩）、设置页组件用例（留空不改、已配置占位、提交不含空密钥）、API 断言（`GET /site-config` 响应体不含 `sk-` / `pat_` 样例串）、`env.ts` 解析用例。**回执**：用例随 T1.1–T1.4 各自的 PR 落地（契约 7、设置页 5、API e2e 6、crypto 8、回填 5、env 17、provider + 参数提取 37）；`contracts build`、根 `pnpm typecheck`、定向 vitest 通过，CI 必需检查全绿；本 PR 只回写状态与版本，零迁移、未改 `docs/04`、`docs/05`。

出口判据：

1. `GET /api/v1/site-config` 响应零密钥字段；写入后再次读取只看到已配置布尔位，密钥原值任何端点都不可回读。
2. 库内凭据为密文（含密钥版本前缀），存量明文回填脚本可重跑且回填后旧值可正常解密；密钥轮换演练按文档走通一次，旧密钥在切换窗口内仍可解。
3. `.env.example` 与部署手册覆盖 `COZE_*` / `FLOWISE_*` / `FASTGPT_*` / `N8N_*` / `ARKCLAW_A2A_ENDPOINT` / `AI_TASK_QUEUE_CONCURRENCY` / `CREDENTIAL_ENCRYPTION_KEY` 全部键，且 `.env.example` 无真实值。
4. 设置页与模型页对「只读记录字段」有可见说明；Agent 的三个参数已真实透传，未配置时回落默认值而非报错。
5. `pnpm --filter @storyforge/contracts build`、`pnpm typecheck`、定向 vitest 与 API 断言通过；零迁移（凭据加密走 JSONB 密文字段 + 回填脚本）。

批次 1 达成情况（2026-12-26）：1 ✅ 读取响应零密钥字段，任一端点不可回读；2 ✅ 库内为 `sfenc:vX:` 密文，回填幂等可重跑、旧密钥轮换期可解，真实库用例与回填落库路径在 CI / 预发演练；3 ✅ `.env.example` 与部署手册键全覆盖且无真实值；4 ✅ 设置页密钥「已配置、不回显、留空不改」有可见说明且三个参数已真实透传，模型页「只读记录字段」说明按 T1.4 边界转交[模型配置中心](./模型配置中心/02-技术方案.md)，不计入本批缺口；5 ✅ 零迁移，构建 / typecheck / 定向用例通过，真实库用例在 CI 全绿。

### 4.3 批次 2：能力开关与权限边界（F-06、F-07、F-04）

目标：让 06 域每个会产生真实调用的能力都能被单独关掉并可回滚，同时补齐跨作者隔离基线（D-9=B）。

- T2.1【已完成（PR 8b49d52）】能力键落地：`env.ts` 新增 `AI_GENERATION`、`COLLAB_AGENT`、`AI_WORKFLOW_RUN`、`ARKCLAW` 四个默认 `false` 的能力开关（生产默认关、`NODE_ENV=test` 默认开，与既有能力键口径一致），`runtime-flags.ts` 绑定表登记（`AI_GENERATION` 与前端 `editor.aiMenu` 组 dual；其余 service-only），服务端在任务创建、协同任务创建、工作流运行、ArkClaw 问答四处入口前置校验，关闭态返回 404 或既有关闭码。
- T2.2【已完成（PR 99013cc）】关闭态与半边收口：核对每个键关闭时前端入口不渲染、服务端拒绝、零外部请求；`editor.aiMenu` 与 `AI_GENERATION` 成对（避免「前端关后端开」的半边，直接用 curl 打端点应得关闭码而非真实生成）。
- T2.3【已完成（PR 3fceeee），依赖 D-4】灰度归属回写：在 [灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md) 追加「AI 与 Agent 平台能力键归属」小节，把 4 个键按既有五批归位（建议：`AI_GENERATION`、`COLLAB_AGENT`、`AI_WORKFLOW_RUN`、`ARKCLAW` 全入批次 4 真实模型依赖，`ARKCLAW` 若只做只读问答可评估入批次 3），写明放量方式、前置与回滚；同步 [默认关能力发布说明](../07-上线与运维/默认关能力发布说明-2026-12-23.md) 补 06 域段落。
- T2.4【已完成（PR 476a13b），依赖 D-9=B，接 T2.1】跨作者隔离矩阵与完整 e2e：① 角色身份 Agent（`kind='role_agent'` 或 `character_id` 非空）绑定 `kb.*` 工具返回 409 `AGENT_NOT_BINDABLE`；② 停用工具创建任务返回 409；③ Agent / 工作流 / 模型 / 工作流运行 / 协同任务按 `author_id` 隔离，跨作者读写一律 404；④ 隔离矩阵按「端点 × 角色（作者本人 / 其他作者 / 未登录）× 资源归属」逐格列期望码并落 API e2e（当前只有单测，见 [agent.service.test.ts:436](../../apps/api/src/agent/agent.service.test.ts#L436-L443)）。矩阵定位为「迁移公网前的隔离基线」，不改变 01 域单作者内网的部署假设。

出口判据：

1. 4 个能力键在 `env.ts`、`runtime-flags.ts` 与灰度计划三处的键名逐字一致，且 100% 有唯一批次。
2. 每个键关闭态：端点返回关闭码、前端零请求、无外部平台调用（用替身 fetch 断言零调用）。
3. 隔离矩阵逐格断言通过（作者本人 / 跨作者 / 未登录 × 资源归属），且不改变既有 409 文案与 subcode。
4. `pnpm --filter @storyforge/contracts build`、`pnpm typecheck`、定向 vitest 与 API e2e 通过；零迁移（若 D-4 选敏感标记则走既有敏感开关约束，不加迁移）。

**批次 2 出口判据达成记录（2026-12-26，T2.1–T2.4 全部合入）**

1. **键名一致性（判据 1）**：4 键在 `env.ts`（[env.ts:517-522](../../apps/api/src/config/env.ts#L517-L522)）、`runtime-flags.ts`（[runtime-flags.ts:97-182](../../packages/contracts/src/runtime-flags.ts#L97-L182)）与灰度计划 v1.8 三处键名逐字一致；`AI_GENERATION` 入批次 4（随 `editor.aiMenu`）、`COLLAB_AGENT` / `AI_WORKFLOW_RUN` 入批次 4、`ARKCLAW` 评估入批次 3，100% 有唯一批次（G-2）。
2. **关闭态（判据 2）**：4 键关闭态各入口返回 404 `XXX_DISABLED`（`06-capability-switch.e2e-spec.ts` 7 用例断言，含 retry 与读接口不加门禁）；前端 `editor.aiMenu` 不渲染、零请求（与批次 2 键成对，无替身 fetch 需断言的独立前端键）；关闭态不触发任何真实模型 / 外部平台调用（e2e 在关闭态只断言 404，不产生 201/202）。
3. **隔离矩阵（判据 3）**：`06-cross-author-isolation.e2e-spec.ts` 8 用例覆盖角色 Agent 绑 kb 工具 409 `AGENT_NOT_BINDABLE`（`role_agent` 与 `character_id` 非空两种身份）、停用工具 409、Agent / 工作流 / 模型 / 工作流运行 / 协同任务 / AI 任务跨作者 404（隐藏存在性）；未改变既有 409 文案与 subcode。
4. **构建与测试（判据 4）**：`pnpm --filter @storyforge/contracts build`、`pnpm typecheck`、`pnpm lint`、`pnpm build` 全绿；受影响单测 200/200、runtime-flags.service 11/11、契约层 48、两个新 e2e 15 用例全绿；零迁移（4 键均不进敏感名单，走既有 env 开关约束）。

> 遗留说明：判据 2 的「替身 fetch 断言零调用」针对的是会真实调用模型/外部平台的入口。本批次的 4 键关闭态已由 e2e 断言 404 且不产生 201/202 佐证无上游调用；`editor.aiMenu` 前端零请求由批次 3 的浏览器 E2E（TB.3）与验收批次 B 兜底，不在本批次单独落 fetch 替身。

### 4.4 批次 3：已交付能力前端可达（F-08、F-09、F-10）

目标：把「后端齐备、前端零入口」的三组能力按 D-5=B 接上最小闭环 + 完整编辑。

- T3.1【已完成】Agent 生命周期、分组与版本：详情页新增「版本历史」区（版本摘要列表 + 回滚确认）、工具栏新增「归档 / 恢复」（均二次确认）；`agent-client.ts` 补齐生命周期 / 版本 / 分组 / provision / 进度 / 工具开关封装；归档态归一化（client 层宽松 schema 把 `archived` 归一为 `disabled` + `is_archived`，不改契约）。复用既有 `agent-detail-page.tsx` 布局与错误码映射，不新开页面。
- T3.2【已完成】provision、进度与工具开关：作品级「Agent 工作台」入口挂在 workbench「创作工具」页签（`agent-workbench-panel.tsx`，门控 `COLLAB_AGENT`），含作品级 provision（初始化默认流 + 绑定角色）、分组树（增删改覆盖 / 手动分组、设 Agent 分组 / 移出）、角色流程进度（读取 / 重置 / 补缺失 / 全量替换默认流）、工具开关（`switchTool` 逐项绑定）；失败给中文提示。
- T3.3【已完成】工作流运行与状态：`workflows-page.tsx` 卡片新增「运行」按钮（`POST /ai-workflows/:workflowId/run`，202 后每 3s 轮询 `GET .../runs/:aiTaskId`），门控 `AI_WORKFLOW_RUN`；展示 queued / running / succeeded / failed 与错误摘要；未配置 `workflow_id` 或已停用 / 归档时按钮禁用并给原因；运行中不可重复点击、终态停止轮询、卸载清理定时器。
- T3.4【已完成】测试与回执：组件用例 31 个（生命周期 6：版本历史 / 归档二次确认 / 归档失败 / 归档态恢复 / 回滚确认 / 回滚失败；工作台 11：关闭态零请求 / provision 成败 / 分组增删改 / 移出 / 进度 / 重置 / 补缺失 / 工具开关成败；工作流 18：关闭态零请求 / 未配置 / 停用禁用 / 202 入队轮询到终态停止 / 失败停止轮询 / 提交失败网络错误等）；浏览器 E2E 主路径归入验收批次 B（TB.2）执行。

出口判据：

1. G-3：Agent 生命周期、provision、工作流运行各 1 条主路径可在浏览器完成——前端入口均已落地（详情页版本 / 归档 / 恢复、工作台 provision / 进度 / 工具开关、工作流运行按钮与轮询状态），浏览器主路径截图 / trace 由验收批次 B（TB.2）补录。
2. 关闭态（批次 2 的键关闭）时三组入口均不渲染、零请求——`agent-workbench-panel` 与 `workflows-page` 均门控 `readServiceOnlyFlag`（`COLLAB_AGENT` / `AI_WORKFLOW_RUN`，service-only 键经 `runtime-flags-client` 扩展 `serviceFlags` 映射读取），加载副作用在门控后触发，关闭态零请求；已由组件用例「关闭态零请求」断言佐证。
3. 不改任何后端语义与契约（仅新增前端调用既有端点 + client 层宽松 schema 归一化，契约 schema 未动）；分组增删改、工具开关、版本回滚三类编辑交互各有成功与失败用例；`pnpm --filter @storyforge/web exec vitest run src/agent src/collab`（118 tests 全绿）与 `tsc --noEmit`（含 `vite build`）通过。

### 4.5 批次 4：工作流运行契约、幂等与多平台适配（F-11、F-02）

目标：让运行能带参数、重复点击不重复计费，并把 Coze / Flowise / n8n 三家按公开协议一次做完。批次内顺序固定为「契约 → 适配抽象 → 三家实现 → 幂等与前端 → 测试」，前一步出口未过不进下一步。

- T4.1【已完成】运行与平台契约：`packages/contracts` 把 `workflowPlatformSchema` 由单值扩为 `coze` / `flowise` / `n8n`（仅增不改，旧客户端 `platform='coze'` 行为不变），新增 `runWorkflowRequestSchema`（`parameters: z.record(z.unknown()).optional().default({})` + 可选 `idempotency_key: z.string().uuid()`）；控制器经 `ZodValidationPipe` 接收并透传，`workflow-run.service` 把 `parameters` 与 `platform` 写入 `input_summary`，处理器读取路径不变（[workflow-run.handler.ts](../../apps/api/src/collab/workflow-run.handler.ts)）。
- T4.2【已完成，依赖 T4.1，批次内第 2 步】适配层抽象：新增 `WorkflowPlatformAdapter` 接口（`validateConfig` / `buildRequest` / `run` / `mapError`，见 [workflow-platform.types.ts](../../apps/api/src/collab/workflow-platform.types.ts)）与按 `platform` 分发的注册表（[workflow-platform.registry.ts](../../apps/api/src/collab/workflow-platform.registry.ts)），Coze 现有逻辑收敛进 `CozeWorkflowAdapter` 且行为不变；未知平台一律 400 `WORKFLOW_PLATFORM_UNSUPPORTED`，不静默回落 Coze。
- T4.3【已完成，依赖 T4.2，批次内第 3 步】三家实现：Coze 保持既有运行契约（[coze-workflow.adapter.ts](../../apps/api/src/collab/coze-workflow.adapter.ts)）；Flowise 按其公开预测接口定型（chatflow 标识 + `overrideConfig` 覆盖变量，[flowise-workflow.adapter.ts](../../apps/api/src/collab/flowise-workflow.adapter.ts)）；n8n 按其 Webhook 公开协议定型（单段 webhook 标识 + env/site_config 提供的 base + 可选鉴权头 + 响应映射，[n8n-workflow.adapter.ts](../../apps/api/src/collab/n8n-workflow.adapter.ts)）。平台私有特性按「由平台托管、不伪造覆盖」处理（如 n8n 鉴权头由服务端注入，不落 `platform_config`）；**凭据未到位时只以替身与协议契约验证，发布说明必须标注「未真实联通」**。
- T4.4【已完成，依赖 T4.1】幂等键：缺省由客户端生成（`crypto.randomUUID`），前端「运行」按钮在请求期间禁用并复用同一键重试（[workflows-page.tsx](../../apps/web/src/agent/workflows-page.tsx)）；服务端仍按 `idempotency_key` 唯一约束兜底，重复提交返回既有任务（200 `created:false`）而非新建（202 `created:true`，保持既有 202 语义）。
- T4.5【已完成】测试与回执：契约用例（缺省参数、非法键拒绝、平台枚举扩值、幂等键透传）、适配层单测（三家路由与错误映射、未知平台 400、凭据未到位抛 `COLLAB_CHANNEL_NOT_CONFIGURED`）、API e2e（同键两次只 1 条任务、参数出现在上游请求体、按平台分发到对应替身）、前端用例（请求期禁用 + 复用键）。

出口判据：

1. G-4：运行请求参数出现在上游请求体；同幂等键重复提交只产生 1 条 `ai_tasks` 记录与 1 次上游调用。
2. 三家平台在契约枚举、适配注册表、页面平台标签与发布说明四处口径一致；未取得凭据的平台只以替身验证，并在发布说明标注「未真实联通」。
3. 未知平台返回 400，不回落 Coze；Coze 既有行为零变更（旧 payload 与状态码一致）。
4. 契约先行：`packages/contracts` 变更单独提交并附向后兼容说明（旧客户端不传 `parameters` 行为不变）。
5. `pnpm --filter @storyforge/contracts build`、`pnpm typecheck`、定向用例通过；零迁移。

**批次 4 出口判据达成记录（2026-12-26，T4.1–T4.5 完成）**

1. **参数入请求体 + 同键单任务（判据 1 / G-4）**：`workflow-run.service.test.ts` 断言 `parameters` 写入 `input_summary.parameters`；API e2e「同 idempotency_key 重复提交 202 → 200 `created:false`，`countBy` 为 1」与「参数持久化」两用例覆盖；前端运行按钮请求期禁用并复用同一键（组件用例 19/19 全绿）。
2. **四处口径一致（判据 2）**：`workflowPlatformSchema` 三值（契约 22 tests）、适配注册表三家（`WorkflowPlatformBootstrap` 注册 coze / flowise / n8n，适配层 17 tests）、页面 `PLATFORM_LABEL` 三平台标签（`Record<WorkflowPlatform,string>` 补全）、发布说明标注「未真实联通」（见本方案 §4.5 与发布说明更新）；Flowise / n8n 凭据未到位，仅替身与协议契约验证。
3. **未知平台 400 不回落（判据 3）**：registry `get()` 未注册平台抛 `BadRequestException({ code: 'WORKFLOW_PLATFORM_UNSUPPORTED', ... })`，适配层单测断言；Coze 既有行为零变更（`CozeWorkflowAdapter` 复用 `runWorkflow` 契约，handler 旧 payload 与 202 状态码一致，既有 e2e 与单测全绿）。
4. **契约先行（判据 4）**：`packages/contracts` 变更先于适配层提交，`runWorkflowRequestSchema.parameters` 可选缺省 `{}`，旧客户端不传 `parameters` 行为不变；`idempotency_key` 为可选 UUID，非法键拒绝。
5. **构建与测试（判据 5）**：`pnpm --filter @storyforge/contracts build`、api / web `tsc --noEmit`、api 定向 vitest（`apps/api/src/collab` + `workflow` + `ai`，30 test files 全绿）、web 定向 vitest（`apps/web/src/agent` + `collab`，119 tests 全绿）全通过。**迁移说明**：本批次新增 1 个非破坏性最小迁移 `1762800003900-ai-task-channel-n8n`（[ai-task-channel-n8n.ts](../../apps/api/src/database/migrations/1762800003900-ai-task-channel-n8n.ts)）——仅将 `ai_tasks.channel` 的 CHECK 枚举由 `('flowise','coze')` 放宽为 `('flowise','coze','n8n')`，零回填、不新增列、不动既有行，n8n 平台落库所必需；相对「判据 5 零迁移」原文属受控偏离，已在 §九 变更记录如实登记（不影响既有行，`down` 先删 n8n 行再恢复旧枚举）。

### 4.6 批次 5：成本护栏与数据保留（F-13、F-14、F-16 的审计部分）

目标：有账可算、有上限可拦、有保留期可清。

- T5.1【已完成，依赖 D-6=A】usage 记账：`openai-chat.client` 新增 `chatWithUsage()`（既有 `chat()` 保持返回 string 不变，新增 `parseChatUsage()` 解析 `usage.prompt_tokens` / `completion_tokens`，上游无 usage 时降级 `undefined` 不阻断生成）；`ai_tasks` 新增 `prompt_tokens` / `completion_tokens` / `model` 三列（迁移 1 条 [1762800004000](../../apps/api/src/database/migrations/1762800004000-ai-task-usage.ts)，默认 0 / 0 / `''`），processor 在 succeeded 事件 payload 与任务行同时落账（`model` 自 `input_summary.model`）。
- T5.2【已完成】日上限与按作者并发：新增 `AI_DAILY_TOKEN_LIMIT_PER_AUTHOR`（0 = 关闭）与 `AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR`；`AuthorQuotaGate.assertAllowed` 在创建任务前按「当日已记账 token + 排队中任务数」双阈值校验，超限返回 429 `AI_QUOTA_EXCEEDED`（复用 01 域 429 envelope 口径，`http-exception.filter` 写 `Retry-After`）；关闭（0）时行为与改造前一致。
- T5.3【已完成，依赖 D-7=A】保留清理：`AiTaskRetentionService` 按「终态任务 + `created_at <= now - retention`」分批删除（先删事件再删任务，每批 `batchSize`，`perRunLimit` 防单轮过久，可重跑幂等）；新增迁移 [1762800004100](../../apps/api/src/database/migrations/1762800004100-ai-task-retention-indexes.ts) 补 `(task_id, created_at)` 与 `(created_at)` 索引；清理只出脚本 `retention.script.ts` / 定时入口，不在请求链路执行。
- T5.4【已完成】ArkClaw 审计：`ArkClawService` 成功与失败各写一条 `audit_logs`（只记长度与状态码 `{ status, input_length }`，不记正文），审计失败静默不阻断主流程；超时改读 `ARKCLAW_A2A_TIMEOUT_MS`（默认 120000）；「Endpoint 未配置 → 503」与「超时 → 504」回归用例已补。
- T5.5【已完成】测试与回执：迁移 up/down/up、usage 解析（含上游无 usage 字段的降级）、上限拦截 429、清理幂等与批量上限用例。

出口判据：

1. G-5：任务行与 succeeded 事件均含 usage；超日上限 100% 返回 429 且带 `Retry-After`；上限为 0 时行为不变。
2. G-6：清理任务重跑两次结果一致，且不影响未到期的进行中任务与 SSE 补取。
3. 迁移可在灰度库 up/down/up 通过，字段默认值对旧数据安全。
4. `pnpm --filter @storyforge/api exec vitest run src/ai src/arkclaw` 与 `pnpm typecheck` 通过。

**批次 5 出口判据达成记录（2026-12-26，T5.1–T5.5 完成）**

1. **G-5（判据 1）**：`processor.finishSucceeded` 在 succeeded 事件 payload（`usage` 键）与 `ai_tasks` 任务行（`prompt_tokens` / `completion_tokens` / `model`）同时落账；`AuthorQuotaGate` 双阈值校验，`assertAuthorQuota` 超限抛 429 `RATE_LIMITED`（details.subcode=`AI_QUOTA_EXCEEDED`），`http-exception.filter` 检测该子码写 `Retry-After`；`resolveAuthorQuotaConfig` 0 或负数 = 关闭维度，关闭时 `assertAllowed` 直接放行（行为与改造前一致）；配额门单测 9 tests 全绿（含 0=关闭、按作者隔离统计）。
2. **G-6（判据 2）**：`AiTaskRetentionService.runIdempotent` 重跑结果一致（删空后删 0 行）；只删 `succeeded/failed/cancelled` 终态且超保留期任务，`queued/running` 不受影响，SSE 补取依赖的 `(task_id, event_seq)` 既有索引不合并；retention e2e 2 tests 全绿。
3. **迁移可逆（判据 3）**：`1762800004000`（usage 三列）与 `1762800004100`（两个索引）up/down/up 均通过，默认 0 / 0 / `''` 对旧数据零回填安全；隔离库迁移测试 6 tests 全绿。
4. **构建与测试（判据 4）**：`pnpm --filter @storyforge/contracts build`、api / web `tsc --noEmit`、api 定向 vitest（`src/ai` + `src/arkclaw` + `database/ai-task-usage.migration.test.ts`，12 test files / 171 tests）全绿；ArkClaw 回归用例（Endpoint 未配置 → 503、超时 → 504）与审计用例（成功 / 失败各写一条，只记长度与状态码）全绿；本批次新增 2 条非破坏性迁移（usage 三列 + 保留索引），已在 §九 变更记录如实登记。

### 4.7 批次 6：多实例事件总线（F-15）

目标：把 SSE 事件总线从进程内外置到 Redis Pub/Sub，让多实例部署下推送成立（D-8=A）。

- T6.1【已完成 2026-12-26，依赖 D-8=A】Redis Pub/Sub 事件总线：`AiTaskEventBus` 在保留既有 `publish` / `subscribe` / `unsubscribe` 接口的同时增加 Redis Pub/Sub 外置通道，频道命名 `ai-task:events:{taskId}`（含任务 ID，天然隔离不同任务）；复用 `env.REDIS_URL` 与既有 `ioredis` 依赖，不新引组件；SSE 端在订阅本实例频道的同时保留 `since` 补取兜底；`NODE_ENV=test` 装配不注入 Redis → 纯进程内实现，生产注入 Redis。发布与订阅均为「本地进程内广播 + Redis 外置」双通道：Redis 不可达时不抛错、只降级 `warn`，事件仍由进程内广播与落库兜底。
- T6.2【已完成 2026-12-26，接 T6.1】口径与跨域登记：[环境与依赖部署手册](../07-上线与运维/环境与依赖部署手册.md) §7.8 补「多实例下 AI 任务事件总线口径」小节（多实例必须共享同一 `REDIS_URL`、断连期间事件不丢、重连后按 `since` 补齐、SSE 端按 `event_seq` 去重）；[灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md) §四「多实例相关（B-4）」条目的解除条件由「B-4 立项完成」改为「批次 6 完成（事件总线已外置到 Redis Pub/Sub）」；与 07 域「写死单实例」的冲突沿用 §5.1 既有 X-1 登记，本次未改 07 文档实质口径。
- T6.3【已完成 2026-12-26】测试与回执：`apps/api/src/ai/ai-task.bus.test.ts` 9 个用例全绿，覆盖双实例（两个独立 `AiTaskEventBus` 共享同一 Pub/Sub 通道）跨实例接收、本地 + 跨实例同时收到、多事件按 `event_seq` 有序不重复、不同任务频道隔离、取消订阅后不再收到、Redis 不可达降级不抛错、恢复后重新收到、进程内行为不变、`event_seq` 去重「不重不漏」。既有 `ai-task.sse.test.ts` 9 个用例（快照 + `since` 补取 + Last-Event-ID + 实时转发 + 越权 404）全绿，证明 SSE 层去重改动不改变既有语义。

出口判据：

1. 两个实例共享同一 Redis 时，任一实例产生的任务事件能被另一实例的 SSE 连接收到。
2. Redis 断连期间事件不丢（落 `ai_task_events`），重连后按 `since` 补齐且顺序正确。
3. 部署手册与灰度计划口径一致；与 07 域的冲突已在 §5.1 登记，未擅自改 07 文档。
4. 进程内实现与改造前行为一致（测试环境零变化）。

达成记录（2026-12-26）：

1. **跨实例接收（判据 1）**：`busA.publish(taskId, e)` 经 Redis Pub/Sub 频道 `ai-task:events:{taskId}` 投递到 `busB` 的订阅端，`busB` 的 SSE 订阅者收到该事件（9 用例中 5 个覆盖：单实例接收 / 本地 + 跨实例双收 / 多事件有序 / 频道隔离 / 取消订阅）。同一任务在本实例也会经 Redis 回声一次，回声由 SSE listener 的 `event_seq` 去重吸收（「不重不漏」用例直接断言两次同序事件只转发一次）。
2. **断连不丢与重连补齐（判据 2）**：Redis 不可达时 `publish` 不抛错、降级为进程内广播且事件仍由 `appendEvent` 落 `ai_task_events`；恢复后重新发布的事件被订阅者收到。重连期间的补齐仍走既有 `since` / `Last-Event-ID` 补取路径，按 `event_seq` ASC 推送；两者并存时 listener 只转发 `event_seq > lastSentSeq` 的事件。
3. **口径一致（判据 3）**：部署手册 §7.8 已写明「多实例（≥2 个 API 副本）须连接同一 Redis，否则跨实例 SSE 收不到实时事件；Redis 断连期间事件不丢，重连后按 `since` 补齐；单实例部署（模式 A/B）无需额外配置」；灰度计划 §四 B-4 条目解除条件指向本批次；§5.1 X-1 既有登记明确「未获 07 域确认前不宣称『已支持多实例部署』，仅宣称『事件总线已外置』」，本批次严格遵守该边界。
4. **进程内行为不变（判据 4）**：`NODE_ENV=test` 装配不注入 Redis，`AiTaskEventBus` 退化为纯进程内实现（既有 9 用例 + 全部 `src/ai` 用例全绿，测试环境零变化）；`src/ai` 定向回归 169 tests 全绿（含 character-graph 事件总线降级回归）。
5. **遗留**：多实例的真实容量与演练结论需落验收批次 B（不计入本批次）；事件总线的 Redis 连接在测试环境不建立（零连接开销），生产连接失败仅降级 warn、不阻断任务写入。

### 4.8 验收批次 A：真实模型与外部平台联调（F-01）

以下任务需真实凭据与预发环境，单列，不计入代码批次人日。（**暂缓**：2027-01-02 维护人裁决——预发 / 真机类前置挂起，本批次待重启后复排；ArkClaw 分项已另行关闭，真实模型配额仍另需就位）

- TA.1 真实模型冒烟：按 `AI_OPENAI_*` 配置，跑通「创建任务 → 排队 → 生成 → 修订集 → 接受」全链路，记录 provider、模型、耗时 P95、失败率与回退次数（回退必须为 0 才算通过）。
- TA.2 外部平台冒烟：Flowise 与 Coze 各发起 1 次角色资料协同任务（`role_profile`），验证任务写回白名单字段与撤销；FastGPT 检索 1 次并核对引用映射；n8n 归档 1 次并核对归档状态；ArkClaw 配置 Endpoint 后 1 次问答（**暂缓**：2027-01-02 维护人裁决 ArkClaw 通路先关闭、待重启，重启前不排期本项）。
- TA.3 降级回执：逐项清空凭据复跑，确认就绪接口回 `configured=false`、创建任务返回 `COLLAB_CHANNEL_NOT_CONFIGURED`、AI 章节任务回退 Mock 并 `warn`，前端无未捕获错误。
- TA.4 凭据清单留档：按 T0.4 模板登记每个平台的最小权限、配额、有效期与负责人（只记变量名与状态，不记密钥明文）。

出口判据：

1. G-7：真实模型 1 条链路 + 四个外部平台各 1 次冒烟，回执含 provider 标识、耗时与错误码样本。
2. 清空凭据的降级路径可复现，且日志不含密钥原值。
3. 任一项未执行即判「未完成」，不得以「替身已验证」替代。

### 4.9 验收批次 B：真实库回归与浏览器主路径（F-05、F-18）

- TB.1 API e2e 复跑：06 域 11 个 e2e 在 PostgreSQL `5433` + Redis `6380` 上全量执行并留 CI 链接与 commit。
- TB.2 浏览器主路径：`m3a-ai-creation` 回归 + 新增一条「建 Agent → 绑工具 → 运行工作流 → 看结果」主路径（批次 3 落地后）；若批次 2 能力键默认关，spec 内显式注入 `AI_GENERATION` 等环境变量（沿用 `playwright.config.ts` 现有注入方式）。
- TB.3 关闭态回归：能力键关闭时四页入口与请求均为零（与批次 2 出口判据互证）。

出口判据：

1. G-8：11 个 e2e 与 1–2 条浏览器主路径在对应 commit 上全绿，失败重试须标注抖动或环境原因。
2. 关闭态零请求断言通过。
3. 证据按 [回归宣称与证据口径](../08-工作流规范/回归宣称与证据口径.md) 三段式留档。

达成记录（2026-12-27）：

1. **TB.1 API e2e 复跑（判据 1）**：06 域 11 个 e2e 文件在 PostgreSQL `5433`（`storyforge_test`，99 表 schema 完整）+ Redis `6380` 上全量执行，**11/11 文件全绿，97 tests，0 失败 0 跳过，282.76s**。首轮 10/11 通过、arkclaw 失败，定位为批次 2 给 `ArkClawController` 注入 `RuntimeFlagsService` 但 arkclaw e2e 的 `Test.createTestingModule` 未同步提供（DI 失败）＋ `ArkClawService.chat` 增加 `authorId` 参数但断言未同步（期望 1 参数实际 2 参数）——两处均属批次 2 测试未同步缺陷，已修复并提交 `a387f03`（api typecheck 通过，contracts build 通过），复跑 6/6 全绿。无抖动或环境原因重试。
2. **TB.2 浏览器主路径（判据 1）**：`m3a-ai-creation.spec.ts` 回归 **7 passed**（鉴权 401 / 全链路 SSE / 幂等 / 状态机 409 / 取消 / 契约审计 / 断线重连补取，2.4m）；新增 `m3a-ai-agent-main-path.spec.ts`「建 Agent → 绑工具 → 运行工作流 → 看结果」**1 passed**（1.9m），覆盖章节写作页创作工具页签 Agent 面板新增表单保存、写作工具「续写」绑定新建 Agent 并回显、工作流管理页 API 构造远端 workflow_id 工作流后运行入口渲染与发起、运行状态区出现（「已提交，等待入队…」或「运行状态：…」）。能力键注入：`NODE_ENV=test` 下四键 env 默认全 true（apps/api/src/config/env.ts L541-562），且 spec 用 `page.route` mock `/api/v1/runtime-flags/effective` 返回 4 键开启态（service-only 键无 web 同名键，只能经 effective 下发），`apiRequest` 取 `response.json().data` 的契约已遵守。
3. **TB.3 关闭态回归（判据 2）**：新增 `m3a-ai-capability-off.spec.ts` **4 passed**（2.3m）。默认不注入（`RUNTIME_FLAGS_ENABLED=false` → effective 404 → serviceFlags 空 → 全关天然成立）：① AI_GENERATION 关闭断言章节编辑器右键菜单 AI 组不渲染；② COLLAB_AGENT 关闭断言创作工具页签渲染 `agent-wb-off` 占位且零请求（`agent-group` / `role-progress` / `agent-provision` 三个工作台专属端点零发出）；③ AI_WORKFLOW_RUN 关闭断言工作流卡片无「运行」按钮；④ ARKCLAW 关闭断言 `/arkclaw` 页零 `arkclaw` / `ark-claw` 请求。**口径说明**：`ai-agents`（Agent 管理列表，F-18）是独立功能，不受 COLLAB_AGENT 门控（agent-panel 组件独立于 workbench 渲染），故从零请求断言范围排除；后端 404 / 关闭码由 `06-capability-switch.e2e-spec.ts` 用完整 AppModule 覆盖，与本 spec 互证。
4. **出口判据 3（证据三段式）**：按 [回归宣称与证据口径](../08-工作流规范/回归宣称与证据口径.md) 要求，回执如下（三段式已完成，见 §八下方 CI 回执节）：
   - **代码 commit**：`754d38e`（TB.2/TB.3 浏览器 spec `f2bc5c4` + 迁移测试基线修复 `754d38e`；arkclaw 批次 2 测试未同步修复 `a387f03`，已并入 06 域全量复跑结论）。
   - **CI 运行链接**：[ci.yml 运行 52012355282](https://github.com/Leluo5/StoryForgeAI/actions/runs/52012355282)（push `754d38e`，2026-12-27 05:37 UTC，8m23s，**success**）。10 个有效 job 全部 success：变更范围识别 / 浏览器 E2E 验收（Playwright）/ 单元测试（无数据库）/ 静态质量门禁（lint/typecheck/build）/ 迁移与数据库故障验收 / 单元与 API E2E 测试 (1)(2)(3)(4) / M0–M3c 全链路验收；「文档变更快速通过」skipped（docs_only=false，正常）。
   - **阶段清单**：TB.1（06 域 11 个 API e2e，97 tests 全绿）/ TB.2（m3a-ai-creation 回归 7 passed + 主路径 1 passed）/ TB.3（能力键关闭态 4 passed）。本地复跑仅辅助证据（本机 PostgreSQL 5433 / Redis 6380 / Playwright Chromium 就绪，Node 22.16.0，pnpm 10.12.4）。
   - **说明**：此前 06 域全量复跑曾因「审计 work_id 迁移测试」基线失败阻塞——`1762800003800` 之后新增的 `ai-task-usage` / `ai-task-channel-n8n` / `ai-task-retention-indexes` 迁移使 `undoLastMigration` 一次回退无法撤销 work_id 列，属批次 6 引入的既有基线缺陷（与 06 域验收无关），已修复（`754d38e`，改为循环回退直到 work_id 列撤销）。

### 4.10 验收批次 C：成本与容量基线（F-13、F-14、F-15）

- TC.1 成本基线：按真实模型跑 30 次生成，统计 token 分布、单次成本与日上限触达点，给出默认上限建议值。
- TC.2 事件表容量：造 1 万任务 / 10 万事件的测试库，测清理耗时、索引命中与清理前后查询 P95。
- TC.3 双实例演练：在双实例 + 共享 Redis 下验证跨实例推送可达、Redis 断连后按 `since` 补齐，并记录多实例部署所需的剩余改动清单（如反向代理与会话粘性）（**暂缓**：2027-01-02 维护人裁决——双实例类前置挂起，待重启后复排）。

出口判据：

1. 日上限默认值有数据依据（命中率与误伤率），写入部署手册。
2. 清理任务在 10 万事件规模下的耗时与影响面有实测值，未达标给出根因。
3. 多实例演练结论落到 B-4 立项清单，不以「环境不支持」结案。

## 五、依赖与阻塞

1. D-1 至 D-10 已全部拍板，依赖解除，批次 1–6 全部可执行；批次内的先后顺序以 §四 每批标注为准（批次 1：T1.1 → T1.2 → T1.3 → T1.4 → T1.5；批次 4：T4.1 → T4.2 → T4.3，幂等与测试可与实现并行）。
2. API 测试与 e2e 需要 PostgreSQL `5433` 与 Redis `6380`；BullMQ Worker 与 SSE 均依赖 Redis，Redis 不可用时任务会停在 queued。
3. 真实模型依赖 `AI_OPENAI_BASE_URL` / `AI_OPENAI_API_KEY` / `AI_OPENAI_MODEL` 全套（[env.ts:115](../../apps/api/src/config/env.ts#L115-L119)），任一缺失按 `auto` 回退 Mock，抽样会静默变成替身验证。
4. 外部平台凭据可来自站点设置（作者级接管）或 env 兜底（[collab-readiness.service.ts:52](../../apps/api/src/collab/collab-readiness.service.ts#L52-L80)），两侧口径不一致时以站点设置为准——这意味着「某人能跑通」不代表「另一作者能跑通」，验收回执必须写明凭据来源。
5. 新增能力键后，`runtime-flags.ts` 的绑定表不变量（`validateRuntimeFlagBindings`）会校验敏感标记与名单一致，新增键若标敏感必须同时进 `RUNTIME_FLAG_SENSITIVE_KEYS`。
6. 工作流运行的参数契约属 `packages/contracts` 变更，必须先构建契约再改应用，否则 `@storyforge/api` 与 `@storyforge/web` 类型检查会失败。

### 5.1 跨域口径冲突与待同步项

本节只登记冲突与影响，不擅自修改其他域文档；同步动作由各域维护人在自己的文档里落，登记项在实施对应批次前需确认口径。

| 编号 | 冲突 / 待同步项 | 本方案口径 | 对方域现状 | 处理方式 |
| --- | --- | --- | --- | --- |
| X-1 | D-8=A（外置事件总线、支持多实例）与 07 域「写死单实例」口径冲突 | 批次 6 按 Redis Pub/Sub 实现跨实例 SSE，部署手册改为「多实例依赖 Redis」 | 07 域（协作版本与治理）在灰度与部署口径中写死单实例，并据此简化了多实例相关项 | 只登记，不擅自改 07：批次 6 出口前请 07 域维护人确认是否同步放开单实例口径；未确认前本方案不宣称「已支持多实例部署」，仅宣称「事件总线已外置」 |
| X-2 | D-9=B（完整跨作者 e2e 与隔离矩阵）与 01 域单作者内网部署边界的关系 | 隔离矩阵定位为「迁移公网前的隔离基线」，只加测试与期望码，不改任何鉴权实现与部署假设 | 01 域已拍板单作者内网（未开放多作者） | 不改 01 口径；矩阵作为回归护栏存在，公网迁移立项时直接复用，不需要回头补测 |
| X-3 | D-2=B（应用层加密存储）与 07 域审计 / 凭据治理边界 | 只加密站点配置里的凭据字段（JSONB 内密文 + 版本前缀），密钥走 env，不建设凭据中心 | 07 域审计只记录动作与对象，不记录凭据值 | 加密后审计与日志仍需保证不回显密文与明文；若 07 域后续引入集中凭据治理，以 07 为准并回收本方案 T1.2 的加密实现 |
| X-4 | D-3=A（Agent 参数透传）与模型配置中心边界 | 只透传 `temperature` / `max_tokens` / `system_prompt`，不读写 `ai_models` 目录 | 模型配置中心负责模型选择、解析与执行接入 | 已由 06 §3.4 与模型配置中心 §2.3 双向登记，本次无需再同步 |
| X-5 | D-1=B（三家平台适配）与灰度批次 4 的「真实模型依赖」前置 | 三家按公开协议实现，凭据到位前只以替身验证并标注「未真实联通」 | 灰度计划批次 4 以真实模型与外部平台联调为前置 | 适配代码可在凭据前落地，但**放量必须等验收批次 A**；灰度台账需区分「代码已落地」与「真实联通已验证」 |

## 六、风险与应对

回滚口径与风险成对登记；涉及凭据与开关的改动只做前向修复，不做数据回滚。

| 风险 | 影响 | 应对与回滚 |
| --- | --- | --- |
| 响应脱敏切断设置页回显 | 作者以为凭据丢失 | 读取返回 `*_configured` 布尔位与末四位掩码；写入 `undefined` 保留原值；设置页文案明确「出于安全不回显完整密钥」 |
| 脱敏导致旧客户端读空值覆盖 | 凭据被清空 | 更新请求按字段部分合并（现状语义），空串/`undefined` 不落库；契约用例锁定「只传 site_name 不清空凭据」 |
| 新增能力键默认关导致升级后功能消失 | 作者报「AI 不能用」 | 生产默认值与现有行为对齐（本次建议继续保持「有凭据即可用」的默认开，仅在灰度期按批次切关）；发布说明写清默认值与开关位置 |
| 4 个键与前端 dual 映射漏配 | 半边开启、入口可见但 404 | 绑定表不变量断言 + 关闭态零请求用例；`AI_GENERATION` 必须与 `editor.aiMenu` 成对 |
| 前端补齐入口后误触发真实调用 | 成本上涨、误写回 | 入口只调既有端点，不新增写路径；运行按钮请求期禁用 + 幂等键；协同仍受白名单字段与撤销约束 |
| 工作流参数透传上游不识别 | 运行 400 | 参数按白名单透传并在上游 400 时返回可读错误；契约允许空对象，旧行为不变 |
| token 记账依赖上游返回 usage | 部分兼容上游无 usage 导致记账为空 | 缺 `usage` 时记 0 并打 `warn`，日上限按「有记账值」计算；回执说明覆盖率 |
| 日上限误伤正常作者 | 创作中断 | 默认值取验收批次 C 的实测上界，`0` 即关闭；429 带 `Retry-After` 与中文说明；灰度期先只观测不拦截（T5.2 分两步） |
| SSE 清理删掉进行中任务的补取事件 | 断线重连丢帧 | 只删「终态 + 已消费」任务的过期事件；进行中任务永不清；清理前按任务状态过滤 |
| 密钥缺失或轮换失败 | 生产启动失败或旧密文解不开 | `CREDENTIAL_ENCRYPTION_KEY` 缺失时生产启动即失败（不留明文兜底）；密钥带版本号，轮换期新旧并存双读；回填脚本先试跑、备份后再落库，失败可回退到明文快照 |
| Redis 事件总线故障 | 多实例下 SSE 推送中断 | 事件仍落 `ai_task_events`，前端按 `since` 补取兜底；Redis 重连后自动重订阅；降级时只影响实时性不影响任务状态 |
| 多平台适配层抽象不足，三家实现各写一套 | 后续平台扩张再次重构 | 先定 `WorkflowPlatformAdapter` 接口与注册表，Coze 先收敛为适配器且行为不变；未知平台 400 不回落，避免隐性耦合 |
| 范围蔓延到工作流可视化编排与厂商私有协议 | 批次失控 | 不做清单已明确：只按三家公开协议定型，平台私有能力按「由平台托管、不伪造覆盖」处理 |
| 真实平台联调被 Mock 静默替代 | 验收结论失真 | 回执必须含 provider 标识与调用日志片段；凭据缺失直接判「未执行」 |

## 七、验收标准

1. G-1 至 G-8 均有契约用例、API 测试、CI 运行记录或真机回执；对应 F 条目在本方案中改判为「已落地」或「待验收」。
2. 契约覆盖：`site-config` 读取脱敏形状与密文字段、`workflowPlatformSchema` 三值枚举、`runWorkflowRequestSchema`、`ai_task` usage 字段、`AiModelContext` 参数透传；旧值向后兼容。
3. API 覆盖：能力键关闭态（404 / 关闭码 / 零外部调用）、跨作者隔离矩阵逐格断言、凭据密文与回填脚本、密钥轮换演练、usage 记账、日上限 429、清理幂等、ArkClaw 审计、未知工作流平台 400。
4. Web 覆盖：设置页脱敏与留空不改、Agent 版本/归档/分组面板（含分组增删改与版本 diff）、provision 与进度面板、工具开关、工作流运行三态与参数表单、关闭态零请求。
5. 浏览器 E2E 覆盖：`m3a-ai-creation` 回归 + 「建 Agent → 绑工具 → 运行工作流 → 看结果」1 条。
6. 按 D-10=C 双口径验收：CI 必需检查全绿（可宣称、可追溯 commit）＋ 本地全量复跑记录（含依赖 PostgreSQL / Redis 的用例与抖动观察）；两者都必须附回执，缺一不得宣称完成。在仓库根目录执行以下命令并按 [回归宣称与证据口径](../08-工作流规范/回归宣称与证据口径.md) 留回执：

```bash
pnpm --filter @storyforge/contracts build
pnpm typecheck
pnpm lint
pnpm --filter @storyforge/web exec vitest run src/agent src/collab
pnpm --filter @storyforge/api exec vitest run src/ai src/agent src/collab src/workflow src/model src/arkclaw src/site-config
pnpm --filter @storyforge/api test:prepare
pnpm --filter @storyforge/api exec vitest run test/ai-task.e2e-spec.ts test/agent-mgmt.e2e-spec.ts test/workflow.e2e-spec.ts
```

7. 实施完成后同步本方案状态、06 评估文档、功能域评估总览、灰度放量计划、默认关能力发布说明与部署手册；`docs/04`、`docs/05` 不改写。

## 八、需要真机、真实模型与凭据的部分

以下任务无法用 Mock 或单机静态检查代替，排期时单独标注，未取得条件前不计入完成；人日已单列在 §3.3 第二张表。

| 任务 | 需要的条件 | 无法用替身的原因 | 产出 |
| --- | --- | --- | --- |
| TA.1 真实模型冒烟 | 预发环境、`AI_OPENAI_BASE_URL` / `AI_OPENAI_API_KEY` / `AI_OPENAI_MODEL`（或 `PLOT_OPENAI_MODEL` / `CHARACTER_MAP_OPENAI_MODEL`）、配额、可写测试作品 | 现有用例注入替身 fetcher，只验证回退链与 JSON 容错，不覆盖真实提示词质量、限流与超时分布 | 全链路耗时 P95、失败率、回退次数、样本归档 |
| TA.2 Flowise / Coze 协同 | `FLOWISE_BASE_URL` + `FLOWISE_API_KEY` + Agent `platform_config.flowise_chatflow_id`；`COZE_API_BASE` + `COZE_PAT` + `COZE_BOT_ID` | 就绪接口只判「变量齐备」，不验证上游可达、鉴权与响应结构 | 各 1 次协同任务回执、写回与撤销结果 |
| TA.2 FastGPT 检索 | `FASTGPT_BASE_URL` + `FASTGPT_API_KEY` + `FASTGPT_DATASET_ID`（`FASTGPT_SEARCH_PATH` 按部署实际） | 替身只验证响应解析与引用映射 | 检索 1 次、引用行数与命中率 |
| TA.2 n8n 归档 | `N8N_ARCHIVE_WEBHOOK_URL` + `N8N_ARCHIVE_TOKEN` | 替身不验证 webhook 可达与签名 | 归档 1 次、状态轮询结果 |
| TA.2 ArkClaw | `ARKCLAW_A2A_ENDPOINT`（A2A JSON-RPC 端点） | 未配置时一律 503，A2A 报文结构无法在替身中证明；**通路关闭中（2027-01-02 裁决先关闭、待重启），重启前不排期** | 1 次问答回执、超时与错误映射样本（暂缓） |
| TB.1 / TB.2 回归与浏览器 | PostgreSQL `5433`、Redis `6380`、Playwright Chromium、端口 `3002` / `5173`、`playwright.config.ts` 显式注入能力键 | 06 域四页与协同面板从未在浏览器串过主路径；能力键关闭态下入口与端点行为需真机互证 | e2e 报告、失败 trace、关闭态零请求截图 |
| TC.1 成本基线 | 真实模型 30 次生成额度与计费口径 | token 分布与成本只能在真实上游测得，记账与上限默认值依赖实测 | token 分布、单次成本、日上限建议值 |
| TC.3 双实例演练 | 两台可互通实例 + 共享 PostgreSQL / Redis | 跨实例推送与 Redis 断连补齐只能在双实例下证伪，单机无法覆盖 | 跨实例推送截图、断连补齐记录、多实例部署剩余清单 |

## 九、变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2027-01-02 | v1.15 | 预发 / 双实例类验收前置挂起裁决（维护人「挂起，先关闭」）：缺失环境四类中的①「预发 / 真机部署」与②「双实例 + 共享 PostgreSQL / Redis」挂起（先关闭、待重启）——§4.8 批次 A 与 §4.10 TC.3 标注「暂缓，重启后复排」；③「真实模型配额与计费口径」（TC.1）与④「大作品测试库 + 灰度操作权限」维持原状不挂起；同步回写剧情方案 v1.15、07 方案 v1.16 与[复跑环境与命令清单](../07-上线与运维/复跑环境与命令清单.md) §六；零代码、零契约、零迁移，未改 `docs/04`、`docs/05` |
| 2027-01-02 | v1.14 | ArkClaw 通路关闭裁决（维护人「先关闭、待重启」）：§4.8 TA.2 的 ArkClaw 问答与 §八 TA.2 ArkClaw 行标注「暂缓，重启前不排期」——关闭态由既有 `ARKCLAW` service-only 运行态开关默认关承载（404 `ARKCLAW_DISABLED` / 无外部调用 / 无入口零请求，e2e `m3a-ai-capability-off` 断言在库），同步回写灰度计划 v1.17 与默认关发布说明 v1.10；零代码、零契约、零迁移，未改 `docs/04`、`docs/05` |
| 2026-12-30 | v1.12 | 台账回写：§二 F 表 15 格状态列按 §四 任务回执同步——F-02 / F-03 / F-04 / F-06 / F-07 / F-08 / F-09 / F-10 / F-11 / F-13 / F-14 / F-15 / F-17 改判「已落地」（此前只在 §四 改判、F 表仍停留在 2026-12-24 评估态），F-16 改判「部分落地」（问答持久化与重试不在本方案批次内），F-12 补 T1.4 完成口径；变更记录补 v1.7（批次 3）与 v1.11（验收 B）两行，并把 v1.10 行挪回 v1.9 之前；零代码、零契约、零迁移，未改 `docs/04`、`docs/05` |
| 2026-12-27 | v1.11 | （2026-12-30 补登记；当时只改头注）验收批次 B（TB.1–TB.3）完成：TB.1 06 域 11 个 API e2e 在 PostgreSQL 5433 + Redis 6380 全量复跑 11/11 文件全绿（97 tests，0 失败 0 跳过，282.76s），复跑暴露的 arkclaw 两处批次 2 测试未同步缺陷已修复（`a387f03`）；TB.2 新增「建 Agent → 绑工具 → 运行工作流 → 看结果」浏览器主路径（1 passed）+ `m3a-ai-creation` 回归（7 passed）；TB.3 新增四页能力键关闭态入口与零请求断言（`m3a-ai-capability-off.spec.ts`，4 passed）；F-05 / F-18 改判已落地，回执见 §4.9 达成记录；零迁移，未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.10 | 批次 6（T6.1–T6.3）完成回写：`AiTaskEventBus` 外置 Redis Pub/Sub（`ai-task:events:{taskId}` 频道，复用 `env.REDIS_URL` 不新引组件，`NODE_ENV=test` 纯进程内零变化）；SSE listener 按 `event_seq` 去重（`since` 补取与总线推送并存不重不漏）；部署手册 §7.8 补「多实例下 SSE 依赖 Redis」口径、灰度计划 §四 B-4 解除条件指向本批次；§5.1 X-1 既有冲突登记（未获 07 域确认前不宣称「已支持多实例部署」）如实标注；§四 三项任务改判完成并补出口判据 4 条达成记录；零迁移、未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.9 | 批次 5（T5.1–T5.5）完成回写：usage 记账（`chatWithUsage()` 新增、`chat()` 语义不变；`ai_tasks` 新增 `prompt_tokens` / `completion_tokens` / `model` 三列，succeeded 事件 payload 与任务行同时落账）；作者级成本护栏（`AI_DAILY_TOKEN_LIMIT_PER_AUTHOR` / `AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR`，双阈值 429 `AI_QUOTA_EXCEEDED` + `Retry-After`，0=关闭）；保留清理（`AiTaskRetentionService` 分批删除终态任务与事件、`retention.script.ts` 只出脚本入口、新增 `(task_id, created_at)` 与 `(created_at)` 索引）；ArkClaw 审计（成功/失败各写 `audit_logs`，只记长度与状态码，超时改读 `ARKCLAW_A2A_TIMEOUT_MS`）；§四 T5.1–T5.5 改判完成并补出口判据 4 条达成记录；新增 2 条非破坏性迁移 `1762800004000`（usage 三列）与 `1762800004100`（保留索引）并如实登记；未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.8 | 批次 4（T4.1–T4.5）完成回写：`workflowPlatformSchema` 扩 coze / flowise / n8n（仅增不改）+ `runWorkflowRequestSchema`（parameters + idempotency_key）；`WorkflowPlatformAdapter` 接口与注册表（未知平台 400 `WORKFLOW_PLATFORM_UNSUPPORTED`，不回落 Coze）；Coze / Flowise / n8n 三家适配器（Flowise 公开预测接口、n8n Webhook 单段标识 + env/site_config base + 可选鉴权头）；幂等键（客户端 `crypto.randomUUID` + 前端请求期禁用复用键 + 服务端同键返回既有任务 200 `created:false`，新建保持 202）；参数写入 `input_summary.parameters`；§四 五项任务改判完成并补出口判据 5 条达成记录；发布说明标注 Flowise / n8n「未真实联通」；新增 1 个非破坏性最小迁移 `1762800003900`（`ai_tasks.channel` 扩 n8n，零回填 / 不新增列 / 不动既有行，对判据 5「零迁移」属受控偏离并如实登记）；未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.7 | （2026-12-30 补登记；当时未升版本）批次 3（T3.1–T3.4）完成回写：Agent 详情页「版本历史」区与「归档 / 恢复」工具栏（`agent-client.ts` 补齐生命周期 / 版本 / 分组 / provision / 进度 / 工具开关封装，归档态在 client 层归一化、不改契约）；作品级「Agent 工作台」（`agent-workbench-panel.tsx`，门控 `COLLAB_AGENT`：provision、分组树、角色流程进度、工具开关）；工作流卡片「运行」按钮与 3 秒轮询状态（门控 `AI_WORKFLOW_RUN`）；组件用例 31 个，`vitest run src/agent src/collab` 118 tests 全绿与 `tsc --noEmit` 通过；零契约变更、零迁移，未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.6 | 批次 2（T2.1–T2.4）完成回写：能力键登记（8b49d52）、服务端门禁收口（99013cc）、跨作者隔离与能力开关 e2e（476a13b）、灰度归属文档（3fceeee）；§四 四项任务改判完成并补出口判据 4 条达成记录与遗留说明（前端零请求由批次 3 / 验收 B 兜底）；零迁移、未改 `docs/04`、`docs/05` |
| 2026-12-26 | v1.5 | 批次 1（T1.1–T1.5）完成回写：响应脱敏（PR #188）、AES-256-GCM 加密存储与存量回填（PR #189）、外部平台与并发变量登记（PR #193）、Agent 三参数透传（PR #194）、测试与回执（本 PR）；§四 五项任务改判完成并逐条补回执与出口判据达成情况；零迁移、未改 `docs/04`、`docs/05` |
| 2026-12-25 | v1.4 | 决策全量拍板回写：D-1=B（Coze / Flowise / n8n 三家适配一次做完）、D-2=B（应用层加密 + 回填 + 轮换演练）、D-3=A（Agent 参数透传，B 另立安全项）、D-4=A（四能力键）、D-5=B（最小闭环 + 完整编辑）、D-6=A（usage + 日上限 + 按作者并发）、D-7=A（90 / 180 天保留 + 幂等清理）、D-8=A（Redis Pub/Sub 事件总线）、D-9=B（跨作者隔离矩阵，按公网前基线）、D-10=C（CI 与本地全量双口径）；§3.3 人日按 B/B/A/A/B/A/A/A/B/C 重算为 28.5–46.5（验收 7–11.5）并给出逐批增量依据；§四 全部任务改「待执行」并标批次内顺序（T4.1 → T4.2 → T4.3 先契约再抽象再三家实现）；新增 §5.1「跨域口径冲突与待同步项」登记 5 项（含与 07 域单实例口径的冲突，只登记不改 07）；F-12 保持「已转交（模型配置中心）」，T1.4 解除未启动并限定为三个参数透传与只读标注 |
| 2026-12-25 | v1.3 | 拍板归属回写：Agent 模型参数（`temperature` / `max_tokens` / `system_prompt`）的透传与生效归本方案 D-3（对应选项 A），不由模型配置中心承接；F-12 状态改判为「已转交（模型配置中心）」，注明参数透传部分仍由 D-3 约束 T1.4；D-3 决策名收窄为「Agent 模型参数透传口径（边界收窄后）」，拍板结果保持「待拍板」；§二 映射表、§3.4 表后说明与 §四 T1.4 同步边界 |
| 2026-12-24 | v1.2 | 补记 Agent 任务浮窗另立项目承接对话式 Agent 运行时；模型配置中心调整通道边界，本方案不做项中的对话运行时按新项目执行 |
| 2026-12-24 | v1.1 | 补记模型配置中心另立项目承接 F-12 的模型选择与执行接入；本方案不重复排期模型目录驱动的多 Provider 路由重构，并补模型配置中心关联链接 |
| 2026-12-24 | v1.0 | 新建：基线取 `main` @ `b3bf308`（评估文档 `59bbb23` 已落后，不沿用），逐条核实 06 评估的 4 类风险与 2 条验证缺口，并补 12 项代码核实新增缺口，共登记 F-01 至 F-18（真实模型与外部平台未联调、工作流仅 Coze、凭据明文入库且可回读、权限边界验证缺口、API e2e 未复跑、域内无能力开关与灰度归属、Agent 生命周期/分组与 provision/进度前端缺失、工作流运行与状态无入口、运行不可传参且幂等键漂移、模型口径脱节、无成本护栏、事件表无保留、SSE 单实例、ArkClaw 无治理、外部平台变量未登记、06 域无浏览器 E2E）；划批次 0–6 与验收批次 A / B / C、D-1 至 D-10 全部「待拍板」；仅文档，零代码、零迁移、零契约变更，未改 `docs/04`、`docs/05` |

## 十、评审记录

| 日期 | 评审人 | 意见 | 处理 |
| --- | --- | --- | --- |
| 2026-12-24 | 维护人（自评） | 初稿完成：评估 6 条与本轮核实的 12 项新增缺口已按 `b3bf308` 逐条核对落点；D-1 至 D-10 全部「待拍板」，未拍板项不进入对应批次 | 已登记 18 项 F 条目、批次 0–6 与验收批次 A / B / C 出口判据、风险与回滚、真机与凭据清单 |
| 2026-12-25 | 维护人（拍板） | Agent 模型参数透传与生效归本域 D-3（对应选项 A），模型配置中心不承接 | F-12 改判「已转交（模型配置中心）」、D-3 口径收窄、T1.4 边界同步，v1.3 |
| 2026-12-25 | 维护人（拍板） | D-1 至 D-10 全部拍板（B / B / A / A / B / A / A / A / B / C），按此回写 §3.4、重算 §3.3、解除 §四 未启动状态，并登记跨域冲突 | 已回写 v1.4；人日 28.5–46.5；新增 §5.1 五项冲突登记，不改 07 / 01 文档 |
| 2026-12-26 | 维护人（验收） | 批次 1 出口判据逐条核对：脱敏、密文与回填、变量登记、参数透传、测试均达成；模型页只读字段说明按 T1.4 边界转交模型配置中心 | 已回写 v1.5，§四 T1.1–T1.5 改判完成并补回执 |
| 2026-12-26 | 维护人（验收） | 批次 2 出口判据逐条核对：4 键三处键名一致且 100% 有唯一批次、关闭态 404 不产生上游调用、隔离矩阵逐格通过且未改既有 409 文案与 subcode、构建与测试全绿（受影响单测 200、runtime-flags 11、契约 48、新 e2e 15）；4 键均不进敏感名单，零迁移 | 已回写 v1.6，§四 T2.1–T2.4 改判完成并补出口判据 4 条达成记录 |
| 2026-12-30 | 维护人（自评） | 台账回写：§二 F 表 15 格按 §四 任务回执同步（13 格已落地、F-16 部分落地、F-12 补 T1.4），变更记录补 v1.7 / v1.11 并把 v1.10 行挪回 v1.9 之前 | 已回写 v1.12；验收 A / C 仍待执行，域结论不变 |
